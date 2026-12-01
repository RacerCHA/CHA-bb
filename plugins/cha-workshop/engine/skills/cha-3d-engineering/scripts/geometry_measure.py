"""Measurements from the re-opened files. Numeric equality uses mm unless stated."""

import hashlib
import math
from pathlib import Path

import cadquery as cq
import numpy as np
import trimesh

from geometry_flat import CUT, POCKET, PILOT, read_dxf, read_svg

TOL = 0.001


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def bbox(shape):
    b = shape.BoundingBox()
    return [[b.xmin, b.ymin, b.zmin], [b.xmax, b.ymax, b.zmax]]


def extents(bounds):
    return [b - a for a, b in zip(*bounds)]


def exact(a, b):
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(exact(x, y) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=0, abs_tol=TOL)
    return a == b


def check(rows, group, key, required, measured, method, passed=None, reason=None):
    if passed is None:
        passed = exact(required, measured)
    status = (
        "не проверено"
        if measured is None
        else ("пройдено" if passed else "не пройдено")
    )
    rows.append(
        dict(
            group=group,
            id=key,
            required=required,
            measured=measured,
            method=method,
            status=status,
            reason=reason
            if reason
            else (None if passed else "Измерение отличается от требования."),
        )
    )


def read_step(path):
    return cq.importers.importStep(str(path)).val()


def shape_stats(shape):
    return {
        "solids": len(shape.Solids()),
        "valid": shape.isValid(),
        "bbox_mm": bbox(shape),
        "volume_mm3": shape.Volume(),
    }


def open_parts(directory, rows):
    result = {}
    for name in ("panel", "inlay"):
        shape = read_step(directory / f"{name}.step")
        check(
            rows,
            "geometry",
            name + ".solid",
            [1, True],
            [len(shape.Solids()), shape.isValid()],
            "OCCT STEP import, Solids and BRepCheck_Analyzer",
        )
        result[name] = shape
    return result


def cylinders(shape):
    circles = []
    for face in shape.Faces():
        if face.geomType() == "CYLINDER":
            cyl = face._geomAdaptor().Cylinder()
            pos = cyl.Location()
            bounds = bbox(face)
            axis = cyl.Axis().Direction()
            if abs(abs(axis.Z()) - 1) > 1e-7:
                raise ValueError("Non-vertical cylinder in panel")
            circles.append((pos.X(), pos.Y(), cyl.Radius(), bounds[0][2], bounds[1][2]))
    return sorted(circles)


def panel_features(shape):
    horizontal = [
        f
        for f in shape.Faces()
        if f.geomType() == "PLANE" and abs(f.normalAt().z) > 0.99999
    ]
    levels = sorted(
        (f for f in horizontal if f.outerWire().Edges()[0].geomType() == "LINE"),
        key=lambda f: f.Center().z,
    )
    if len(levels) != 3:
        raise ValueError(
            f"Expected base, pocket floor and top; found {len(levels)} horizontal faces"
        )
    return cylinders(shape), levels


def polygon(face):
    wire = face.outerWire()
    if len(wire.Edges()) != 4 or any(e.geomType() != "LINE" for e in wire.Edges()):
        raise ValueError("Expected a rectangular planar loop")
    return [(v.X, v.Y) for v in wire.Vertices()]


def canon(points):
    # Compare closed edges, including multiplicity; sorting just vertices would admit bow ties.
    rounded = [tuple(round(a, 5) for a in p) for p in points]
    return sorted(
        tuple(sorted((a, b))) for a, b in zip(rounded, rounded[1:] + rounded[:1])
    )


def flat_checks(directory, rows, circles, levels):
    expected_polys = sorted(
        [(CUT, canon(polygon(levels[2]))), (POCKET, canon(polygon(levels[1])))]
    )
    expected_holes = sorted(
        [(CUT if exact(c[3], levels[0].Center().z) else PILOT, *c[:3]) for c in circles]
    )
    for fmt, reader in (("dxf", read_dxf), ("svg", read_svg)):
        try:
            units_ok, polygons, holes = reader(directory / ("panel." + fmt))
            actual = sorted((name, canon(pts)) for name, pts in polygons)
            cond = (
                units_ok
                and actual == expected_polys
                and exact(expected_holes, sorted(holes))
            )
            check(
                rows,
                "export",
                "flat." + fmt,
                {"mm": True, "loops": expected_polys, "holes_x_y_r": expected_holes},
                {"mm": units_ok, "loops": actual, "holes_x_y_r": sorted(holes)},
                "Re-read mm, closed edges, layer, duplicate multiplicity and hole centres/radii against top STEP and pocket floor",
                cond,
            )
        except Exception as exc:
            check(
                rows,
                "export",
                "flat." + fmt,
                "STEP contours, mm",
                None,
                "Re-open and compare flat contours",
                False,
                str(exc),
            )


def assembly_checks(directory, rows, parts):
    assembly = cq.Assembly.importStep(str(directory / "assembly.step"))
    children = [
        (name.split("/")[-1], shape.moved(loc)) for shape, name, loc, _ in assembly
    ]
    check(
        rows,
        "assembly",
        "assembly.names",
        sorted(parts),
        sorted(n for n, _ in children),
        "STEP/XCAF product labels and locations",
    )
    placed = dict(children)
    for name, shape in parts.items():
        a = placed[name]
        check(
            rows,
            "assembly",
            name + ".world_bbox",
            bbox(shape),
            bbox(a),
            "Individual and assembly STEP world bounds",
        )
        # Symmetric difference catches a replaced or rotated shape even if its box is unchanged.
        delta = shape.cut(a).Volume() + a.cut(shape).Volume()
        check(
            rows,
            "assembly",
            name + ".same_solid",
            "<=0.001 mm3",
            delta,
            "OCCT symmetric difference in world frame",
            delta <= 0.001,
        )
    return placed


def connected_shells(mesh):
    parents = list(range(len(mesh.faces)))

    def root(i):
        while i != parents[i]:
            parents[i] = parents[parents[i]]
            i = parents[i]
        return i

    for a, b in mesh.face_adjacency:
        parents[root(a)] = root(b)
    return len({root(i) for i in range(len(parents))})


def mesh_checks(directory, rows, parts, profile):
    for name, shape in parts.items():
        mesh = trimesh.load_mesh(directory / (name + ".stl"), process=True)
        method = "Trimesh read binary STL in mm, merge coincident vertices"
        actual = [
            bool(mesh.is_watertight),
            bool(mesh.is_winding_consistent),
            bool(mesh.is_volume),
            connected_shells(mesh),
        ]
        check(
            rows,
            "export",
            name + ".mesh",
            [True, True, True, 1],
            actual,
            method
            + "; watertight, consistent winding, positive volume, connected bodies",
        )
        size = mesh.extents.tolist()
        check(
            rows,
            "export",
            name + ".mesh_size",
            extents(bbox(shape)),
            size,
            method + "; compare extent with per-part STEP",
        )
        volume = float(mesh.volume)
        check(
            rows,
            "export",
            name + ".mesh_volume",
            {"reference_mm3": shape.Volume(), "max_relative_error": 0.002},
            volume,
            method + "; signed mesh volume vs. STEP solid",
            abs(volume - shape.Volume()) / shape.Volume() <= 0.002,
        )
        check(
            rows,
            "print",
            name + ".floor",
            0,
            float(mesh.bounds[0, 2]),
            "Print STL minimum Z on bed",
        )
        limit = np.minimum(profile["bed_xyz"], profile["part_limit_xyz"])
        check(
            rows,
            "print",
            name + ".bed",
            {"max_xyz": limit.tolist()},
            size,
            "Axis-aligned STL in supplied print orientation; each part separately",
            bool(np.all(mesh.extents <= limit + TOL)),
        )
        # A geometric screening of level undersides; sloped faces report their own angles separately.
        off_bed = mesh.triangles[:, :, 2].max(axis=1) > TOL
        downward = mesh.face_normals[:, 2] < -1e-6
        below = int(np.count_nonzero(off_bed & downward))
        check(
            rows,
            "print",
            name + ".overhang",
            0,
            below,
            "Count all downward-facing STL facets away from Z=0, +Z print direction",
        )


def audit(directory, p, profile, rows):
    parts = open_parts(directory, rows)
    placed = assembly_checks(directory, rows, parts)
    panel, inlay = placed["panel"], placed["inlay"]
    bpan, bi = bbox(panel), bbox(inlay)
    all_circles, levels = panel_features(panel)
    low, floor, top = [face.Center().z for face in levels]
    circles = [c for c in all_circles if exact(c[3], low) and exact(c[4], top)]
    pilots = [c for c in all_circles if c not in circles]
    frozen = p["frozen"]
    check(
        rows,
        "dimensions",
        "panel_xyz",
        frozen["panel_xyz"],
        extents(bpan),
        "Re-opened STEP bounds",
    )
    check(
        rows,
        "dimensions",
        "panel_datum",
        [0, 0, 0],
        bpan[0],
        "Re-opened STEP XYZ lower bounds",
    )
    check(
        rows,
        "dimensions",
        "hole_count",
        3,
        len(circles),
        "Count vertical cylindrical faces",
    )
    mount = [c for c in circles if exact(c[2] * 2, frozen["fixed_diameter"])]
    service = [c for c in circles if c not in mount]
    check(
        rows,
        "dimensions",
        "fixed_centres",
        frozen["fixed_centres"],
        [list(c[:2]) for c in mount],
        "Axes of two cylindrical STEP faces, identified by diameter, ordered by X",
    )
    check(
        rows,
        "dimensions",
        "fixed_diameter",
        [frozen["fixed_diameter"]] * 2,
        [c[2] * 2 for c in mount],
        "Analytic cylindrical STEP radii",
    )
    if len(mount) == 2:
        check(
            rows,
            "dimensions",
            "fixed_pitch",
            frozen["fixed_pitch"],
            math.dist(mount[0][:2], mount[1][:2]),
            "Distance between STEP axes",
        )
    else:
        check(
            rows,
            "dimensions",
            "fixed_pitch",
            frozen["fixed_pitch"],
            None,
            "Distance between matched axes",
            False,
            "Число совпавших осей отличается от двух.",
        )
    check(
        rows,
        "dimensions",
        "service_centre",
        [p["service"]["centre"]],
        [list(c[:2]) for c in service],
        "Distinct cylindrical feature in re-opened STEP",
    )
    check(
        rows,
        "dimensions",
        "service_diameter",
        [p["service"]["diameter"]],
        [c[2] * 2 for c in service],
        "Analytic STEP radius doubled",
    )
    check(
        rows,
        "dimensions",
        "through",
        [[low, top]] * 3,
        [list(c[3:]) for c in circles],
        "Cylinder Z span vs. base and top planes",
    )
    pocket = bbox(levels[1])
    geom_gap = [bi[0][i] - pocket[0][i] for i in (0, 1)] + [
        pocket[1][i] - bi[1][i] for i in (0, 1)
    ]
    s = p["seat"]
    check(
        rows,
        "inlay",
        "inlay_xy",
        s["nominal_inlay"],
        extents(bi)[:2],
        "Dimensions of separate inlay STEP",
    )
    check(
        rows,
        "inlay",
        "pocket_centre",
        s["centre"],
        [(a + b) / 2 for a, b in zip(*pocket)][:2],
        "Pocket floor STEP bounding edges",
    )
    check(
        rows,
        "inlay",
        "clearance",
        [s["side_clearance"] + s["print_correction_per_side"]] * 4,
        geom_gap,
        "Distances between four facing edges of inlay and pocket floor",
    )
    check(
        rows,
        "inlay",
        "pocket_depth",
        s["depth"],
        top - floor,
        "Distance from top plane to STEP pocket floor",
    )
    check(
        rows,
        "inlay",
        "bottom_gap",
        0,
        bi[0][2] - floor,
        "Inlay lower face to pocket floor in assembly",
    )
    check(rows, "inlay", "proud", s["proud"], bi[1][2] - top, "Top faces in assembly")
    ret = s["retention"]
    inlay_bores = cylinders(inlay)
    check(
        rows,
        "inlay",
        "pilot_diameters",
        [ret["insert_pilot_diameter"]] * 2,
        [2 * c[2] for c in pilots],
        "Analytic radii of blind cylindrical faces",
    )
    check(
        rows,
        "inlay",
        "pilot_depths",
        [ret["insert_pilot_depth"]] * 2,
        [c[4] - c[3] for c in pilots],
        "Depths of blind STEP cylinder faces",
    )
    check(
        rows,
        "inlay",
        "pilot_mouth_z",
        [floor] * 2,
        [c[4] for c in pilots],
        "Blind cylinders open at pocket floor",
    )
    check(
        rows,
        "inlay",
        "screw_holes",
        [ret["clearance_diameter"]] * 2,
        [c[2] * 2 for c in inlay_bores],
        "Two through-bores of separate inlay STEP",
    )
    check(
        rows,
        "inlay",
        "screw_through",
        [[bi[0][2], bi[1][2]]] * 2,
        [list(c[3:]) for c in inlay_bores],
        "Cylinder Z spans inlay thickness",
    )
    cxy = s["centre"]
    axes = [[cxy[0] + side * ret["axis_pitch"] / 2, cxy[1]] for side in (-1, 1)]
    check(
        rows,
        "inlay",
        "aligned_screws",
        [axes, axes],
        [[list(c[:2]) for c in cs] for cs in (pilots, inlay_bores)],
        "Centres of both re-imported STEP bore pairs in assembly coordinates",
    )
    engagement = ret["screw_length"] - (bi[1][2] - floor)
    check(
        rows,
        "inlay",
        "thread_engagement_mm",
        {"positive": True, "max_insert_length": ret["insert_length"]},
        engagement,
        "Nominal underhead screw length minus measured clamped thickness, insert mouth flush",
        0 < engagement <= ret["insert_length"],
    )
    bottom_reserve = min(c[4] - c[3] for c in pilots) - engagement
    check(
        rows,
        "inlay",
        "screw_bottom_reserve_mm",
        ">0",
        bottom_reserve,
        "Measured shortest pilot depth minus nominal penetration",
        bottom_reserve > 0,
    )
    check(
        rows,
        "print",
        "pilot_floor_web",
        p["panel"]["thickness"] - s["depth"] - ret["insert_pilot_depth"],
        min(c[3] for c in pilots) - low,
        "Shortest pilot bottom to plane of panel underside",
    )
    common = panel.intersect(inlay).Volume()
    check(
        rows,
        "assembly",
        "interference_mm3",
        0,
        common,
        "OCCT intersection of re-opened solids",
    )
    sweep = cq.Solid.extrudeLinear(
        min(inlay.Faces(), key=lambda f: f.Center().z).outerWire(),
        [],
        cq.Vector(0, 0, top - bi[0][2] + extents(bi)[2] + 1),
    )
    check(
        rows,
        "assembly",
        "insertion_path_mm3",
        0,
        panel.intersect(sweep).Volume(),
        "Intersect panel with exact prismatic swept footprint along +Z removal path",
    )
    check(
        rows,
        "print",
        "pocket_floor_web",
        p["panel"]["thickness"] - s["depth"],
        floor - low,
        "Distance between two parallel planes under this pocket only",
    )
    check(
        rows,
        "print",
        "minimum_local_wall",
        "Minimum over all material walls",
        None,
        "Global local-thickness algorithm unavailable",
        False,
        "Измерен участок под карманом. Сплошная карта локальных толщин отсутствует.",
    )
    check(
        rows,
        "print",
        "process_detail",
        "Minimum printable detail for selected nozzle and material",
        None,
        "Slicer/toolpath inspection",
        False,
        "Слайсинг и измерение отпечатка этой ревизии не выполнялись.",
    )
    check(
        rows,
        "inlay",
        "physical_fit",
        "Физическая сборка, установка термовставок и удержание винтами",
        None,
        "Пробная сборка",
        False,
        "Образец не изготовлен.",
    )
    flat_checks(directory, rows, all_circles, levels)
    mesh_checks(directory, rows, parts, profile)
    return rows
