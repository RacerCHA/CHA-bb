#!/usr/bin/env python3
"""Build an offline review of project.json. OBJ and STL previews use assembly coordinates."""

import argparse
import base64
import hashlib
import json
import math
import mimetypes
import os
from pathlib import Path
import struct
from revision import signature, status
from urllib.parse import quote

ASSETS = Path(__file__).resolve().parents[1] / "assets" / "review"
VIEWS = ("reference", "front", "side", "top")
COLORS = ("#537a90", "#bd8e60", "#849c92", "#8493ba", "#958185")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def project_path(root, value):
    name = Path(value)
    target = (root / name).resolve()
    if name.is_absolute() or not target.is_relative_to(root) or not target.is_file():
        raise ValueError(f"Expected an existing project-relative file: {value}")
    return target


def triangles(path):
    if path.suffix.lower() == ".obj":
        vertices, faces = [], []
        for line in path.read_text().splitlines():
            fields = line.partition("#")[0].split()
            if fields[:1] == ["v"]:
                vertices.append(tuple(map(float, fields[1:4])))
            elif fields[:1] == ["f"]:
                indexes = [int(x.split("/")[0]) for x in fields[1:]]
                if any(x == 0 for x in indexes):
                    raise ValueError(f"Invalid zero OBJ index in {path}")
                points = [vertices[x - 1 if x > 0 else x] for x in indexes]
                for j in range(1, len(points) - 1):
                    faces.extend((points[0], points[j], points[j + 1]))
        return faces
    data = path.read_bytes()
    if path.suffix.lower() != ".stl":
        raise ValueError(
            f"Unsupported assembly mesh: {path.name}. Supply a triangulated OBJ or STL."
        )
    if len(data) >= 84 and len(data) == 84 + 50 * struct.unpack_from("<I", data, 80)[0]:
        vertices = []
        for record in struct.iter_unpack("<12fH", data[84:]):
            vertices.extend((record[3:6], record[6:9], record[9:12]))
        return vertices
    return [
        tuple(map(float, line.split()[1:4]))
        for line in data.decode("ascii").splitlines()
        if line.lstrip().startswith("vertex ")
    ]


def relative_url(path, out):
    return quote(os.path.relpath(path, out.parent), safe="/")


def load_project(manifest, out):
    root = manifest.resolve().parent
    raw = manifest.read_bytes()
    p = json.loads(raw)
    for required in ("project_id", "revision", "parts", "units", "coordinates"):
        if not p.get(required):
            raise ValueError(f"Missing {required} in {manifest}")
    # Recompute dependency freshness from current bytes: an old signature can still say current in JSON.
    annotated = [dict(c) for c in p.get("checks", [])]
    freshness = {}
    if all("id" in c for c in annotated):
        freshness = status(root, p)
        for c in annotated:
            c["freshness"] = freshness[c["id"]]
    result = {k: p[k] for k in ("project_id", "revision", "units", "coordinates")}
    result.update(
        name=p.get("name", p["project_id"]),
        parts={},
        checks=annotated,
        references=[],
        manifest_sha256=sha(raw),
        manifest=relative_url(manifest, out),
        cameras=p.get("cameras") or {},
    )
    for i, (pid, part) in enumerate(p["parts"].items()):
        item = {
            "name": part.get("name") or pid,
            "owner": part.get("owner"),
            "parameters": part.get("parameters", {}),
            "color": part.get("color", COLORS[i % len(COLORS)]),
            "links": {},
            "hashes": {},
        }
        tracked = {part.get(role) for role in ("mesh", "step")} - {None}
        item["geometry_evidence"] = {
            a["id"]: freshness.get(a["id"], "unverified")
            for a in p.get("artifacts", [])
            if a.get("file") in tracked
        }
        item["dependency_signature"] = signature(
            root, p, {"id": "selection", "depends_on": [pid]}
        )
        if not part.get("source"):
            raise ValueError(f"Missing part source: {pid}")
        for role in ("source", "step", "stl", "mesh"):
            if part.get(role):
                path = project_path(root, part[role])
                item["links"][role] = relative_url(path, out)
                item["hashes"][role] = sha(path.read_bytes())
        # Print-oriented STL may use a per-part local frame. Require explicit assembly mesh.
        if part.get("mesh"):
            path = project_path(root, part["mesh"])
            points = triangles(path)
            if (
                not points
                or len(points) % 3
                or any(len(v) != 3 or not all(map(math.isfinite, v)) for v in points)
            ):
                raise ValueError(f"Empty/incomplete geometry: {path}")
            item["bounds"] = [
                [op(v[j] for v in points) for j in range(3)] for op in (min, max)
            ]
            item["triangles"] = base64.b64encode(
                b"".join(struct.pack("<3f", *v) for v in points)
            ).decode()
        result["parts"][pid] = item
    for ref in p.get("references", []):
        if isinstance(ref, str):
            ref = {"path": ref}
        path = project_path(root, ref["path"])
        data = path.read_bytes()
        mime = mimetypes.guess_type(path.name)[0]
        result["references"].append(
            {
                "label": ref.get("label", path.stem),
                "link": relative_url(path, out),
                "sha256": sha(data),
                "image": ("data:" + mime + ";base64," + base64.b64encode(data).decode())
                if ref.get("display") != "link"
                and mime in ("image/png", "image/jpeg", "image/webp")
                else None,
            }
        )
    return result


def cameras(revisions):
    declared = [r["cameras"] for r in revisions if r["cameras"]]
    if len(declared) == 2 and declared[0] != declared[1]:
        raise ValueError(
            "Reference cameras changed between revisions. Restore the locked camera set for direct comparison."
        )
    if declared:
        presets = declared[0]
    else:
        bounds = [
            p["bounds"] for r in revisions for p in r["parts"].values() if "bounds" in p
        ]
        if not bounds:
            raise ValueError(
                "No assembly geometry. Supply parts[id].mesh or an explicit camera set."
            )
        lo, hi = (
            [op(b[k][j] for b in bounds) for j in range(3)]
            for k, op in enumerate((min, max))
        )
        target = [(a + b) / 2 for a, b in zip(lo, hi)]
        size = max(math.dist(lo, hi), 0.01) * 1.12
        dirs = ([1.2, -1.5, 1.15], [0, -1, 0], [1, 0, 0], [0, 0, 1])
        ups = ([0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0])
        presets = {
            k: {
                "eye": [v + size * d for v, d in zip(target, vec)],
                "target": target,
                "up": up,
                "height": size,
            }
            for k, vec, up in zip(VIEWS, dirs, ups)
        }
    for key in VIEWS:
        c = presets[key]
        for field in ("eye", "target", "up"):
            if len(c[field]) != 3 or not all(math.isfinite(x) for x in c[field]):
                raise ValueError(f"Invalid {key}.{field}")
        up = c["up"]
        d = [a - b for a, b in zip(c["eye"], c["target"])]
        if (
            sum(x * x for x in d) * sum(x * x for x in up)
            - sum(a * b for a, b in zip(d, up)) ** 2
            <= 1e-12
        ):
            raise ValueError(f"Degenerate camera {key}")
        if not math.isfinite(c["height"]) or c["height"] <= 0:
            raise ValueError(f"Invalid camera height {key}")
    return presets


def verify_context(request, manifest):
    temp = load_project(manifest, manifest)
    part = temp["parts"].get(request.get("part_id"))
    checks = (
        request.get("project_id") == temp["project_id"],
        request.get("revision") == temp["revision"],
        request.get("manifest_sha256") == temp["manifest_sha256"],
        part is not None,
        bool(part) and request.get("asset_sha256") == part["hashes"],
        bool(part)
        and request.get("dependency_signature") == part["dependency_signature"],
    )
    if not all(checks):
        raise ValueError(
            "Запрос устарел или относится к другой детали / ревизии. Обновите ревью."
        )
    outdated = [key for key, value in part["geometry_evidence"].items() if value != "current"]
    if outdated:
        raise ValueError("Просмотр использует неподтверждённый или устаревший экспорт. "
                         "Обновите геометрию выбранной детали: " + ", ".join(outdated))
    print(
        json.dumps(
            {
                "project_id": temp["project_id"],
                "revision": temp["revision"],
                "part_id": request["part_id"],
                "status": "matched",
            },
            ensure_ascii=False,
        )
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("manifest", type=Path)
    ap.add_argument("--previous", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument(
        "--render",
        type=Path,
        help="Save fixed orthographic views, camera lock and provenance (numpy, Pillow)",
    )
    ap.add_argument(
        "--passes",
        type=Path,
        help="Show verified visual findings from a review_pass series",
    )
    ap.add_argument(
        "--verify-request",
        type=Path,
        help="Verify a dashboard request before editing current project.json",
    )
    args = ap.parse_args()
    if args.verify_request:
        verify_context(json.loads(args.verify_request.read_text()), args.manifest)
        return
    if not args.out:
        ap.error("--out is required to build a dashboard")
    out = args.out.resolve()
    revisions = [load_project(args.manifest, out)]
    if args.previous:
        previous = load_project(args.previous, out)
        current = revisions[0]
        if (
            any(
                previous[k] != current[k]
                for k in ("project_id", "units", "coordinates")
            )
            or previous["revision"] == current["revision"]
        ):
            raise ValueError(
                "Expected two distinct revisions of the same project in the same coordinates and units."
            )
        revisions.append(previous)
    presets = cameras(revisions)
    payload = {"revisions": revisions, "cameras": presets}
    if args.render:
        from review_render import render_views

        payload["gallery"] = render_views(
            revisions, presets, args.render.resolve(), out
        )
    if args.passes:
        live_proof = {(r["project_id"], r["revision"]): r for r in revisions}
        for f in sorted(args.passes.glob("pass-[0-9][0-9].json")):
            entry = json.loads(f.read_text())
            row = entry["evidence"]
            live = live_proof.get((row["project_id"], row["revision"]))
            if live is None:
                continue
            if (
                row["manifest_sha256"] != live["manifest_sha256"]
                or row["part_signatures"]
                != {pid: p["dependency_signature"] for pid, p in live["parts"].items()}
                or row["mesh_sha256"]
                != {pid: p["hashes"].get("mesh") for pid, p in live["parts"].items()}
                or row["references"]
                != [{k: r[k] for k in ("label", "sha256")} for r in live["references"]]
                or row["camera_sha256"]
                != sha(
                    (json.dumps(presets, indent=2, ensure_ascii=False) + "\n").encode()
                )
            ):
                raise ValueError(f"Stale visual pass: {f}")
            live["visual_review"] = {
                "pass": entry["pass"],
                "findings": entry["findings"],
            }
    template = (ASSETS / "template.html").read_text()
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace(
        "<", "\\u003c"
    )
    content = template.replace(
        "__APP__",
        (ASSETS / "review.bundle.js").read_text().replace("</script", "<\\/script"),
    ).replace("__DATA__", data)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(content)
    print(out)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, IndexError) as exc:
        raise SystemExit(str(exc))
