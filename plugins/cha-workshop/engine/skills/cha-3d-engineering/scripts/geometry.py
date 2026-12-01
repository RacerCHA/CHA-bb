#!/usr/bin/env python3
"""CHA rectangular panel and colour inlay. Build a new revision, re-audit, or inspect STEP."""

import argparse
import importlib.metadata as metadata
import json
import math
from pathlib import Path
import platform
import shutil
import sys

# A read-only audit must not add __pycache__ to a frozen revision.
sys.dont_write_bytecode = True

try:
    import cadquery as cq
    from geometry_project import SOURCES_BY_PART, part_parameters, project
    from geometry_flat import CUT, PILOT, contours, write_flat
    from geometry_measure import audit, check, read_step, sha, shape_stats
except ImportError as exc:
    raise SystemExit(
        f"CAD недоступен: {exc}. Выберите Python с CadQuery, ezdxf, trimesh и numpy."
    )

SOURCES = (
    "geometry.py",
    "geometry_flat.py",
    "geometry_measure.py",
    "geometry_project.py",
    "revision.py",
)
OPTIONAL = {"minimum_local_wall", "process_detail", "physical_fit"}


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def write(path, value):
    path.write_text(
        json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
        encoding="utf8",
    )


def profile_name(p):
    name = p["printer_profile"]
    if Path(name).name != name or name in (".", "..", "") or not name.endswith(".json"):
        raise ValueError("Printer profile must be a JSON filename alongside parameters")
    if name in ("parameters.json", "report.json", "build-info.json"):
        raise ValueError("Reserved printer profile name")
    return name


def dimensions(p):
    if p["units"] != "mm" or p["authority"] != "code":
        raise ValueError("Parameter builder accepts code-owned mm geometry only")
    panel, mount, service, seat = (p[k] for k in ("panel", "mount", "service", "seat"))
    w, h, t = (panel[k] for k in ("width", "height", "thickness"))
    d = seat["depth"]
    gap = seat["side_clearance"] + seat["print_correction_per_side"]
    values = [
        w,
        h,
        t,
        d,
        *seat["nominal_inlay"],
        mount["diameter"],
        service["diameter"],
    ]
    if not all(math.isfinite(x) and x > 0 for x in values) or not (
        0 < d < t and gap >= 0 and d + seat["proud"] > 0
    ):
        raise ValueError("Invalid panel, pocket, fit or hole dimensions")
    if len(mount["fixed_centres"]) != 2 or mount["diameter"] == service["diameter"]:
        raise ValueError(
            "Example uses two locating holes and a distinct service-hole diameter"
        )
    outer, holes, box = contours(p)
    x0, y0 = box[0]
    x1, y1 = box[2]
    if not (0 < x0 < x1 < w and 0 < y0 < y1 < h):
        raise ValueError("Pocket intersects the edge")
    ret = seat["retention"]
    if not (
        0 < ret["insert_pilot_depth"] < t - d
        and ret["axis_pitch"] > ret["insert_od"] > ret["insert_pilot_diameter"] > 0
        and ret["clearance_diameter"] > 0
    ):
        raise ValueError("Invalid heat insert pair")
    for index, (layer, x, y, r) in enumerate(holes):
        if not (r < x < w - r and r < y < h - r):
            raise ValueError("Hole intersects the panel edge")
        if layer == PILOT and not (
            x0 + ret["insert_od"] / 2 < x < x1 - ret["insert_od"] / 2
            and y0 + ret["insert_od"] / 2 < y < y1 - ret["insert_od"] / 2
        ):
            raise ValueError("Retention hardware extends beyond the seat")
        if (
            layer == CUT
            and math.hypot(max(x0 - x, 0, x - x1), max(y0 - y, 0, y - y1)) <= r
        ):
            raise ValueError("Hole intersects the pocket")
        if any(math.hypot(x - xb, y - yb) <= r + rb for _, xb, yb, rb in holes[:index]):
            raise ValueError("Holes overlap")
    return outer, holes, box


def make_panel(p):
    outer, holes, box = dimensions(p)
    t = p["panel"]["thickness"]
    panel = cq.Solid.makeBox(*outer[2], t)
    for layer, x, y, r in holes:
        height = t if layer == CUT else p["seat"]["retention"]["insert_pilot_depth"]
        base = 0 if layer == CUT else t - p["seat"]["depth"] - height
        panel = panel.cut(cq.Solid.makeCylinder(r, height, cq.Vector(x, y, base)))
    x0, y0 = box[0]
    x1, y1 = box[2]
    depth = p["seat"]["depth"]
    return panel.cut(
        cq.Solid.makeBox(x1 - x0, y1 - y0, depth, cq.Vector(x0, y0, t - depth))
    ).clean()


def make_inlay(p):
    s = p["seat"]
    w, h = s["nominal_inlay"]
    x, y = s["centre"]
    bottom = p["panel"]["thickness"] - s["depth"]
    height = s["depth"] + s["proud"]
    inlay = cq.Solid.makeBox(w, h, height, cq.Vector(x - w / 2, y - h / 2, bottom))
    retention = s["retention"]
    for side in (-1, 1):
        origin = cq.Vector(x + side * retention["axis_pitch"] / 2, y, bottom)
        inlay = inlay.cut(
            cq.Solid.makeCylinder(retention["clearance_diameter"] / 2, height, origin)
        )
    return inlay.clean()


def require_code_owner(directory, p):
    if (directory / "project.json").is_file():
        import revision

        manifest = revision.validate(directory)
        if manifest["project_id"] != p["project_id"] or any(
            manifest["parts"].get(name, {}).get("owner") != "code"
            for name in ("panel", "inlay")
        ):
            raise ValueError(
                "Use the current manual/external part source from project.json"
            )


def verified_previous(previous, p):
    if not previous:
        return None
    require_code_owner(previous, p)
    info = read(previous / "build-info.json")
    prev = read(previous / "parameters.json")
    if (
        info["authority"] != "code"
        or prev["authority"] != "code"
        or prev["project_id"] != p["project_id"]
    ):
        raise ValueError("Prior revision has another project or geometry owner")
    if (
        info["revision"] != prev["revision"]
        or prev["revision"] == p["revision"]
        or prev["frozen"] != p["frozen"]
    ):
        raise ValueError("Previous revision ID or frozen dimensions are incompatible")
    for path, digest in info["files"].items():
        rel = Path(path)
        if rel.is_absolute() or ".." in rel.parts or sha(previous / rel) != digest:
            raise ValueError(f"Prior revision evidence differs: {path}")
    if read(previous / "report.json")["required_failures"]:
        raise ValueError("Prior revision did not pass required checks")
    return prev


def verify(folder, p, profile):
    checks = []
    try:
        audit(folder, p, profile, checks)
    except Exception as exc:
        check(
            checks,
            "geometry",
            "required_audit",
            "Read and verify final files",
            None,
            "Re-open exported files",
            False,
            f"{type(exc).__name__}: {exc}",
        )
    failures = [
        v["id"] for v in checks if v["status"] != "пройдено" and v["id"] not in OPTIONAL
    ]
    return {
        "project_id": p["project_id"],
        "revision": p["revision"],
        "units": "mm",
        "cad_tolerance_mm": 0.001,
        "required_failures": failures,
        "checks": checks,
    }


def build(params, folder, previous):
    p = read(params)
    require_code_owner(params.parent, p)
    profile_path = params.parent / profile_name(p)
    profile = read(profile_path)
    dimensions(p)
    prev = verified_previous(previous, p)
    folder.mkdir(parents=True, exist_ok=False)
    write(folder / "parameters.json", p)
    shutil.copyfile(profile_path, folder / profile_name(p))
    source = Path(__file__).resolve().parent
    (folder / "source").mkdir()
    for name in SOURCES:
        shutil.copyfile(source / name, folder / "source" / name)
    reuse = {
        part: bool(
            prev
            and part_parameters(prev, part) == part_parameters(p, part)
            and all(
                (previous / "source" / name).is_file()
                and sha(source / name) == sha(previous / "source" / name)
                for name in dependencies
            )
        )
        for part, dependencies in SOURCES_BY_PART.items()
    }
    assembly = cq.Assembly(name=p["project_id"])
    for name, fn, color in (
        ("panel", make_panel, "gray45"),
        ("inlay", make_inlay, "steelblue"),
    ):
        step, stl = folder / (name + ".step"), folder / (name + ".stl")
        if reuse[name]:
            for f in (step, stl):
                shutil.copyfile(previous / f.name, f)
            shape = read_step(step)
        else:
            shape = fn(p)
            cq.exporters.export(shape, str(step))
            bb = shape.BoundingBox()
            bed_shape = shape.translate((-bb.xmin, -bb.ymin, -bb.zmin))
            cq.exporters.export(
                bed_shape, str(stl), tolerance=0.03, angularTolerance=0.08
            )
        assembly.add(shape, name=name, color=cq.Color(color))
    assembly.export(str(folder / "assembly.step"))
    write_flat(p, folder)
    report = verify(folder, p, profile)
    report["reuse"] = {
        **reuse,
        "previous_revision": prev["revision"] if prev else None,
    }
    if prev:
        previous_report = read(previous / "report.json")
        register = {row["id"]: row["measured"] for row in previous_report["checks"]}
        report["revision_comparison"] = {
            row["id"]: {"before": register.get(row["id"]), "after": row["measured"]}
            for row in report["checks"]
            if row["id"]
            in {
                "fixed_centres",
                "fixed_pitch",
                "fixed_diameter",
                "panel_xyz",
                "service_centre",
            }
        }
    write(folder / "report.json", report)
    files = {
        f.relative_to(folder).as_posix(): sha(f)
        for f in sorted(folder.rglob("*"))
        if f.is_file()
    }
    write(
        folder / "build-info.json",
        {
            "project_id": p["project_id"],
            "revision": p["revision"],
            "authority": "code",
            "units": "mm",
            "frame": p["frame"],
            "parts": {"panel": "Крепёжная панель", "inlay": "Декоративная вставка"},
            "tools": {
                "python": platform.python_version(),
                **{
                    n: metadata.version(n)
                    for n in ("cadquery", "cadquery-ocp", "ezdxf", "trimesh")
                },
            },
            "stl_placement": "Each part translated by negative world bounding-box minima; print at Z=0; STEP uses assembly coordinates.",
            "files": files,
        },
    )
    project(
        folder,
        p,
        profile,
        report,
        read(folder / "build-info.json"),
        prev["revision"] if prev else None,
    )
    print(
        json.dumps(
            {
                "revision": p["revision"],
                "directory": str(folder),
                "checks": len(report["checks"]),
                "required_failures": report["required_failures"],
                "reused_parts": reuse,
            },
            ensure_ascii=False,
        )
    )
    return bool(report["required_failures"])


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="Build a new output directory")
    b.add_argument("--params", type=Path, required=True)
    b.add_argument("--out", type=Path, required=True)
    b.add_argument("--previous", type=Path)
    a = sub.add_parser("audit", help="Re-read final files without modifying a revision")
    a.add_argument("--dir", type=Path, required=True)
    e = sub.add_parser(
        "enrich", help="Add shared manifest to an older verified panel bundle"
    )
    e.add_argument("--dir", type=Path, required=True)
    i = sub.add_parser("inspect", help="Measure any STEP file in mm")
    i.add_argument("--step", type=Path, required=True)
    i.add_argument("--expected-solids", type=int)
    args = cli.parse_args()
    if args.cmd == "build":
        return build(args.params, args.out, args.previous)
    if args.cmd == "inspect":
        stats = shape_stats(read_step(args.step))
        print(
            json.dumps(
                {"file": str(args.step), "sha256": sha(args.step), **stats}, indent=2
            )
        )
        return not stats["valid"] or (
            args.expected_solids is not None and stats["solids"] != args.expected_solids
        )
    p = read(args.dir / "parameters.json")
    report = verify(args.dir, p, read(args.dir / profile_name(p)))
    info = read(args.dir / "build-info.json")
    changes = [
        rel
        for rel, digest in info["files"].items()
        if not (args.dir / rel).is_file() or sha(args.dir / rel) != digest
    ]
    check(
        report["checks"],
        "export",
        "revision_hashes",
        [],
        changes,
        "SHA-256 of code, parameters, profile, reports and final exports",
    )
    if changes:
        report["required_failures"].append("revision_hashes")
    if args.cmd == "enrich":
        if report["required_failures"]:
            raise ValueError(
                f"Existing files failed audit: {report['required_failures']}"
            )
        archived = read(args.dir / "report.json")
        report["checks"] = [c for c in report["checks"] if c["id"] != "revision_hashes"]
        report["revision_comparison"] = archived.get("revision_comparison", {})
        project(
            args.dir,
            p,
            read(args.dir / profile_name(p)),
            report,
            info,
            archived.get("reuse", {}).get("previous_revision"),
        )
        print(args.dir / "project.json")
        return False
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return bool(report["required_failures"])


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        sys.exit(f"CAD: {exc}")
