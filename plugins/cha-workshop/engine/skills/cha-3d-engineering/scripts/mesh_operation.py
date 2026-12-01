"""Audit an incoming STL/OBJ or perform a Boolean on closed meshes in a shared mm frame."""
import argparse
import hashlib
import importlib.metadata
import json
from pathlib import Path
import sys

try:
    import trimesh
except ImportError:
    trimesh = None


def load(path):
    # STL stores independent vertices per triangle. Weld coincidences; no hole filling.
    mesh = trimesh.load(path, process=True)
    if not isinstance(mesh, trimesh.Trimesh) or mesh.is_empty:
        raise ValueError("Expected one non-empty mesh, inspect and select scene objects explicitly")
    return mesh


def inspect(path, mesh):
    return {"file": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "triangles": len(mesh.faces), "vertices_after_weld": len(mesh.vertices),
            "components": len(mesh.split(only_watertight=False)),
            "bounds_mm": mesh.bounds.tolist(), "closed": bool(mesh.is_watertight),
            "consistent_winding": bool(mesh.is_winding_consistent),
            "oriented_closed_volume": "pass" if mesh.is_volume else "fail",
            "volume_mm3": float(mesh.volume) if mesh.is_volume else None}


def run(args):
    args.out.mkdir(parents=True, exist_ok=False)
    report = {"operation": args.operation, "units": "mm (caller confirmed)",
              "transforms": "original coordinates, weld coincident vertices on load",
              "versions": {},
              "inputs": []}
    try:
        packages = ["trimesh"] if args.operation == "inspect" else ["trimesh", "manifold3d"]
        for package in packages:
            report["versions"][package] = importlib.metadata.version(package)
        meshes = []
        for p in args.input:
            mesh = load(p)
            report["inputs"].append(inspect(p, mesh))
            meshes.append(mesh)
        if args.operation != "inspect":
            if len(meshes) != 2 or not all(m.is_volume for m in meshes):
                raise ValueError("Boolean requires two closed outward-oriented volumes")
            result = getattr(trimesh.boolean, args.operation)(meshes, engine="manifold", check_volume=True)
            if result.is_empty or not result.is_volume:
                raise ValueError("Boolean produced no printable closed volume")
            target = args.out / "result.stl"
            result.export(target)
            report["result"] = inspect(target, load(target))
            if report["result"]["volume_mm3"] is None:
                raise ValueError("STL roundtrip lost volume")
        report["status"] = "pass"
    except (ImportError, importlib.metadata.PackageNotFoundError) as exc:
        report.update(status="not_checked", reason=f"Missing runtime: {exc}")
    except Exception as exc:
        report.update(status="fail", reason=str(exc))
    (args.out / "report.json").write_text(json.dumps(report, indent=2)+"\n")
    return report


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("operation", choices=["inspect", "union", "difference", "intersection"])
    p.add_argument("input", type=Path, nargs="+")
    p.add_argument("--out", type=Path, required=True)
    r = run(p.parse_args())
    print(json.dumps(r, ensure_ascii=False, indent=2))
    sys.exit(r["status"] != "pass")
