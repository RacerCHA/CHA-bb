"""Manufacturing contours for the rectangular example. XY in mm, viewed from +Z."""

import xml.etree.ElementTree as ET

import ezdxf

CUT = "CUT"
POCKET = "POCKET"
PILOT = "INSERT_PILOT"
SVG = "{http://www.w3.org/2000/svg}"


def rectangle(xmin, ymin, xmax, ymax):
    return [(xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax)]


def contours(p):
    width, height = p["panel"]["width"], p["panel"]["height"]
    seat = p["seat"]
    cx, cy = seat["centre"]
    gap = seat["side_clearance"] + seat["print_correction_per_side"]
    hx, hy = (v / 2 + gap for v in seat["nominal_inlay"])
    holes = [(x, y, p["mount"]["diameter"] / 2) for x, y in p["mount"]["fixed_centres"]]
    holes.append((*p["service"]["centre"], p["service"]["diameter"] / 2))
    holes = [(CUT, x, y, r) for x, y, r in holes]
    ret = seat["retention"]
    for side in (-1, 1):
        holes.append(
            (
                PILOT,
                cx + side * ret["axis_pitch"] / 2,
                cy,
                ret["insert_pilot_diameter"] / 2,
            )
        )
    return (
        rectangle(0, 0, width, height),
        holes,
        rectangle(cx - hx, cy - hy, cx + hx, cy + hy),
    )


def write_flat(p, output):
    outer, holes, pocket = contours(p)
    width, height = outer[2]
    doc = ezdxf.new("R2010", units=ezdxf.units.MM)
    msp = doc.modelspace()
    for layer, polygon, colour in [(CUT, outer, 7), (POCKET, pocket, 5)]:
        doc.layers.new(layer, dxfattribs={"color": colour})
        msp.add_lwpolyline(polygon, close=True, dxfattribs={"layer": layer})
    doc.layers.new(PILOT, dxfattribs={"color": 1})
    for layer, x, y, r in holes:
        msp.add_circle((x, y), r, dxfattribs={"layer": layer})
    doc.saveas(output / "panel.dxf")

    root = ET.Element(
        "svg",
        xmlns=SVG[1:-1],
        width=f"{width}mm",
        height=f"{height}mm",
        viewBox=f"0 0 {width} {height}",
    )
    ET.SubElement(
        root, "title"
    ).text = f"{p['revision']} | through cuts CUT; blind pocket {p['seat']['depth']} mm"
    # Explicit reflection and absolute coordinates avoid importer-specific transforms.
    for layer, polygon, colour in [
        (CUT, outer, "black"),
        (POCKET, pocket, "blue"),
        (PILOT, None, "red"),
    ]:
        group = ET.SubElement(
            root,
            "g",
            id=layer,
            stroke=colour,
            fill="none",
            attrib={"stroke-width": "0.1"},
        )
        if polygon:
            coords = " ".join(f"{x},{height - y}" for x, y in polygon)
            ET.SubElement(group, "polygon", points=coords)
        for op, x, y, r in holes:
            if op == layer:
                ET.SubElement(group, "circle", cx=str(x), cy=str(height - y), r=str(r))
    ET.ElementTree(root).write(
        output / "panel.svg", encoding="utf-8", xml_declaration=True
    )


def read_dxf(path):
    doc = ezdxf.readfile(path)
    polys, holes = [], []
    for item in doc.modelspace():
        if item.dxftype() == "LWPOLYLINE" and item.closed:
            if any(bulge or sw or ew for _, _, sw, ew, bulge in item):
                raise ValueError("Unexpected arc or width in flat polygon")
            polys.append((item.dxf.layer, [(x, y) for x, y, *_ in item]))
        elif item.dxftype() == "CIRCLE" and item.dxf.layer in (CUT, PILOT):
            holes.append((item.dxf.layer, *item.dxf.center.vec2, item.dxf.radius))
        else:
            raise ValueError(
                f"Unexpected DXF entity {item.dxftype()} on {item.dxf.layer}"
            )
    return doc.units == ezdxf.units.MM and not doc.audit().has_errors, polys, holes


def read_svg(path):
    root = ET.parse(path).getroot()
    width, height = (
        float(root.attrib[k].removesuffix("mm")) for k in ("width", "height")
    )
    mm = all(root.attrib[k].endswith("mm") for k in ("width", "height"))
    viewbox = list(map(float, root.attrib["viewBox"].split()))
    polys, holes = [], []
    for node in root.iter():
        if "transform" in node.attrib or node.tag not in [
            SVG + t for t in ("svg", "title", "g", "polygon", "circle")
        ]:
            raise ValueError("Unexpected SVG transform or entity")
    for group in root.findall(SVG + "g"):
        for item in group:
            if item.tag == SVG + "polygon":
                points = [
                    tuple(map(float, s.split(",")))
                    for s in item.attrib["points"].split()
                ]
                polys.append((group.attrib["id"], [(x, height - y) for x, y in points]))
            elif item.tag == SVG + "circle" and group.attrib["id"] in (CUT, PILOT):
                holes.append(
                    (
                        group.attrib["id"],
                        float(item.attrib["cx"]),
                        height - float(item.attrib["cy"]),
                        float(item.attrib["r"]),
                    )
                )
            else:
                raise ValueError("Unexpected group or element in SVG")
    return mm and viewbox == [0, 0, width, height], polys, holes
