#!/usr/bin/env python3
"""Parameter example for a split tube clamp; digital study, no physical validation."""

import argparse
import json
import shutil
from pathlib import Path

import cadquery as cq

from geometry_measure import bbox, check, read_step, sha


def half(p, cap):
    length, width, height = (
        p[k] for k in ("breadth_along_tube", "across_bolts", "height")
    )
    inner_z = p["split_gap"] / 2
    outer_z = height / 2
    start = inner_z if cap else -outer_z
    r = (p["tube_od"] + p["bore_diameter_correction"]) / 2
    body = cq.Solid.makeBox(
        length, width, outer_z - inner_z, cq.Vector(-length / 2, -width / 2, start)
    )
    tube = cq.Solid.makeCylinder(
        r, length, cq.Vector(-length / 2, 0, 0), cq.Vector(1, 0, 0)
    )
    body = body.cut(tube)
    for side in (-1, 1):
        y = side * p["bolt_pitch"] / 2
        if cap:
            body = body.cut(
                cq.Solid.makeCylinder(
                    p["screw_clearance_diameter"] / 2,
                    outer_z - inner_z,
                    cq.Vector(0, y, inner_z),
                )
            )
            depth = p["washer_pocket_depth"]
            body = body.cut(
                cq.Solid.makeCylinder(
                    p["washer_pocket_diameter"] / 2,
                    depth,
                    cq.Vector(0, y, outer_z - depth),
                )
            )
        else:
            depth = p["insert_pilot_depth"]
            body = body.cut(
                cq.Solid.makeCylinder(
                    p["insert_pilot_diameter"] / 2,
                    depth,
                    cq.Vector(0, y, -inner_z - depth),
                )
            )
    return body.clean()


def generate(params, output):
    p = json.loads(params.read_text())
    if p["units"] != "mm" or any(
        v <= 0
        for k, v in p.items()
        if isinstance(v, (int, float)) and k != "bore_diameter_correction"
    ):
        raise ValueError("Expected positive dimensions in mm")
    r = (p["tube_od"] + p["bore_diameter_correction"]) / 2
    area = p["height"] / 2 - p["split_gap"] / 2
    pocket = p["washer_pocket_diameter"] / 2
    if not (
        0 < r < p["height"] / 2
        and p["split_gap"] / 2 < r
        and r + p["insert_pilot_diameter"] / 2 < p["bolt_pitch"] / 2
        and p["bolt_pitch"] / 2 + pocket < p["across_bolts"] / 2
        and pocket < p["breadth_along_tube"] / 2
        and max(p["washer_pocket_depth"], p["insert_pilot_depth"]) < area
    ):
        raise ValueError("Bore, bolts or counterbores do not fit stock")
    output.mkdir(parents=True, exist_ok=False)
    assembly = cq.Assembly(name="split-tube-clamp")
    for name in ("cap", "base"):
        shape = half(p, name == "cap")
        assembly.add(shape, name=name)
        cq.exporters.export(shape, str(output / (name + ".step")))
    assembly.export(str(output / "assembly.step"))
    rows = []
    assembly = cq.Assembly.importStep(str(output / "assembly.step"))
    parts = {path.split("/")[-1]: shape.moved(loc) for shape, path, loc, _ in assembly}
    check(
        rows,
        "geometry",
        "parts",
        ["base", "cap"],
        sorted(parts),
        "STEP/XCAF product labels",
    )
    for name, shape in parts.items():
        check(
            rows,
            "geometry",
            name + ".solid",
            [1, True],
            [len(shape.Solids()), shape.isValid()],
            "STEP import with OCCT",
        )
        imported = read_step(output / (name + ".step"))
        delta = shape.cut(imported).Volume() + imported.cut(shape).Volume()
        check(
            rows,
            "export",
            name + ".individual_step",
            0,
            delta,
            "Symmetric volume difference in assembly frame",
        )
        bores = []
        for face in shape.Faces():
            if face.geomType() == "CYLINDER":
                c = face._geomAdaptor().Cylinder()
                if abs(c.Axis().Direction().X()) > 0.99:
                    bores.append(c.Radius() * 2)
        check(
            rows,
            "dimensions",
            name + ".tube_bore",
            [r * 2],
            bores,
            "Diameter of cylindrical STEP faces with axis X",
        )
    check(
        rows,
        "assembly",
        "split_gap",
        p["split_gap"],
        bbox(parts["cap"])[0][2] - bbox(parts["base"])[1][2],
        "Opposed planar ranges from assembly STEP",
    )
    check(
        rows,
        "assembly",
        "interference_mm3",
        0,
        parts["base"].intersect(parts["cap"]).Volume(),
        "OCCT solid intersection",
    )
    check(
        rows,
        "physical",
        "physical_fit",
        "Фиксация на реальной трубе",
        None,
        "Печать, проверка размеров трубы, прижима и скольжения",
        False,
        "Цифровой пример. Физическая проверка трубы отсутствует.",
    )
    shutil.copyfile(params, output / "parameters.json")
    root = Path(__file__).resolve().parent
    for name in ("geometry_tube.py", "geometry_measure.py", "geometry_flat.py"):
        shutil.copyfile(root / name, output / name)
    result = {
        "node": p["id"],
        "checks": rows,
        "files": {s.name: sha(s) for s in output.iterdir() if s.is_file()},
    }
    (output / "report.json").write_text(
        json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    )
    return any(row["status"] == "не пройдено" for row in rows)


if __name__ == "__main__":
    cmd = argparse.ArgumentParser(description=__doc__)
    cmd.add_argument("--params", type=Path, required=True)
    cmd.add_argument("--out", type=Path, required=True)
    args = cmd.parse_args()
    raise SystemExit(generate(args.params, args.out))
