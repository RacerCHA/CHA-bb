#!/usr/bin/env python3
"""Record a read-only evidence snapshot for up to three blockout comparisons."""

import argparse
import hashlib
import json
from pathlib import Path
from review import VIEWS, load_project

ASSESSMENTS = ("reference_match", "dimensions", "constructability", "manufacturing")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def record(manifest, views, findings, log):
    rev = load_project(manifest, manifest)
    proof = json.loads((views / "provenance.json").read_text())
    matches = [
        (i, row)
        for i, row in enumerate(proof, 1)
        if row["project_id"] == rev["project_id"] and row["revision"] == rev["revision"]
    ]
    if len(matches) != 1:
        raise ValueError(
            "Expected exactly one fixed render set for the requested project and revision."
        )
    idx, row = matches[0]
    refs = [
        {"label": ref["label"], "sha256": ref["sha256"]} for ref in rev["references"]
    ]
    meshes = {pid: p["hashes"].get("mesh") for pid, p in rev["parts"].items()}
    if not refs or not any(meshes.values()):
        raise ValueError(
            "Register a real reference and assembly mesh before a silhouette review."
        )
    if (
        row["manifest_sha256"] != rev["manifest_sha256"]
        or row["references"] != refs
        or row["part_signatures"]
        != {pid: p["dependency_signature"] for pid, p in rev["parts"].items()}
        or row["mesh_sha256"] != meshes
    ):
        raise ValueError(
            "Geometry, reference or manifest changed since rendering. Refresh fixed views first."
        )
    if digest(views / "cameras.json") != row["camera_sha256"]:
        raise ValueError("Camera lock differs from the saved renders.")
    for view in VIEWS:
        if digest(views / f"{idx}-{view}.png") != row["render_sha256"][view]:
            raise ValueError(f"Render changed: {view}")
    notes = json.loads(findings.read_text())
    for key in (
        "known",
        "assumptions",
        "differences",
        "silhouette_changes",
        "decision",
    ):
        if not notes.get(key):
            raise ValueError(f"Missing visual finding: {key}")
    for key in ASSESSMENTS:
        if not notes.get("assessments", {}).get(key):
            raise ValueError(f"Missing separate assessment: {key}")
    if notes["decision"] not in ("revise_blockout", "hold_detail", "release_to_detail"):
        raise ValueError("Unknown review decision.")
    log.mkdir(parents=True, exist_ok=True)
    prior = [
        json.loads(p.read_text()) for p in sorted(log.glob("pass-[0-9][0-9].json"))
    ]
    for previous in prior:
        old = previous["evidence"]
        if any(old[k] != row[k] for k in ("project_id", "references", "camera_sha256")):
            raise ValueError(
                "This review series has a different project, reference or camera lock."
            )
        if old["revision"] == row["revision"]:
            raise ValueError(
                "This revision already has a recorded review in this series."
            )
    seq = len(prior) + 1
    if seq > 3:
        raise ValueError(
            "Three visual passes completed. Report outstanding differences and causes, then stop the automatic loop."
        )
    if seq == 3 and notes["decision"] == "revise_blockout":
        raise ValueError(
            "Pass 3 closes the automatic loop. Record hold_detail or release_to_detail plus remaining differences."
        )
    target = log / f"pass-{seq:02d}.json"
    content = {"pass": seq, "evidence": row, "findings": notes}
    with target.open("x") as handle:
        handle.write(json.dumps(content, indent=2, ensure_ascii=False) + "\n")
    print(target)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    for arg in ("manifest", "views", "findings", "log"):
        ap.add_argument(arg, type=Path)
    args = ap.parse_args()
    try:
        record(**vars(args))
    except (ValueError, KeyError, OSError) as e:
        raise SystemExit(str(e))
