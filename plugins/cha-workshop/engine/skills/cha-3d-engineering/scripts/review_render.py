"""Orthographic z-buffer stills from the same triangle data used by the offline viewer."""

import base64
import hashlib
import json
import os
from urllib.parse import quote

import numpy as np
from PIL import Image, ImageColor

WIDTH, HEIGHT = 840, 620


def unit(v):
    return v / np.linalg.norm(v)


def render(revision, camera):
    eye = np.array(camera["eye"])
    target = np.array(camera["target"])
    back = unit(eye - target)
    right = unit(np.cross(camera["up"], back))
    up = np.cross(back, right)
    basis = np.array([right, -up, back])
    scale = HEIGHT / camera["height"]
    pixels = np.full((HEIGHT, WIDTH, 3), [239, 241, 237], dtype=np.uint8)
    depth = np.full((HEIGHT, WIDTH), -np.inf)
    light = unit(back * 0.7 - right * 0.45 + up * 0.8)
    for part in revision["parts"].values():
        if "triangles" not in part:
            continue
        geom = (
            np.frombuffer(base64.b64decode(part["triangles"]), dtype="<f4")
            .reshape(-1, 3, 3)
            .astype(float)
        )
        projected = (geom - target) @ basis.T
        projected[:, :, :2] *= scale
        projected[:, :, :2] += [WIDTH / 2, HEIGHT / 2]
        base = np.array(ImageColor.getrgb(part["color"]))
        for plane, tri in zip(geom, projected):
            lo = np.maximum(np.floor(tri[:, :2].min(axis=0)).astype(int), 0)
            hi = np.minimum(
                np.ceil(tri[:, :2].max(axis=0)).astype(int) + 1, [WIDTH, HEIGHT]
            )
            if np.any(lo >= hi):
                continue
            x, y, z = tri.T
            denom = (y[1] - y[2]) * (x[0] - x[2]) + (x[2] - x[1]) * (y[0] - y[2])
            if abs(denom) < 1e-9:
                continue
            ys, xs = np.ogrid[lo[1] : hi[1], lo[0] : hi[0]]
            xs = xs + 0.5
            ys = ys + 0.5
            a = ((y[1] - y[2]) * (xs - x[2]) + (x[2] - x[1]) * (ys - y[2])) / denom
            b = ((y[2] - y[0]) * (xs - x[2]) + (x[0] - x[2]) * (ys - y[2])) / denom
            c = 1 - a - b
            zv = a * z[0] + b * z[1] + c * z[2]
            chunk = depth[lo[1] : hi[1], lo[0] : hi[0]]
            mask = (
                (a >= -1e-8)
                & (b >= -1e-8)
                & (c >= -1e-8)
                & (zv > chunk)
                & (zv < np.linalg.norm(eye - target))
            )
            normal = unit(np.cross(plane[1] - plane[0], plane[2] - plane[0]))
            normal *= 1 if np.dot(normal, back) >= 0 else -1
            tone = 0.63 + 0.40 * max(0, float(np.dot(normal, light)))
            pixels[lo[1] : hi[1], lo[0] : hi[0]][mask] = np.clip(
                base * tone, 0, 255
            ).astype(np.uint8)
            chunk[mask] = zv[mask]
    return Image.fromarray(pixels)


def render_views(revisions, cameras, directory, out):
    directory.mkdir(parents=True, exist_ok=True)

    def save_json(name, data):
        (directory / name).write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n"
        )

    def href(p):
        return quote(os.path.relpath(p, out.parent), safe="/")

    save_json("cameras.json", cameras)
    gallery = []
    proof = []
    for index, rev in enumerate(revisions):
        views = {}
        hashes = {}
        for key, cam in cameras.items():
            path = directory / f"{index + 1}-{key}.png"
            render(rev, cam).save(path)
            views[key] = href(path)
            hashes[key] = hashlib.sha256(path.read_bytes()).hexdigest()
        gallery.append(views)
        proof.append(
            {
                "project_id": rev["project_id"],
                "revision": rev["revision"],
                "manifest_sha256": rev["manifest_sha256"],
                "part_signatures": {
                    pid: p["dependency_signature"] for pid, p in rev["parts"].items()
                },
                "mesh_sha256": {
                    pid: p["hashes"].get("mesh") for pid, p in rev["parts"].items()
                },
                "references": [
                    {k: r[k] for k in ("label", "sha256")} for r in rev["references"]
                ],
                "orthographic_frame_px": [WIDTH, HEIGHT],
                "camera_sha256": hashlib.sha256(
                    (directory / "cameras.json").read_bytes()
                ).hexdigest(),
                "render_sha256": hashes,
            }
        )
    save_json("provenance.json", proof)
    return gallery
