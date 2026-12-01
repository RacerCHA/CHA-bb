"""Run a small-displacement isotropic solid study with prescribed displacements (mm, N, MPa)."""
import argparse
import hashlib
import json
from itertools import combinations
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys


def executable(name):
    tool = shutil.which(name) or (Path("/Applications/FreeCAD.app/Contents/Resources/bin") / name)
    if not Path(tool).is_file():
        raise ValueError(f"{name}: unavailable")
    return str(tool)


def block(lines, section):
    return lines[lines.index("$" + section) + 2:lines.index("$End" + section)]


def make_deck(mesh, settings):
    lines = mesh.read_text().splitlines()
    groups = {}
    for line in block(lines, "PhysicalNames"):
        dim, tag, name = line.split(maxsplit=2)
        if dim == "2":
            groups[int(tag)] = name.strip('"')
    nodes = block(lines, "Nodes")
    xyz = {int(row[0]): tuple(map(float, row[1:])) for row in (line.split() for line in nodes)}
    qualities = []
    tetra = []
    sets = {name: set() for name in groups.values()}
    for line in block(lines, "Elements"):
        idx, kind, n_tags, *rest = map(int, line.split())
        coords = rest[n_tags:]
        if kind == 2 and rest[0] in groups:
            sets[groups[rest[0]]].update(coords)
        elif kind == 4:
            a, b, c, d = (xyz[k] for k in coords)
            u, v, w = ([q[i] - a[i] for i in range(3)] for q in (b, c, d))
            det = (u[0]*(v[1]*w[2]-v[2]*w[1]) - u[1]*(v[0]*w[2]-v[2]*w[0])
                   + u[2]*(v[0]*w[1]-v[1]*w[0]))
            if not math.isfinite(det) or det <= 0:
                raise ValueError(f"Nonpositive Jacobian for tetrahedron {idx}")
            edges_squared = sum(math.dist(x, y)**2 for x, y in combinations([a,b,c,d], 2))
            qualities.append(12*(det/2)**(2/3)/edges_squared)
            tetra.append(",".join(map(str, [idx, *coords])))
        elif kind not in (1, 2, 15):
            raise ValueError(f"Unsupported element {kind}, use first-order tetrahedra")
    if not tetra:
        raise ValueError("No volume elements")
    out = ["*NODE", *[",".join(line.split()) for line in nodes], "*ELEMENT, TYPE=C3D4, ELSET=body", *tetra]
    for name, members in sets.items():
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", name) or not members:
            raise ValueError(f"Invalid/empty surface group: {name}")
        out.append("*NSET, NSET=" + name)
        ids = sorted(members)
        out.extend(",".join(map(str, ids[i:i + 12])) for i in range(0, len(ids), 12))
    E, nu = settings["E_MPa"], settings["nu"]
    if not (0 < E and -1 < nu < 0.5):
        raise ValueError("Invalid elastic constants")
    out += ["*MATERIAL, NAME=solid", "*ELASTIC", f"{E},{nu}",
            "*SOLID SECTION, ELSET=body, MATERIAL=solid", "*STEP", "*STATIC", "*BOUNDARY"]
    for name, axis, value in settings["boundary_mm"]:
        if name not in sets or axis not in [1, 2, 3]:
            raise ValueError(f"Invalid boundary {name}/{axis}")
        out.append(f"{name},{axis},{axis},{value}")
    face = settings["observation_face"]
    if face not in sets:
        raise ValueError("Observation group missing")
    out += [f"*NODE PRINT, NSET={face}, TOTALS=YES", "RF",
            "*NODE FILE", "U", "*EL FILE", "S", "*END STEP"]
    return "\n".join(out)+"\n", len(nodes), len(tetra), min(qualities)


def solve(config, out):
    s = json.loads(config.read_text())
    geo = (config.parent / s["geometry"]).resolve()
    sizes = s["mesh_sizes_mm"]
    if len(sizes) < 2 or not all(a > b > 0 for a, b in zip(sizes, sizes[1:])):
        raise ValueError("At least two strictly decreasing mesh sizes required")
    axis = s["reaction_component"]
    if axis not in [1, 2, 3]:
        raise ValueError("Unknown reaction component")
    gmsh, ccx = map(executable, ["gmsh", "ccx"])
    out.mkdir(parents=True, exist_ok=False)
    runs = []
    for i, size in enumerate(sizes):
        d = out / f"mesh-{i+1}"
        d.mkdir()
        with (d / "gmsh.log").open("w") as log:
            subprocess.run([gmsh, str(geo), "-3", "-format", "msh2", "-order", "1",
                            "-clmin", str(size), "-clmax", str(size), "-o", "mesh.msh"],
                           cwd=d, stdout=log, stderr=subprocess.STDOUT, check=True, timeout=180)
        deck, nodes, elements, quality = make_deck(d / "mesh.msh", s)
        (d / "case.inp").write_text(deck)
        with (d / "ccx.log").open("w") as log:
            subprocess.run([ccx, "-i", "case"], cwd=d, stdout=log, stderr=subprocess.STDOUT,
                           check=True, timeout=180)
        data = (d / "case.dat").read_text()
        m = re.findall(r"total force[^\n]*\n\s*([-+0-9.Ee]+)\s+([-+0-9.Ee]+)\s+([-+0-9.Ee]+)", data, re.I)
        if len(m) != 1 or not (d / "case.frd").stat().st_size:
            raise ValueError("Missing/ambiguous reaction or displacement/stress field")
        runs.append({"mesh_size_mm": size, "nodes": nodes, "tetrahedra": elements,
                     "min_tetra_mean_ratio": quality, "reaction_N": float(m[0][axis-1]), "fields": f"{d.name}/case.frd"})
    last = runs[-1]["reaction_N"]
    delta = abs(last-runs[-2]["reaction_N"])/max(abs(last),1e-12)
    passed = math.isfinite(delta) and delta <= s["reaction_convergence_relative"] and runs[-1]["tetrahedra"] > runs[-2]["tetrahedra"]
    if "minimum_mean_ratio" in s:
        passed &= all(run["min_tetra_mean_ratio"] >= s["minimum_mean_ratio"] for run in runs)
    if "expected_reaction_N" in s:
        passed &= abs(last-s["expected_reaction_N"]) <= abs(s["expected_reaction_N"])*s["expected_relative_tolerance"]
    result = {"settings":s, "input_sha256":hashlib.sha256(config.read_bytes()).hexdigest(),
              "geometry_sha256":hashlib.sha256(geo.read_bytes()).hexdigest(),
              "runs":runs, "relative_reaction_change":delta, "status":"pass" if passed else "fail",
              "scope":"Convergence of monitored reaction only. Review local stresses, mesh quality and material assumptions separately."}
    (out / "results.json").write_text(json.dumps(result, indent=2)+"\n")
    return passed


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("settings", type=Path)
    p.add_argument("new_output", type=Path)
    a = p.parse_args()
    try:
        sys.exit(0 if solve(a.settings, a.new_output.resolve()) else 1)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        sys.exit(f"CHA CAE: {exc}")
