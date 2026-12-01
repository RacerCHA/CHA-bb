"""Map checked exports to the shared project manifest and create world-space previews."""

import json

import cadquery as cq

import revision
from geometry_measure import read_step


# One field set drives revision signatures, displayed values and per-part reuse.
COMMON = ("project_id", "authority", "units", "frame")
GEOMETRY_FIELDS = {
    "panel": (
        *COMMON,
        "panel",
        "mount",
        "service",
        "seat.centre",
        "seat.nominal_inlay",
        "seat.depth",
        "seat.side_clearance",
        "seat.print_correction_per_side",
        "seat.retention.axis_pitch",
        "seat.retention.insert_pilot_diameter",
        "seat.retention.insert_pilot_depth",
    ),
    "inlay": (
        *COMMON,
        "panel.thickness",
        "seat.centre",
        "seat.nominal_inlay",
        "seat.depth",
        "seat.proud",
        "seat.retention.axis_pitch",
        "seat.retention.clearance_diameter",
    ),
}
SOURCES_BY_PART = {
    "panel": ("geometry.py", "geometry_flat.py"),
    "inlay": ("geometry.py",),
}


def part_parameters(p, name):
    result = {}
    for field in GEOMETRY_FIELDS[name]:
        value = p
        for key in field.split("."):
            value = value[key]
        result[field] = value
    return result


def check_parameters(key, profile):
    fields = []
    extra = {}
    if key in {"panel_xyz", "fixed_centres", "fixed_diameter", "fixed_pitch"}:
        fields.append("frozen." + key)
    if key in {"fixed_centres", "fixed_pitch", "service_centre", "service_diameter"}:
        fields.append(
            "frozen.fixed_diameter"
        )  # geometric selector for the stationary pair
    if key in {"thread_engagement_mm", "screw_bottom_reserve_mm", "physical_fit"}:
        fields.extend(
            [
                "seat.retention.screw_length",
                "seat.retention.insert_length",
                "seat.retention.insert_od",
            ]
        )
    if key in {"physical_fit", "process_detail"}:
        fields.extend(
            [
                "seat.retention",
                "seat.side_clearance",
                "seat.print_correction_per_side",
                "printer_profile",
            ]
        )
        extra[profile] = [
            "units",
            "printer",
            "slicer",
            "usual_material",
            "selected_material",
            "nozzle_diameter",
            "layer_height",
            "verified_process_offsets",
        ]
    if key in {"panel.bed", "inlay.bed"}:
        fields.append("printer_profile")
        extra[profile] = ["units", "bed_xyz", "part_limit_xyz"]
    if key == "flat.svg":
        fields.append("revision")
    if fields:
        extra["parameters.json"] = list(dict.fromkeys(fields))
    return extra


def dependencies(row):
    key = row["id"]
    if key.startswith("flat."):
        return ["panel"], [
            "panel.step",
            "panel." + key.split(".")[-1],
            "source/geometry_flat.py",
        ]
    if key in {"screw_through", "screw_holes", "inlay_xy"}:
        return ["inlay"], ["inlay.step"]
    if key in {
        "pocket_centre",
        "pocket_depth",
        "pilot_diameters",
        "pilot_depths",
        "pilot_mouth_z",
        "pocket_floor_web",
        "pilot_floor_web",
    }:
        return ["panel"], ["panel.step"]
    if key.startswith(("panel.", "inlay.")):
        name, feature = key.split(".", 1)
        if feature in ("world_bbox", "same_solid"):
            return [name], ["assembly.step", name + ".step"]
        if feature.startswith("mesh") or feature in ("floor", "bed", "overhang"):
            return [name], [name + ".step", name + ".stl"]
        return [name], [name + ".step"]
    if row["group"] == "dimensions":
        return ["panel"], ["panel.step"]
    return ["panel", "inlay"], ["panel.step", "inlay.step", "assembly.step"]


def project(folder, p, profile, report, info, previous_revision):
    target = folder / "project.json"
    if target.exists():
        raise ValueError("Existing project.json already controls the geometry")
    parts = {}
    for name, colour in (("panel", "#565e67"), ("inlay", "#517a97")):
        mesh = name + ".world.stl"
        if (folder / mesh).exists():
            raise ValueError(f"Existing world mesh: {mesh}")
        shape = read_step(folder / (name + ".step"))
        cq.exporters.export(
            shape, str(folder / mesh), tolerance=0.03, angularTolerance=0.08
        )
        parts[name] = {
            "name": info["parts"][name],
            "owner": "code",
            "source": "source/geometry.py",
            "parameters": part_parameters(p, name),
            "json_inputs": {"parameters.json": list(GEOMETRY_FIELDS[name])},
            "inputs": ["source/geometry_flat.py"] if name == "panel" else [],
            "color": colour,
            "step": name + ".step",
            "stl": name + ".stl",
            "mesh": mesh,
        }
    checks = []
    codes = {"пройдено": "pass", "не пройдено": "fail", "не проверено": "not_checked"}
    for row in report["checks"]:
        depends, files = dependencies(row)
        if (
            row["group"] in {"dimensions", "inlay"}
            or row["id"].startswith("flat.")
            or row["id"].endswith("floor_web")
        ):
            files = list(dict.fromkeys([*files, "assembly.step"]))
        checks.append(
            {
                "id": row["id"],
                "group": row["group"],
                "expected": row["required"],
                "measured": row["measured"],
                "status": codes[row["status"]],
                "method": row["method"],
                "reason": row["reason"],
                "inputs": [*files, "source/geometry_measure.py"],
                "depends_on": depends,
                "json_inputs": check_parameters(row["id"], p["printer_profile"]),
            }
        )
    artifacts = []
    for name in parts:
        for role in ("step", "stl", "mesh"):
            artifacts.append(
                {
                    "id": name + ".export." + role,
                    "kind": role,
                    "file": parts[name][role],
                    "depends_on": [name],
                }
            )
    for fmt in ("svg", "dxf"):
        artifacts.append(
            {
                "id": "panel.drawing." + fmt,
                "kind": fmt,
                "file": "panel." + fmt,
                "json_inputs": {"parameters.json": ["revision"]}
                if fmt == "svg"
                else {},
                "depends_on": ["panel"],
            }
        )
    artifacts.append(
        {
            "id": "assembly.export.step",
            "kind": "step",
            "file": "assembly.step",
            "depends_on": ["panel", "inlay"],
        }
    )
    result = {
        "project_id": p["project_id"],
        "revision": p["revision"],
        "parent": previous_revision,
        "name": "Крепёжная панель с цветной вставкой",
        "units": "mm",
        "coordinates": p["frame"],
        "parts": parts,
        "locked_dimensions": p["frozen"],
        "manufacturing": profile,
        "tools": info["tools"],
        "checks": checks,
        "artifacts": artifacts,
        "references": [],
        "cameras": {},
        "change_summary": report.get("revision_comparison", {}),
    }
    for record in revision.records(result):
        record["signature"] = revision.signature(folder, result, record)
        record["measured_revision"] = p["revision"]
        record["freshness"] = "current"
    target.write_text(
        json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False) + "\n",
        encoding="utf8",
    )
    revision.validate(folder)
