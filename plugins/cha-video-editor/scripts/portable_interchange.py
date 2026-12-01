"""Package the immutable timeline and its referenced media, or rebase an extracted copy."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_STORED


def write_bundle(timeline, destination):
    directory = timeline.parent
    report = json.loads((directory / "report.json").read_text())
    media = sorted({Path(row["original"]) for row in report["entries"] if row["kind"] == "clip"})
    entries = {}
    with ZipFile(destination, "w", compression=ZIP_STORED, allowZip64=True) as archive:
        archive.write(timeline, timeline.name)
        archive.write(directory / "report.json", "report.json")
        archive.write(Path(__file__), "relink.py")
        for i, source in enumerate(media):
            if source.parent == directory / "Graphics":
                relative = "Graphics/" + source.name
            else:
                relative = f"Originals/{i:04d}/{source.name}"
            digest = hashlib.sha256()
            with source.open("rb") as origin, archive.open(relative, "w", force_zip64=True) as target:
                for chunk in iter(lambda: origin.read(1024 * 1024), b""):
                    digest.update(chunk)
                    target.write(chunk)
            entries[source.as_uri()] = {"file": relative, "sha256": digest.hexdigest()}
        manifest = {"revision": report["revision"], "timeline": timeline.name, "references": entries}
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        archive.writestr("README.txt",
            "Распакуйте ZIP целиком. Для импорта на исходном Mac откройте timeline.otio или timeline.xml.\n"
            "После переноса используйте Relink в монтажке с папками Originals и Graphics. "
            "Также можно выполнить python3 relink.py из распакованной папки. Он проверит все SHA-256 "
            "и создаст relinked.otio или relinked.xml с путями на этом компьютере.\n"
            "report.json содержит границы склеек и сведения о растрировании и потерях.\n")


def relink(directory):
    manifest = json.loads((directory / "manifest.json").read_text())
    urls = {}
    for uri, entry in manifest["references"].items():
        local = (directory / entry["file"]).resolve()
        local.relative_to(directory)
        with local.open("rb") as data:
            digest = hashlib.sha256()
            for chunk in iter(lambda: data.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != entry["sha256"]:
            raise ValueError("SHA-256: " + str(local))
        urls[uri] = local.as_uri()
    timeline = directory / manifest["timeline"]
    output = directory / ("relinked" + timeline.suffix)
    if timeline.suffix == ".otio":
        tree = json.loads(timeline.read_text())
        def replace(node):
            if isinstance(node, list):
                for value in node:
                    replace(value)
            if isinstance(node, dict):
                if isinstance(node.get("target_url"), str):
                    node["target_url"] = urls[node["target_url"]]
                for value in node.values():
                    replace(value)
        replace(tree)
        contents = json.dumps(tree, ensure_ascii=False, indent=2).encode()
    else:
        tree = ET.parse(timeline)
        for el in tree.iter("pathurl"):
            el.text = urls[el.text]
        contents = b'<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n' + ET.tostring(tree.getroot(), encoding="utf-8")
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
        tmp.write(contents)
    os.replace(tmp.name, output)
    print(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack", type=Path, metavar="TIMELINE")
    parser.add_argument("--output", type=Path, metavar="ZIP")
    options = parser.parse_args()
    if options.pack and options.output:
        write_bundle(options.pack.resolve(), options.output)
    elif not options.pack and not options.output:
        relink(Path(__file__).resolve().parent)
    else:
        parser.error("--pack requires --output")
