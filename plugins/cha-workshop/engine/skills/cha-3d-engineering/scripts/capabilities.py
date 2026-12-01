"""Report local engineering runtimes. Presence and successful project checks are separate."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys


def python_packages(executable, names):
    # Query the actual selected interpreter, which may be different for CAD and mesh work.
    probe = """import importlib.metadata as m,json,sys
data={}
for name in sys.argv[1:]:
    try: data[name]=m.version(name)
    except m.PackageNotFoundError: data[name]=None
print(json.dumps(data))"""
    try:
        return json.loads(subprocess.check_output([executable, "-c", probe, *names], text=True, timeout=15))
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        return {"status":"unavailable", "reason":str(exc)}


def cli(name, override=None):
    available = override or shutil.which(name)
    if not available and name in ("gmsh", "ccx"):
        available = Path("/Applications/FreeCAD.app/Contents/Resources/bin") / name
    if available and Path(available).is_file():
        return {"status":"located", "path":str(Path(available).resolve())}
    return {"status":"unavailable"}


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cad-python", default=sys.executable)
    p.add_argument("--mesh-python", default=sys.executable)
    p.add_argument("--cadmpeg", type=Path)
    p.add_argument("--config-dir", type=Path)
    a = p.parse_args()
    config = a.config_dir or Path(__file__).resolve().parents[1] / "assets/configurator"
    out = {"cad_python": a.cad_python, "mesh_python": a.mesh_python,
           "cad": python_packages(a.cad_python, ["cadquery","cadquery-ocp","ezdxf","trimesh","numpy","Pillow"]),
           "mesh": python_packages(a.mesh_python, ["trimesh","manifold3d"]),
           "cli": {name: cli(name, a.cadmpeg if name == "cadmpeg" else None) for name in ("node","npm","cadmpeg","gmsh","ccx")},
           "configurator": {}, "3dcad": "probe with cad_status in the connected app",
           "plasticity": "verify by opening current exchange file in installed GUI"}
    for name in ("makerjs","replicad","replicad-opencascadejs"):
        package = config/"node_modules"/name/"package.json"
        out["configurator"][name] = json.loads(package.read_text())["version"] if package.is_file() else None
    print(json.dumps(out,indent=2,ensure_ascii=False))
