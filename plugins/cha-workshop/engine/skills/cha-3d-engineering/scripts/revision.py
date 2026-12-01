"""Freeze a portable CHA project directory or check its engineering evidence."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                      allow_nan=False).encode()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def ident(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}", value):
        raise ValueError(f"Invalid stable ID: {value!r}")
    return value


def local(root, name):
    if not isinstance(name, str) or not name or Path(name).is_absolute() or ".." in Path(name).parts:
        raise ValueError(f"Expected relative file: {name!r}")
    path = root / name
    if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f"File missing or external: {name}")
    return path


def records(manifest):
    return manifest.get("checks", []) + manifest.get("artifacts", [])


def parameter_inputs(root, mapping):
    """Read the named fields from the real parameter files in this working copy."""
    values = {}
    for filename, fields in mapping.items():
        data = read(local(root, filename))
        if not isinstance(fields, list) or not fields:
            raise ValueError(f"Expected parameter field names for {filename}")
        selected = {}
        for field in fields:
            value = data
            try:
                for key in field.split("."):
                    value = value[key]
            except (KeyError, TypeError, AttributeError) as exc:
                raise ValueError(f"Missing parameter {filename}: {field}") from exc
            selected[field] = value
        values[filename] = selected
    return values


def signature(root, manifest, record):
    # Explicit dependencies retain results on untouched parts. Conservative default = all parts.
    parts = manifest["parts"]
    selected = record.get("depends_on", list(parts))
    if not isinstance(selected, list) or not selected:
        raise ValueError(f"Empty/invalid part dependency list: {record['id']}")
    trees = {}
    def visit(key, trail):
        if key in trees:
            return
        if key in trail or key not in parts:
            raise ValueError(f"Missing/cyclic part dependency: {key}")
        part = parts[key]
        for dep in part.get("depends_on", []):
            visit(dep, trail | {key})
        inputs = [part["source"], *part.get("inputs", [])]
        trees[key] = [part["owner"], part.get("parameters", {}), part.get("placement"),
                      part.get("depends_on", []), {p: digest(local(root, p)) for p in inputs}]
        if part.get("json_inputs"):
            trees[key].append(parameter_inputs(root, part["json_inputs"]))
    for key in selected:
        visit(key, set())
    files = list(record.get("inputs", []))
    if "file" in record:
        files.append(record["file"])
    context = {k: manifest.get(k) for k in ("units", "coordinates", "locked_dimensions",
                                               "manufacturing", "tools")}
    if record.get("json_inputs"):
        context["record_inputs"] = parameter_inputs(root, record["json_inputs"])
    extra = list(record.get("context_fields", []))
    if record.get("kind") in ("preview", "reference_match"):
        extra.extend(["references", "cameras"])
    for key in extra:
        context[key] = manifest.get(key)
    if "references" in extra:
        for ref in manifest.get("references", []):
            files.append(ref if isinstance(ref, str) else ref["path"])
    instruction = {k: v for k, v in record.items()
                   if k not in ("signature", "freshness", "measured_revision")}
    return fingerprint([manifest["project_id"], context, trees, instruction,
                        {p: digest(local(root, p)) for p in files}])


def validate(root):
    m = read(root / "project.json")
    for field in ("project_id", "revision"):
        ident(m[field])
    if m.get("parent") is not None:
        ident(m["parent"])
    if not m.get("coordinates") or m.get("units") != "mm" or not m.get("parts"):
        raise ValueError("Expected units=mm, coordinates and named parts")
    for key, part in m["parts"].items():
        ident(key)
        if part["owner"] not in ("code", "plasticity", "external"):
            raise ValueError(f"Unknown owner of {key}")
        for name in [part["source"], *part.get("inputs", [])]:
            local(root, name)
        for field in ("mesh", "step", "stl"):
            if part.get(field):
                local(root, part[field])
    signature(root, m, {"id": "all"})
    ids = [ident(r["id"]) for r in records(m)]
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate check/artifact ID")
    for r in m.get("checks", []):
        if not r.get("method") or "expected" not in r or r.get("status") not in ("pass", "fail", "not_checked"):
            raise ValueError(f"Invalid check {r['id']}")
        if r["status"] == "not_checked" and not r.get("reason"):
            raise ValueError(f"Missing reason for {r['id']}")
        if r["status"] != "not_checked" and (r.get("measured") is None or not r.get("inputs")):
            raise ValueError(f"Missing measured result or evidence file for {r['id']}")
    return m


def status(root, m):
    states = {}
    for record in records(m):
        state = "unverified"
        if record.get("signature"):
            try:
                current = signature(root, m, record)
            except (ValueError, OSError):
                current = None
            state = "current" if current == record["signature"] else "stale"
        states[record["id"]] = state
    return states


def inventory(root):
    items = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Snapshot contains a symlink: {path}")
        if path.is_file() and path.name not in (".DS_Store",) and path != root / "snapshot.json":
            items[str(path.relative_to(root))] = digest(path)
    return items


def verify(root):
    meta = read(root / "snapshot.json")
    m = read(root / "project.json")
    if any(meta.get(k) != m.get(k) for k in ("project_id", "revision", "parent")):
        raise ValueError("Snapshot metadata disagrees with manifest")
    if inventory(root) != meta["files"]:
        raise ValueError("Snapshot contents changed")
    return meta


def handoff_check(previous, current):
    for key, part in previous["parts"].items():
        if part["owner"] not in ("plasticity", "external"):
            continue
        new = current["parts"].get(key)
        if new is None or new["owner"] == "code":
            if not current.get("source_changes", {}).get(key, "").strip():
                raise ValueError(f"{key}: record deliberate removal or verified reconstruction from manual geometry")


def freeze(root, store):
    import fcntl
    folder = store.resolve()
    if root == folder or folder.is_relative_to(root) or root.is_relative_to(folder):
        raise ValueError("Keep working directory and snapshot store separate")
    m = validate(root)
    folder = folder / m["project_id"]
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / ".lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        revisions = {p.name: read(p / "snapshot.json") for p in folder.iterdir()
                     if p.is_dir() and not p.name.startswith(".")}
        heads = set(revisions) - {r.get("parent") for r in revisions.values()}
        if (heads and heads != {m.get("parent")}) or (not heads and m.get("parent") is not None):
            raise ValueError(f"Base revision must match current head: {heads}")
        if m["revision"] in revisions:
            raise ValueError("Revision already exists")
        previous = None
        if heads:
            parent = folder / m["parent"]
            verify(parent)
            previous = validate(parent)
            handoff_check(previous, m)
        original = inventory(root)
        with tempfile.TemporaryDirectory(prefix=".pending-", dir=folder) as temp:
            dest = Path(temp) / "staged"
            shutil.copytree(root, dest, symlinks=True, ignore=shutil.ignore_patterns(".DS_Store"))
            if original != inventory(dest) or original != inventory(root):
                raise ValueError("Working files changed during snapshot")
            # Record freshness in the frozen manifest so viewers cannot display stale evidence as fresh.
            current = validate(dest)
            if current != m:
                raise ValueError("Revision or manifest changed during snapshot")
            freshness = status(dest, current)
            for item in records(current):
                item["freshness"] = freshness[item["id"]]
            write(dest / "project.json", current)
            old_parts = previous["parts"] if previous else {}
            meta = {"project_id": m["project_id"], "revision": m["revision"], "parent": m.get("parent"),
                    "summary": m.get("change_summary", ""), "freshness": freshness,
                    "changed_inputs": sorted(k for k in set(original) | set(revisions.get(m.get("parent"), {}).get("files", {}))
                                             if original.get(k) != revisions.get(m.get("parent"), {}).get("files", {}).get(k)),
                    "removed_parts": sorted(set(old_parts) - set(m["parts"])), "files": inventory(dest)}
            write(dest / "snapshot.json", meta)
            dest.rename(folder / m["revision"])
        return {"snapshot": str(folder / m["revision"]), "freshness": freshness}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    subs = cli.add_subparsers(dest="cmd", required=True)
    for cmd in ("audit", "record", "freeze", "verify", "can-build"):
        p = subs.add_parser(cmd)
        p.add_argument("root", type=Path)
        if cmd == "record":
            p.add_argument("ids", nargs="+", help="Only checks actually rerun or artifacts produced")
        if cmd == "freeze":
            p.add_argument("--store", type=Path, required=True)
        if cmd == "can-build":
            p.add_argument("parts", nargs="+")
    args = cli.parse_args()
    root = args.root.resolve()
    if args.cmd == "record":
        import fcntl
        # The directory inode stays fixed while project.json is replaced atomically.
        fd = os.open(root, os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            return execute(args, root)
        finally:
            os.close(fd)
    return execute(args, root)


def execute(args, root):
    m = validate(root)
    if args.cmd == "verify":
        verify(root)
        return {"verified": m["revision"]}
    if args.cmd == "freeze":
        return freeze(root, args.store)
    if args.cmd == "can-build":
        for key in args.parts:
            if m["parts"][key]["owner"] != "code":
                raise ValueError(f"{key}: use current {m['parts'][key]['owner']} source: {m['parts'][key]['source']}")
        return {"code_owned": args.parts}
    if args.cmd == "record":
        if (root / "snapshot.json").exists():
            raise ValueError("Snapshot is read-only; use a working copy")
        index = {r["id"]: r for r in records(m)}
        for key in args.ids:
            item = index[key]
            item["signature"] = signature(root, m, item)
            item["measured_revision"] = m["revision"]
            item["freshness"] = "current"
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
            name = Path(stream.name)
        try:
            write(name, m)
            os.replace(name, root / "project.json")
        finally:
            with contextlib.suppress(FileNotFoundError):
                name.unlink()
    return status(root, m)


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False, indent=2))
    except (KeyError, TypeError, ValueError, OSError) as exc:
        sys.exit(f"CHA: {exc}")
