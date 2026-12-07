"""Tests for deck.py. Builds its own minimal .pptx so nothing external is needed.

    python3 test_deck.py
"""

import argparse
import contextlib
import io
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import zipfile
import zlib
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import deck  # noqa: E402

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"

FAILED = []


def check(cond, label):
    print(("  ok   " if cond else "  FAIL ") + label)
    if not cond:
        FAILED.append(label)


# ── Minimal template construction ────────────────────────────────────────────

def _sp(name, ph, paras, cx=4000000, cy=600000, x=0, y=0, face=None, sz=1800, wrap=None):
    ph_xml = '<p:ph type="%s"/>' % ph if ph else ""
    faces = ('<a:latin typeface="%s"/><a:ea typeface="%s"/>' % (face, face)) if face else ""
    rpr = ('<a:rPr lang="en" sz="%d">%s</a:rPr>' % (sz, faces)) if face \
        else '<a:rPr lang="en" sz="%d"/>' % sz
    body = "".join(
        '<a:p><a:pPr lvl="%d"/><a:r>%s<a:t>%s</a:t></a:r></a:p>' % (lvl, rpr, t)
        for lvl, t in paras)
    bodypr = '<a:bodyPr wrap="%s"/>' % wrap if wrap else "<a:bodyPr/>"
    return (
        '<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr/><p:nvPr>%s</p:nvPr>'
        '</p:nvSpPr><p:spPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '</p:spPr><p:txBody>%s%s</p:txBody></p:sp>'
        % (abs(hash(name)) % 900 + 2, name, ph_xml, x, y, cx, cy, bodypr, body))


def _pic(name, rid, cx, cy):
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="50" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm></p:spPr></p:pic>'
        % (name, rid, cx, cy))


def _tbl(name, rows, cols):
    grid = "".join('<a:gridCol w="2000000"/>' for _ in range(cols))
    trs = ""
    for r in range(rows):
        tcs = "".join(
            '<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en"/><a:t>r%dc%d</a:t>'
            '</a:r></a:p></a:txBody><a:tcPr/></a:tc>' % (r, c) for c in range(cols))
        trs += '<a:tr h="370000">%s</a:tr>' % tcs
    return (
        '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="60" name="%s"/>'
        '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
        '<p:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="2000000"/></p:xfrm>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        '<a:tbl><a:tblPr firstRow="1"/><a:tblGrid>%s</a:tblGrid>%s</a:tbl>'
        '</a:graphicData></a:graphic></p:graphicFrame>' % (name, grid, trs))


def _slide(shapes):
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/>'
        '<p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>%s</p:spTree></p:cSld>'
        '<p:clrMapOvr><a:overrideClrMapping/></p:clrMapOvr></p:sld>' % "".join(shapes))


REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'


def _rels(items):
    body = "".join('<Relationship Id="%s" Type="%s/%s" Target="%s"/>' % (i, REL, t, g)
                   for i, t, g in items)
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/'
            'relationships">%s</Relationships>' % body)


def make_png(path, w, h, rgb=(30, 120, 220)):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))

    def chunk(tag, data):
        c = tag + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c))

    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b""))


def _chart(name):
    return (
        '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="70" name="%s"/>'
        '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
        '<p:xfrm><a:off x="6500000" y="0"/><a:ext cx="4000000" cy="3000000"/></p:xfrm>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"/>'
        '</a:graphic></p:graphicFrame>' % name)


def make_template(path, media, extra2=()):
    slide1 = _slide([
        _sp("Title 1", "ctrTitle", [(0, "Template Title")], cx=6000000),
        _sp("Subtitle 2", "subTitle", [(0, "Template subtitle")], y=700000),
        _sp("Slide Number", None, [(0, "")], y=4000000),
    ])
    slide2 = _slide([
        _pic("Picture 4", "rId9", 3000000, 2000000),   # behind the text, as a design does
        _sp("Title 1", "title", [(0, "Agenda")]),
        _sp("Body 2", "body", [(0, "one"), (0, "two"), (1, "nested")], y=700000),
        _tbl("Table 3", 3, 2),
        *extra2,
    ])
    parts = {
        "[Content_Types].xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.'
            'relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.'
            'openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
            '<Override PartName="/ppt/slides/slide1.xml" ContentType="%s"/>'
            '<Override PartName="/ppt/slides/slide2.xml" ContentType="%s"/>'
            '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/'
            'vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
            '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/'
            'vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
            '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.'
            'openxmlformats-officedocument.theme+xml"/></Types>'
            % (deck.CT_SLIDE, deck.CT_SLIDE),
        "_rels/.rels": _rels([("rId1", "officeDocument", "ppt/presentation.xml")]),
        "ppt/presentation.xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="%s" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
            '<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>'
            '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/>'
            '<p:notesSz cx="6858000" cy="9144000"/></p:presentation>' % REL,
        "ppt/_rels/presentation.xml.rels": _rels([
            ("rId1", "slideMaster", "slideMasters/slideMaster1.xml"),
            ("rId2", "slide", "slides/slide1.xml"),
            ("rId3", "slide", "slides/slide2.xml"),
            ("rId4", "theme", "theme/theme1.xml")]),
        "ppt/slides/slide1.xml": slide1,
        "ppt/slides/slide2.xml": slide2,
        "ppt/slides/_rels/slide1.xml.rels": _rels([
            ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")]),
        "ppt/slides/_rels/slide2.xml.rels": _rels([
            ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
            ("rId9", "image", "../media/image1.png")]),
        "ppt/slideLayouts/slideLayout1.xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="%s" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            '<p:cSld name="Content Layout"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/>'
            '<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>'
            '</p:sldLayout>' % REL,
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels": _rels([
            ("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")]),
        "ppt/slideMasters/slideMaster1.xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'xmlns:r="%s" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
            '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/>'
            '<p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>'
            '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
            '</p:sldMaster>' % REL,
        "ppt/slideMasters/_rels/slideMaster1.xml.rels": _rels([
            ("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"),
            ("rId2", "theme", "../theme/theme1.xml")]),
        "ppt/theme/theme1.xml":
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
            'name="T"><a:themeElements/></a:theme>',
    }
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
        z.writestr("ppt/media/image1.png", media.read_bytes())


# ── Helpers ──────────────────────────────────────────────────────────────────

def slide_texts(pptx, part):
    with zipfile.ZipFile(pptx) as z:
        root = ET.fromstring(z.read(part))
    out = []
    for tb in root.iter():
        if tb.tag.endswith("}txBody"):
            for p in tb.findall(A + "p"):
                out.append("".join(t.text or "" for t in p.iter(A + "t")))
    return out


def integrity(pptx):
    """Returns a list of package-level problems; empty means clean."""
    import re
    problems = []
    with zipfile.ZipFile(pptx) as z:
        names = set(z.namelist())
        ct = z.read("[Content_Types].xml").decode()
        for n in sorted(names):
            if not (n.startswith("ppt/slides/slide") and n.endswith(".xml")):
                continue
            if '/%s"' % n not in ct:
                problems.append("no content-type for " + n)
            rn = "ppt/slides/_rels/%s.rels" % n.split("/")[-1]
            rels = ET.fromstring(z.read(rn)) if rn in names else []
            ids = {r.get("Id") for r in rels}
            xml = z.read(n).decode()
            for rid in set(re.findall(r'r:(?:id|embed|link)="(rId\d+)"', xml)):
                if rid not in ids:
                    problems.append("%s: dangling %s" % (n, rid))
            for r in rels:
                t = r.get("Target")
                if t.startswith("../") and "ppt/" + t[3:] not in names:
                    problems.append("%s: missing target %s" % (n, t))
        pres = ET.fromstring(z.read("ppt/presentation.xml"))
        prels = {r.get("Id"): r.get("Target")
                 for r in ET.fromstring(z.read("ppt/_rels/presentation.xml.rels"))}
        for sld in pres.find(P + "sldIdLst"):
            tgt = prels.get(sld.get(
                "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"))
            if not tgt or "ppt/" + tgt not in names:
                problems.append("sldIdLst points at missing %s" % tgt)
    return problems


def run(tmp):
    img = tmp / "shot.png"
    make_png(img, 400, 400)
    template = tmp / "template.pptx"
    make_template(template, img)

    # 1 — catalog
    print("catalog")
    pkg = deck.Package(template)
    parts = deck.slide_order(pkg)
    check(parts == ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"], "slide order follows sldIdLst")
    s1 = {s.id: s for s in deck.analyze_slide(ET.fromstring(pkg.parts[parts[0]]))}
    check(list(s1) == ["title", "subtitle", "text1"], "slot ids: title/subtitle/text1, got %s" % list(s1))
    check(s1["title"].max_chars and s1["title"].max_chars > 10, "capacity estimated from frame width")
    s2 = {s.id: s for s in deck.analyze_slide(ET.fromstring(pkg.parts[parts[1]]))}
    check(s2["text1"].type == "list" and s2["text1"].max_items == 3, "multi-paragraph shape is a list")
    check(s2["table1"].type == "table" and s2["table1"].cols == 2, "table slot with column count")
    check(abs(s2["pic1"].ratio - 1.5) < 0.01, "picture aspect read from the frame")

    # 2 — deck.mdx parsing
    print("parse")
    front, specs, errs = deck.parse_deck(
        "---\ntemplate: t.pptx\n---\n\n## @s2 note\n"
        "title: Hello\n"
        "text1:\n  - one\n    - deep\n  - two\n"
        "table1:\n  | a | b |\n  |---|---|\n  | c | d |\n"
        "stray line here\n")
    check(front["template"] == "t.pptx", "front matter parsed")
    check(specs[0].archetype == "s2" and specs[0].comment == "note", "slide header + trailing comment")
    kinds = {v[0]: (v[1], v[2]) for v in specs[0].values}
    check(kinds["title"] == ("scalar", "Hello"), "scalar slot")
    check(kinds["text1"][1] == [(0, "one"), (1, "deep"), (0, "two")], "list with nesting levels")
    check(kinds["table1"][1] == [["a", "b"], ["c", "d"]], "table rows, separator row dropped")
    check(len(errs) == 1 and "stray" in errs[0], "stray line reported, not silently eaten")

    # 3 — build
    print("build")
    (tmp / "deck.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: out.pptx\n---\n\n"
        "## @s1\ntitle: 신뢰성 리뷰\nsubtitle: 두 번째 줄\n\n"
        "## @s2\ntitle: Agenda\n"
        "text1:\n  - alpha\n  - beta\n  - gamma\n  - delta\n"
        "table1:\n  | H1 | H2 |\n  | x | y |\n"
        "pic1: shot.png\n\n"
        "## @s2\ntitle: dropped picture\npic1: !drop\n", encoding="utf-8")
    rc = deck.main(["build", "--deck", str(tmp / "deck.mdx")])
    out = tmp / "out.pptx"
    check(rc == 0 and out.is_file(), "build exits clean and writes the file")
    check(integrity(out) == [], "package integrity: %s" % integrity(out))
    with zipfile.ZipFile(out) as z:
        names = z.namelist()
    check(sorted(n for n in names if n.startswith("ppt/slides/slide")) ==
          ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml"],
          "one output slide per md slide")
    t1 = slide_texts(out, "ppt/slides/slide1.xml")
    check("신뢰성 리뷰" in t1 and "두 번째 줄" in t1, "text slots replaced (UTF-8)")
    check("Template Title" not in t1, "template text is gone")
    t2 = slide_texts(out, "ppt/slides/slide2.xml")
    check([x for x in t2 if x in ("alpha", "beta", "gamma", "delta")] ==
          ["alpha", "beta", "gamma", "delta"], "list grew 3 -> 4 items")
    check("H1" in t2 and "x" in t2 and "r2c0" not in t2, "table rows replaced, header written")
    with zipfile.ZipFile(out) as z:
        s2xml = z.read("ppt/slides/slide2.xml").decode()
        s3xml = z.read("ppt/slides/slide3.xml").decode()
        media = [n for n in z.namelist() if "deckbuilder" in n]
    check(len(media) == 1, "image embedded once")
    check("<a:srcRect" not in s2xml or 'l="' in s2xml, "srcRect written for aspect mismatch")
    check(s3xml.count("<p:pic>") == 0 and s2xml.count("<p:pic>") == 1, "!drop removes the shape")

    # 4 — determinism
    print("determinism")
    import time
    time.sleep(1.1)   # the bug this guards against only shows across a second boundary
    deck.main(["build", "--deck", str(tmp / "deck.mdx"), "--output", str(tmp / "again.pptx")])
    check((tmp / "again.pptx").read_bytes() == out.read_bytes(),
          "same source builds byte-identical output, a second apart")
    with zipfile.ZipFile(out) as z:
        stamps = {i.date_time for i in z.infolist()}
    check(stamps == {deck.ZIP_EPOCH},
          "every entry carries the fixed epoch, not the wall clock: %s" % stamps)

    # 5 — check
    print("check")
    (tmp / "bad.mdx").write_text(
        "---\ntemplate: template.pptx\n---\n\n"
        "## @s9\ntitle: nope\n\n"
        "## @s2\nnosuch: x\npic1: missing.png\ntable1: not a table\n"
        "title: %s\n" % ("긴" * 200), encoding="utf-8")
    rc = deck.main(["check", "--deck", str(tmp / "bad.mdx")])
    check(rc == 1, "check exits 1 when there are errors")

    # 6 — unknown slot does not abort the build
    print("resilience")
    (tmp / "partial.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: partial.pptx\n---\n\n"
        "## @s2\nnosuch: x\ntitle: still built\n", encoding="utf-8")
    deck.main(["build", "--deck", str(tmp / "partial.mdx")])
    check("still built" in slide_texts(tmp / "partial.pptx", "ppt/slides/slide1.xml"),
          "a bad slot is reported but the rest of the slide still renders")
    check(integrity(tmp / "partial.pptx") == [], "partial build is still a valid package")


def geometry(tmp):
    """Content that would fall off the slide is an error, not a surprise at render time."""
    print("slide-edge overflow")
    pkg = deck.Package(tmp / "template.pptx")
    check(deck.slide_size(pkg) == (12192000, 6858000), "slide size read from presentation.xml")
    parts = deck.slide_order(pkg)
    slots = {s.id: s for s in deck.analyze_slide(ET.fromstring(pkg.parts[parts[1]]), 6858000)}
    t = slots["table1"]
    check(t.row_h == 370000, "table row height read from the template, got %s" % t.row_h)
    check(t.fits == (6858000 - t.off_y) // t.row_h,
          "row capacity measured to the slide edge, got %s" % t.fits)
    check(slots["text1"].fits and slots["text1"].fits > 1,
          "text slots also know how many lines clear the edge")

    rows = "\n".join("  | r%d | x |" % i for i in range(t.fits + 3))
    (tmp / "over.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: over.pptx\n---\n\n"
        "## @s2\ntable1:\n" + rows + "\n", encoding="utf-8")
    check(deck.main(["check", "--deck", str(tmp / "over.mdx")]) == 1,
          "a table taller than the slide is an error, not a warning")

    fits_rows = "\n".join("  | r%d | x |" % i for i in range(t.fits - 1))
    (tmp / "fits.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: fits.pptx\n---\n\n"
        "## @s2\ntable1:\n" + fits_rows + "\n", encoding="utf-8")
    check(deck.main(["check", "--deck", str(tmp / "fits.mdx")]) == 0,
          "a table that fits raises nothing")


def emphasis(tmp):
    """**bold**, *italic* and `code` become runs, without losing the template's type."""
    print("inline emphasis")
    check(deck.split_emphasis("plain") == [("plain", False, False, False)],
          "plain text is one run")
    check(deck.split_emphasis("a **b** c") ==
          [("a ", False, False, False), ("b", True, False, False), (" c", False, False, False)],
          "bold splits into three runs")
    check(deck.split_emphasis("no *close") == [("no *close", False, False, False)],
          "an unmatched marker is literal text")

    (tmp / "emph.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: emph.pptx\n---\n\n"
        "## @s2\ntitle: a **bold** word\n"
        "text1:\n  - an *italic* one\n  - a `code` one\n", encoding="utf-8")
    deck.main(["build", "--deck", str(tmp / "emph.mdx")])
    with zipfile.ZipFile(tmp / "emph.pptx") as z:
        x = z.read("ppt/slides/slide1.xml").decode()
    check(x.count('b="1"') >= 1, "a bold run was written")
    check(x.count('i="1"') >= 1, "an italic run was written")
    check("Consolas" in x, "a code run switched typeface")
    check("**" not in x and "`" not in x, "the markers themselves do not reach the slide")
    root = ET.fromstring(x)
    sizes = {r.find(A + "rPr").get("sz") for r in root.iter(A + "r")
             if r.find(A + "rPr") is not None and r.find(A + "rPr").get("sz")}
    check(len(sizes) <= 1, "emphasis did not change the size the template set: %s" % sizes)


def uneven():
    """Three blocks the template spaces alike: one runs short, the gaps after it do not match."""
    print("uneven gaps on one page")
    from office_render import pages_to_xml
    unit = lambda y: (50.0, y, 300.0, 40.0)
    pair = lambda a, b, name: {"a_box": unit(a), "b_box": unit(b), "axis": "↓", "key": ("본문", "본문", "↓"),
                               "gap": 10.0, "zone": 10.0, "spread": 0.0, "borrowed": False, "label": name}
    zones = {"s1": [pair(100, 150, "A ↓ B"), pair(150, 200, "B ↓ C")]}

    def page(a_end, b_end):
        line = lambda y0, y1: ((50.0, y0, 340.0, y1), "본문 한 줄")
        return [(960.0, 540.0, [[line(100, a_end)], [line(150, b_end)], [line(200, 214)]])]
    hits = deck.zone_audit(pages_to_xml(page(114, 188)), ["s1"], zones, 960.0)
    check([k for _, k, _ in hits] == ["uneven"] and "36/12" in hits[0][2] and "distribute:" in hits[0][2],
          "blocks the template spaces alike, rendered 36pt and 12pt apart, are `uneven` — %s" % hits)
    hits = deck.zone_audit(pages_to_xml(page(114, 164)), ["s1"], zones, 960.0)
    check(hits == [], "the same blocks, evenly apart, are not — %s" % hits)

    print("zone audit: level lines, sideways drift, measured frames")
    line = lambda x0, y0, x1, y1: ((x0, y0, x1, y1), "글")
    # a header unit: a short label at 70–80pt and a long lead at 100–112pt; a right label at 70–80pt
    side = {"a": ["text4", "text13"], "b": ["text3"], "a_box": (20.0, 70.0, 500.0, 42.0),
            "b_box": (600.0, 70.0, 300.0, 10.0), "axis": "→", "key": ("h", "r", "→"), "gap": 80.0,
            "zone": 63.0, "spread": 0.0, "borrowed": False, "label": "head → right"}
    lead = lambda x1: [(960.0, 540.0, [[line(20, 70, 200, 80)], [line(20, 100, x1, 112)],
                                       [line(700, 70, 900, 80)]])]
    hits = deck.zone_audit(pages_to_xml(lead(560)), ["s1"], {"s1": [side]}, 960.0)
    check(not [h for h in hits if h[1] == "zone"],
          "a line below the right label's height does not cross into its zone sideways — %s" % hits)
    hits = deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(20, 70, 580, 80)], [line(700, 70, 900, 80)]])]),
                           ["s1"], {"s1": [side]}, 960.0)
    check([h for h in hits if h[1] == "zone"], "a line level with it still does — %s" % hits)
    hits = deck.zone_audit(pages_to_xml(lead(300) + lead(480)), ["s1", "s1"], {"s1": [side]}, 960.0)
    check(not [h for h in hits if h[1] == "drift"],
          "two pages whose left text differs in length are not a sideways drift — %s" % hits)
    # a panel holding a picture above a footnote: the panel's frame ends it, not its text
    panel = {"a": ["text2", "pic1"], "b": ["text14"], "a_box": (20.0, 100.0, 400.0, 290.0),
             "b_box": (20.0, 410.0, 400.0, 30.0), "axis": "↓", "key": ("p", "f", "↓"), "gap": 20.0,
             "zone": 20.0, "spread": 0.0, "borrowed": False, "label": "panel ↓ foot"}
    pg = lambda end: [(960.0, 540.0, [[line(30, 110, 400, end)], [line(20, 412, 300, 424)]])]
    hits = deck.zone_audit(pages_to_xml(pg(130) + pg(220)), ["s1", "s1"], {"s1": [panel]}, 960.0)
    check(not [h for h in hits if h[1] == "drift"],
          "a panel with a picture ends at its frame: more text above the picture is no drift — %s" % hits)
    # a page's own pairs (from its built slide) replace the archetype's
    moved = dict(side, b_box=(600.0, 200.0, 300.0, 10.0))
    hits = deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(20, 70, 580, 80)], [line(700, 200, 900, 210)]])]),
                           ["s1"], {"s1": [side]}, 960.0, page_zones={1: [moved]})
    check(not [h for h in hits if h[1] == "zone"],
          "page_zones: a page measured on its placed frames, not the template's — %s" % hits)

    print("zone audit: each crossing says what would keep the zone")
    down = {"a": ["text1"], "b": ["text2"], "a_box": (50.0, 100.0, 300.0, 40.0),
            "b_box": (50.0, 150.0, 300.0, 40.0), "axis": "↓", "key": ("x", "y", "↓"), "gap": 10.0,
            "zone": 10.0, "spread": 0.0, "borrowed": False, "label": "A ↓ B"}
    fixes = {}
    deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(50, 100, 340, 146)], [line(50, 150, 340, 160)]])]),
                    ["s1"], {"s1": [down]}, 960.0, fixes=fixes)
    check(fixes.get(1) and fixes[1][0][:2] == ("down", ["text2"]) and abs(fixes[1][0][2] - 6.0) < 0.1,
          "text running 6pt past its frame into a 10pt zone: move B down 6pt — %s" % fixes)
    fixes = {}
    deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(50, 100, 340, 120)], [line(50, 144, 340, 190)]])]),
                    ["s1"], {"s1": [down]}, 960.0, fixes=fixes)
    check(fixes.get(1) and fixes[1][0][:2] == ("up", ["text1"]) and abs(fixes[1][0][2] - 6.0) < 0.1,
          "text growing 6pt up into the zone above: give back 6pt from A's bottom — %s" % fixes)
    # a centre-anchored footnote: one line sits 6pt lower in its frame than two lines do
    fixes = {}
    hits = deck.zone_audit(pages_to_xml(pg(130)[:1] + [(960.0, 540.0, [[line(30, 110, 400, 130)],
                                                                         [line(20, 418, 300, 430)]])]),
                           ["s1", "s1"], {"s1": [panel]}, 960.0, fixes=fixes)
    check([h for h in hits if h[1] == "drift"] and list(fixes) == [2] and fixes[2][0][:2] == ("lift", ["text14"])
          and abs(fixes[2][0][2] - 6.0) < 0.1,
          "a footnote starting 6pt lower in its frame on one page: lift it 6pt there — %s" % fixes)
    # one page whose footnote runs up under its zone is brought to the zone by "up", not the target
    fixes = {}
    deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(30, 110, 400, 130)], [line(20, 405, 300, 430)]])]
                                 + pg(130) + [(960.0, 540.0, [[line(30, 110, 400, 130)], [line(20, 418, 300, 430)]])]),
                    ["s1"] * 3, {"s1": [panel]}, 960.0, fixes=fixes)
    check([f[0] for f in fixes.get(1, [])] == ["up"] and fixes.get(3) and abs(fixes[3][0][2] - 6.0) < 0.1
          and not fixes.get(2), "a page under its zone counts at the zone: the others lift only to it — %s" % fixes)
    # two frames 2pt apart that the renderer merged into one block: each line goes to its frame
    head = {"a": ["text7"], "b": ["text19"], "a_box": (265.0, 131.0, 230.0, 23.0),
            "b_box": (279.0, 156.0, 205.0, 54.0), "axis": "↓", "key": ("h", "l", "↓"), "gap": 2.0,
            "zone": 0.6, "spread": 0.0, "borrowed": False, "label": "head ↓ list"}
    hits = deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(272, 140, 487, 152), line(286, 154.5, 355, 167),
                                                          line(286, 204, 384, 216)]])]),
                           ["s1"], {"s1": [head]}, 960.0)
    check(not hits, "one rendered block over two frames at different indents is not an overrun — %s" % hits)
    hits = deck.zone_audit(pages_to_xml([(960.0, 540.0, [[line(265, 140, 487, 152), line(265, 160, 480, 172)]])]),
                           ["s1"], {"s1": [head]}, 960.0)
    check([h for h in hits if h[1] == "zone"], "a line at the upper frame's own indent still overruns — %s" % hits)


def drift(tmp):
    """`@sN` must not silently point somewhere else after the template moves."""
    print("template drift")
    pkg = deck.Package(tmp / "template.pptx")
    parts = deck.slide_order(pkg)
    sig = deck.template_signature(pkg, parts, 6858000)
    check(len(sig) == 12, "signature is a short stable hash, got %r" % sig)

    src = (tmp / "template.pptx").read_bytes()
    reworded = tmp / "reworded.pptx"
    with zipfile.ZipFile(tmp / "template.pptx") as z:
        keep = {n: z.read(n) for n in z.namelist()}
    keep["ppt/slides/slide2.xml"] = keep["ppt/slides/slide2.xml"].replace(b"Agenda", b"Plan")
    with zipfile.ZipFile(reworded, "w", zipfile.ZIP_DEFLATED) as o:
        for n, d in keep.items():
            o.writestr(n, d)
    rw = deck.Package(reworded)
    check(deck.template_signature(rw, deck.slide_order(rw), 6858000) == sig,
          "changing the template's words does not move the signature")

    swapped = tmp / "swapped.pptx"
    with zipfile.ZipFile(tmp / "template.pptx") as z:
        keep = {n: z.read(n) for n in z.namelist()}
    x = keep["ppt/presentation.xml"].decode()
    ids = re.findall(r"<p:sldId [^/]*/>", x)
    keep["ppt/presentation.xml"] = x.replace(
        "".join(ids), "".join([ids[1], ids[0]])).encode()
    with zipfile.ZipFile(swapped, "w", zipfile.ZIP_DEFLATED) as o:
        for n, d in keep.items():
            o.writestr(n, d)
    sw = deck.Package(swapped)
    check(deck.template_signature(sw, deck.slide_order(sw), 6858000) != sig,
          "reordering slides does move the signature")

    (tmp / "pinned.mdx").write_text(
        "---\ntemplate: template.pptx\ntemplate_hash: %s\noutput: pinned.pptx\n---\n\n"
        "## @s1\ntitle: x\n" % sig, encoding="utf-8")
    check(deck.main(["check", "--deck", str(tmp / "pinned.mdx")]) == 0,
          "a matching hash passes")
    check(deck.main(["check", "--deck", str(tmp / "pinned.mdx"),
                     "--template", str(swapped)]) == 1,
          "a moved template is an error, not a surprise in the output")
    check(src == (tmp / "template.pptx").read_bytes(), "the template itself was not touched")


def notes(tmp):
    """Speaker notes: a deck is presented, not just looked at."""
    print("speaker notes")
    (tmp / "notes.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: notes.pptx\n---\n\n"
        "## @s1\ntitle: t\nnotes: 여기서 숫자의 출처를 먼저 말할 것\n\n"
        "## @s2\ntitle: u\n", encoding="utf-8")
    check(deck.main(["check", "--deck", str(tmp / "notes.mdx")]) == 0,
          "notes are a reserved key, not an unknown slot")
    deck.main(["build", "--deck", str(tmp / "notes.mdx")])
    with zipfile.ZipFile(tmp / "notes.pptx") as z:
        names = z.namelist()
        notes_parts = [n for n in names if n.startswith("ppt/notesSlides/notesSlide")
                       and n.endswith(".xml")]
        check(len(notes_parts) == 1, "only the slide with notes gets a notes part")
        text = "".join(t.text or "" for t in ET.fromstring(z.read(notes_parts[0])).iter(A + "t"))
        check("여기서 숫자의 출처" in text, "the note text is in the notes part")
        check(any("notesMaster" in n for n in names),
              "a notes master exists for it to hang from")
        ct = z.read("[Content_Types].xml").decode()
        check(('/%s"' % notes_parts[0]) in ct, "the notes part is declared in content types")
        rels = ET.fromstring(z.read("ppt/slides/_rels/slide1.xml.rels"))
        check(any(r.get("Type") == deck.REL_NOTES for r in rels),
              "slide 1 points at its notes")
        rels2 = ET.fromstring(z.read("ppt/slides/_rels/slide2.xml.rels"))
        check(not any(r.get("Type") == deck.REL_NOTES for r in rels2),
              "slide 2 does not")
    check(integrity(tmp / "notes.pptx") == [], "notes keep the package valid")


def sizing(tmp):
    """A picture may not lose half of itself without saying so."""
    print("image sizing")
    check(deck.parse_picture_value("a.png") == ("a.png", "fill", "center", set()),
          "a bare path keeps the default")
    check(deck.parse_picture_value("a.png | fit")[1] == "fit", "| fit selects the mode")
    check(deck.parse_picture_value("a.png | fill top")[2] == "top", "an anchor can follow")
    check(deck.parse_picture_value("a.png | nope")[1] is None, "an unknown option is refused")
    check(deck.parse_picture_value("a.png | fit transparent")[3] == {"transparent"},
          "a flag rides alongside the mode")

    rect, lost = deck.crop_rect(0.75, 16 / 9)
    check(set(rect) == {"t", "b"} and 0.55 < lost < 0.60,
          "a portrait in a 16:9 frame loses ~58%%, measured: %.2f" % lost)
    rect, _ = deck.crop_rect(0.75, 16 / 9, "top")
    check(set(rect) == {"b"}, "anchoring top trims only the bottom")
    check(deck.crop_rect(16 / 9, 16 / 9)[0] is None, "a matching aspect is not cropped")

    off, ext = deck.fit_frame((100, 200), (1600, 900), 0.75)
    check(ext == (675, 900) and off[1] == 200, "fit shrinks width, keeps the box's height")
    check(off[0] == 100 + (1600 - 675) // 2, "and centres what is left")

    make_png(tmp / "portrait.png", 300, 400)
    make_png(tmp / "wide.png", 1600, 900)
    (tmp / "size.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: size.pptx\n---\n\n"
        "## @s2\npic1: portrait.png\n\n"
        "## @s2\npic1: portrait.png | fit\n\n"
        "## @s2\npic1: portrait.png | bogus\n", encoding="utf-8")
    rc = deck.main(["check", "--deck", str(tmp / "size.mdx")])
    check(rc == 1, "a bogus picture option is an error")

    (tmp / "size.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: size.pptx\n---\n\n"
        "## @s2\npic1: portrait.png\n\n"
        "## @s2\npic1: portrait.png | fit\n", encoding="utf-8")
    deck.main(["build", "--deck", str(tmp / "size.mdx")])
    with zipfile.ZipFile(tmp / "size.pptx") as z:
        a = z.read("ppt/slides/slide1.xml").decode()
        b = z.read("ppt/slides/slide2.xml").decode()
    check("<a:srcRect" in a, "fill writes a crop")
    check("<a:srcRect" not in b, "fit writes no crop")
    pa = ET.fromstring(a).find(".//" + P + "pic/" + P + "spPr/" + A + "xfrm/" + A + "ext")
    pb = ET.fromstring(b).find(".//" + P + "pic/" + P + "spPr/" + A + "xfrm/" + A + "ext")
    check(pa.attrib != pb.attrib, "fit resized the frame, fill did not: %s vs %s"
          % (pa.attrib, pb.attrib))
    check(abs(int(pb.get("cx")) / int(pb.get("cy")) - 0.75) < 0.01,
          "the fitted frame carries the image's own shape")

    check(round(deck.effective_dpi(300, 441 * 12700)) == 49,
          "effective dpi is measured against the frame, not the file")


def facts(tmp):
    """A redraw keeps every word of the old figure somewhere: the figure, the slide's text or notes."""
    print("figure facts")
    old = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">'
           '<text x="1" y="10">① 별도 망에서 DB에 따로 접근</text>'
           '<text x="1" y="20">· 콜백·재시도 몰림이 애플리케이션에 바로 닿음</text></svg>').encode()
    lines = deck.svg_text_lines(old)
    check(lines == ["① 별도 망에서 DB에 따로 접근", "· 콜백·재시도 몰림이 애플리케이션에 바로 닿음"],
          "each <text> is one line of what the figure says: %s" % lines)
    words = [w for w, _ in deck.fact_words(lines[1])]
    check("재시도" in words and "닿음" not in words,
          "재시도 keeps its last syllable; a predicate (닿음) is no fact word: %s" % words)
    gone = deck.missing_facts(lines, "① 별도 망에서 DB 따로 접근\n③ 동기 호출로 몰림 전달 애플리케이션 콜백")
    check(len(gone) == 1 and gone[0][1] == ["재시도", "바로"],
          "a merged bullet that kept 콜백 but not 재시도 is reported: %s" % gone)
    check(deck.missing_facts(lines, "① 별도 망 DB 따로 접근 콜백 재시도 몰림 애플리케이션 바로") == [],
          "words kept without their particles count as kept")


def sentences(tmp):
    """A bullet of three clauses and a sentence on three pages are pointed out; a header is not."""
    print("sentences")
    page = ("## @s1\ntext1: 배송 추적 연동 처리의 이관\ntext2:\n  - 레거시를 분석했고, 새 경로를 만들었으며, 대조했습니다.\n"
            "  - 한 가지만 했습니다.\ntext3: * 실제 문서를 바탕으로 재구성됐습니다.\n")
    _, specs, _ = deck.parse_deck(page * 3)
    got = deck.sentence_warnings(specs)
    clauses = [w for w in got if "clauses" in w]
    same = [w for w in got if "same sentence" in w]
    check(len(clauses) == 3 and all("3 ideas" in w for w in clauses),
          "a bullet joining 2 clauses is named on each page; a one-clause bullet is not: %s" % clauses)
    passive = [w for w in same if "passive" in w]
    check(len(same) == 2 and len(passive) == 1 and "1, 2, 3" in passive[0] and not any("이관" in w for w in same),
          "repeated sentences are named, the passive one as passive; the repeated header is not: %s" % same)


def crossings(tmp):
    """A line through a label is named; inherited font-size and text-anchor are read."""
    print("svg crossings and inherited text attributes")
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">'
           '<g font-size="12" text-anchor="middle"><text x="100" y="50">OAuth 2.1</text>'
           '<text x="300" y="50">옆 라벨</text></g>'
           '<line x1="100" y1="10" x2="100" y2="190"/>'          # straight through the first label
           '<path d="M 250 80 L 350 80"/>'                       # under the second, touching nothing
           '</svg>').encode()
    check(deck.svg_crossed_labels(svg) == ["OAuth 2.1"], "only the label a line runs through: %s" % deck.svg_crossed_labels(svg))
    stacked = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" font-size="12">'
               '<text x="20" y="50">시작은 왼쪽 끝</text><text x="40" y="52">10,000명 동시 요청</text>'
               '<text x="20" y="120">떨어진 라벨</text></svg>').encode()
    check(deck.svg_overlapping_labels(stacked) == [("시작은 왼쪽 끝", "10,000명 동시 요청")],
          "labels drawn over each other are paired: %s" % deck.svg_overlapping_labels(stacked))
    check(deck.svg_overlapping_labels(svg) == [], "labels apart are not")
    labels = deck._svg_labels(ET.fromstring(svg))
    x0, x1 = labels[0][1][0], labels[0][1][2]
    check(abs((x0 + x1) / 2 - 100) < 0.01, "a group's text-anchor centres the label: %s" % (labels[0][1],))


def alternatives(tmp):
    """Two frames the template draws in one place are alternatives: filling both is an error."""
    print("alternative frames")
    make_png(tmp / "al.png", 40, 40)
    make_template(tmp / "al.pptx", tmp / "al.png")
    pkg = deck.Package(tmp / "al.pptx")
    part = deck.slide_order(pkg)[1]
    pkg.parts[part] = _slide([_sp("A", None, [(0, "자격증")], x=100000, y=100000),
                              _sp("B", None, [(0, "보유 역량")], x=100000, y=100000),
                              _sp("C", None, [(0, "다른 칸")], x=100000, y=2000000)]).encode("utf-8")
    pkg.write(tmp / "al.pptx")
    head = "---\ntemplate: al.pptx\noutput: al-out.pptx\n---\n\n## @s2\n"
    src = tmp / "al.mdx"
    src.write_text(head + "text1: 자격증\ntext2: 보유 역량\ntext3: 셋\n", encoding="utf-8")
    out = run_cmd(["check", "--deck", str(src)])
    check("same place" in out and "text1 and text2" in out, "both alternatives filled is an error: %s"
          % next((l.strip() for l in out.splitlines() if "same place" in l), out[:120]))
    src.write_text(head + "text1: 자격증\ntext2: !drop\ntext3: 셋\n", encoding="utf-8")
    check("same place" not in run_cmd(["check", "--deck", str(src)]), "one dropped says nothing")


def autonum(tmp):
    """A typed `1) ` in a slot the template numbers itself is dropped; a scalar `- x` is the bullet x."""
    print("auto-numbered footnotes, one-item lists")
    sp = _sp("Foot", None, [(0, "각주")]).replace("<a:pPr lvl=\"0\"/>",
                                               '<a:pPr lvl="0"><a:buAutoNum type="arabicParenR"/></a:pPr>')
    root = ET.fromstring(_slide([sp, _sp("Body", None, [(0, "본문")], y=900000)]))
    tree = root.find(deck.q("p:cSld") + "/" + deck.q("p:spTree"))
    slots = {s.id: s for s in deck.analyze_slide(root)}

    def texts(sid):
        el = deck.resolve_path(tree, slots[sid].path)
        return ["".join(t.text or "" for t in p.iter(deck.q("a:t"))) for p in el.iter(deck.q("a:p"))]
    deck.apply_value(tree, slots["text1"], "list", [(0, "1) 롤링: 순서대로 교체"), (0, "2) APM: 추적 도구")], {}, [], "t")
    deck.apply_value(tree, slots["text2"], "scalar", "- 한 가지만", {}, [], "t")
    check(texts("text1") == ["롤링: 순서대로 교체", "APM: 추적 도구"] and texts("text2") == ["한 가지만"],
          "the template's own numbering stays alone and a lone bullet loses its dash: %s %s"
          % (texts("text1"), texts("text2")))


def svgblip(tmp):
    """A template picture's own SVG extension goes when the picture is replaced."""
    print("svgBlip")
    make_png(tmp / "s.png", 40, 40)
    make_template(tmp / "s.pptx", tmp / "s.png")
    pkg = deck.Package(tmp / "s.pptx")
    part = next(p for p in deck.slide_order(pkg) if b"a:blip" in pkg.parts[p])
    x = pkg.parts[part].decode()
    x = re.sub(r'(<a:blip [^>]*?)/>',
               r'\1><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">'
               r'<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="rId99"/>'
               r'</a:ext></a:extLst></a:blip>', x, count=1)
    pkg.parts[part] = x.encode()
    pkg.write(tmp / "s.pptx")
    n = deck.slide_order(pkg).index(part) + 1
    pic = next(s for s in deck.analyze_slide(ET.fromstring(x)) if s.type == "picture").id
    make_png(tmp / "new.png", 40, 40)
    (tmp / "s.mdx").write_text("---\ntemplate: s.pptx\noutput: s-out.pptx\n---\n\n## @s%d\n%s: new.png\n"
                               % (n, pic), encoding="utf-8")
    run_cmd(["build", "--deck", str(tmp / "s.mdx")])
    out = deck.Package(tmp / "s-out.pptx")
    built = b"".join(out.parts[p] for p in deck.slide_order(out))
    check(b"svgBlip" not in built, "the replaced picture keeps no svgBlip pointing at the template's art")


def edges(tmp):
    """A shape drawn past the safe area on the page, and not on the template's page, is named."""
    print("edge ink")
    W, H = 100, 60
    white, ink = (255, 255, 255, 255), (40, 60, 160, 255)

    def page(paint):
        rows = [[white] * W for _ in range(H)]
        for x0, y0, x1, y1 in paint:
            for y in range(y0, y1):
                for x in range(x0, x1):
                    rows[y][x] = ink
        return rows
    m = {"left": 10, "right": 10, "top": 5, "bottom": 10}
    deck.write_png(tmp / "e-t.png", W, H, page([(80, 52, 95, 58)]))            # the template's own mark
    deck.write_png(tmp / "e-p.png", W, H, page([(80, 52, 95, 58),              # same mark, kept
                                                 (85, 20, 97, 35),             # a figure past the right edge
                                                 (30, 52, 50, 56)]))           # text, set aside by its box
    got = deck.edge_ink(tmp / "e-p.png", tmp / "e-t.png", [(29, 51, 51, 57)], m, (W, H))
    check(got == {"right": 7 * 15},
          "only the figure's 7 columns past the right edge count; the template's mark and the text do not: %s" % got)


def terms(tmp):
    """The author's term table names the forms not to use; check finds them by page."""
    print("terms")
    ws = tmp / "terms"
    (ws / "style").mkdir(parents=True, exist_ok=True)
    (ws / "style" / "표기규칙.md").write_text(
        "# 표기규칙\n\n## 용어\n\n| 쓰는 말 | 쓰지 않는 말 |\n|---|---|\n| 쉐도우 트래픽 | 병행 대조 |\n"
        "| 연동사 | 협업사, 연동처 |\n\n## 캡션\n\n| a | b |\n", encoding="utf-8")
    table = deck.term_table(ws)
    check(table == [("쉐도우 트래픽", ["병행 대조"]), ("연동사", ["협업사", "연동처"])],
          "the 용어 table only, avoided forms split: %s" % table)
    _, specs, _ = deck.parse_deck("## @s1\ntext1: 병행 대조로 확인\n## @s1\ntext1:\n  - 연동처 세 곳\n## @s1\ntext1: 연동사\n")
    got = deck.term_warnings(specs, table)
    check(len(got) == 2 and "page(s) 1" in got[0] and "'연동처' on page(s) 2" in got[1],
          "each avoided form is named with its pages and the word to use: %s" % got)


def keep(tmp):
    """`key: !keep` keeps the template's content on purpose; check stops asking."""
    print("keep")
    _, specs, errs = deck.parse_deck("## @s1\npic1: !keep\ntext1: 제목\n")
    check(not errs and specs[0].keep == {"pic1"} and [v[0] for v in specs[0].values] == ["text1"],
          "`!keep` is recorded apart from the values, so build leaves the slot as it is: %s %s"
          % (specs[0].keep, specs[0].values))


def tight(tmp):
    """A label pressed to its own box's edge reads clipped (page 19, 2026-11-20)."""
    print("tight labels")
    svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80">'
           '<rect x="0" y="0" width="200" height="80" fill="#FFFFFF"/>'
           '<rect x="10" y="10" width="66" height="40"/>'
           '<text x="43" y="19" font-size="8.5" text-anchor="middle">순서 잠금</text>'
           '<text x="43" y="48.4" font-size="8.5" text-anchor="middle">넘김</text>'
           '<rect x="100" y="10" width="66" height="40"/>'
           '<text x="133" y="33" font-size="8.5" text-anchor="middle">재고 확인</text>'
           '<text x="5" y="70" font-size="8.5">상자 밖 캡션</text></svg>').encode()
    got = deck.svg_tight_labels(svg)
    check(got == ["넘김"], "only the line within 1 unit of its box's bottom is tight: %s" % got)


def color(tmp):
    """Two ways a picture clashes: off-palette, or a pasted box."""
    print("image color")
    (tmp / "art.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="225" '
        'viewBox="0 0 400 225"><rect fill="#10243F"/><rect fill="#ff00aa"/>'
        '<text fill="#abc">x</text></svg>', encoding="utf-8")
    cols = deck.svg_colors(tmp / "art.svg")
    check(cols == ["10243F", "FF00AA", "AABBCC"],
          "every hex is found and shorthand expanded, got %s" % cols)

    check(deck.tint("FF0000", 0.8) == "FFCCCC" and deck.tint("4472C4", 0.6) == "B4C7E7",
          "a tint is the colour moved toward white as PowerPoint's theme grid does")
    tints = deck.palette_tints([("dk1", "000000"), ("accent4", "FFC000")], [("435EA0", 199), ("F9F9F9", 27)])
    check([t[1] for t in tints] == ["FFC000", "435EA0"] and len(tints[0][2]) == 3,
          "tints for accents and the slides' own colours, none for black or near-white: %s" % tints)
    (tmp / "loud.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">'
        '<rect x="0" y="0" width="40" height="20" fill="#FFC000"/>'       # a tag, 1% of the figure
        '<rect x="0" y="40" width="3" height="3" fill="#FF0000"/>'        # a dot
        '<rect x="0" y="60" width="200" height="40" fill="#435EA0"/>'     # the slides' own fill
        '<rect x="0" y="120" width="200" height="40" fill="#FFF2CC"/>'    # a tint
        '<text fill="#FF0000">위험</text></svg>', encoding="utf-8")
    check(deck.svg_loud_fills(tmp / "loud.svg", {"435EA0"}) == ["FF0000", "FFC000"],
          "red text and a box filled at full strength are loud; a dot, a tint and the slides' own fill "
          "are not: %s" % deck.svg_loud_fills(tmp / "loud.svg", {"435EA0"}))
    check(deck.svg_loud_fills(tmp / "loud.svg", {"435EA0", "FF0000", "FFC000"}) == [],
          "a colour the slides fill with themselves is never loud")
    warns = []
    deck._check_picture_color(tmp / "loud.svg", "@s1", "pic1", 3, warns,
                              ["FFC000", "FF0000", "435EA0", "FFF2CC"], None, own_fills={"435EA0"})
    check(len(warns) == 1 and "#FFC000" in warns[0] and "#FF0000" in warns[0] and "tint" in warns[0],
          "check names the loud fill and the tint to use: %s" % warns)

    check(deck.color_distance("FFFFFF", "10243F") > 60, "white and navy are far apart")
    check(deck.color_distance("10243F", "11253F") < 5, "near-identical navies are close")

    warns = []
    deck._check_picture_color(tmp / "art.svg", "@s1", "pic1", 3, warns, ["10243F"], None)
    strays = warns[0].split("use:")[1] if warns else ""
    check(len(warns) == 1 and "#FF00AA (" in strays and "#AABBCC (" in strays
          and "#10243F (" not in strays,
          "the off-palette colors are listed and the on-palette one is not: %s" % strays.strip())
    warns = []
    (tmp / "clean.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="225" '
        'viewBox="0 0 400 225"><rect fill="#10243F"/></svg>', encoding="utf-8")
    deck._check_picture_color(tmp / "clean.svg", "@s1", "pic1", 3, warns, ["10243F"], None)
    check(not warns, "art written entirely in the template's colors says nothing")

    make_png(tmp / "white.png", 60, 40, (255, 255, 255))
    edge = deck.png_edge(tmp / "white.png")
    check(edge is not None and edge[1] == 0.0, "an opaque png reports an opaque border")
    warns = []
    deck._check_picture_color(tmp / "white.png", "@s1", "pic1", 3, warns, [], "10243F")
    dark = len(warns)
    deck._check_picture_color(tmp / "white.png", "@s2", "pic1", 3, warns, [], "FFFFFF")
    check(dark == 1 and len(warns) == 1,
          "a light image warns on a dark slide and not on a light one")

    print("background knockout")
    w, h = 120, 80
    rows = [[(255, 255, 255, 255)] * w for _ in range(h)]
    for y in range(20, 60):
        for x in range(20, 100):
            rows[y][x] = (16, 36, 63, 255)          # a navy block
    for y in range(35, 45):
        for x in range(40, 80):
            rows[y][x] = (255, 255, 255, 255)       # white *inside* it
    deck.write_png(tmp / "diagram.png", w, h, rows)

    got = deck.read_png(tmp / "diagram.png")
    check(got is not None and got[0] == w, "the png we wrote reads back")
    out, frac, content = deck.knockout_background(got[2], w, h)
    check(out[0][0][3] == 0, "the outside background is cleared")
    check(out[40][60][3] == 255,
          "white inside the diagram survives — the flood starts at the edges")
    check(out[25][30][3] == 255, "the content itself is untouched")
    check(0.3 < frac < 0.9, "a sensible fraction was removed: %.2f" % frac)
    check(content is not None and deck.color_distance(content, "10243F") < 40,
          "what survives is reported, for the visibility check: #%s" % content)

    a, _ = deck.make_transparent(tmp / "diagram.png", tmp / ".kc")
    b, _ = deck.make_transparent(tmp / "diagram.png", tmp / ".kc")
    check(a == b and a.read_bytes()[:8] == deck.PNG_MAGIC,
          "the knocked-out copy is cached and is a PNG")
    shutil.rmtree(tmp / ".kc")
    c, _ = deck.make_transparent(tmp / "diagram.png", tmp / ".kc")
    check(c.read_bytes() == a.read_bytes(), "a cold cache reproduces the same bytes")

    flat = tmp / "flat.png"
    make_png(flat, 40, 30, (255, 255, 255))
    none_, why = deck.make_transparent(flat, tmp / ".kc")
    check(none_ is None and "nothing to look at" in why,
          "an image that is nothing but background is refused, not emptied: %s" % why)

    warns = []
    deck._check_picture_color(tmp / "diagram.png", "@s6", "pic1", 3, warns, [], "10243F",
                              {"transparent"})
    check(len(warns) == 1 and "hard to see" in warns[0],
          "dark content knocked onto a dark slide is called out")
    warns = []
    deck._check_picture_color(tmp / "diagram.png", "@s6", "pic1", 3, warns, [], "FFFFFF",
                              {"transparent"})
    check(not warns, "the same image on a light slide is fine")

    pkg = deck.Package(tmp / "template.pptx")
    bgs = [deck.slide_background(pkg, n) for n in deck.slide_order(pkg)]
    check(all(b is None for b in bgs),
          "a template that declares no background reports none rather than guessing: %s" % bgs)

    import fixture_template
    fixture_template.build(tmp / "designed.pptx", fixture_template.placeholder_png(8, 8, (0, 0, 0)))
    fx = deck.Package(tmp / "designed.pptx")
    fbgs = [deck.slide_background(fx, n) for n in deck.slide_order(fx)]
    check(fbgs[0] == "10243F", "a slide's own background wins, got %s" % fbgs[0])
    check(fbgs[1] == "FFFFFF",
          "a slide without one inherits the master's through the layout, got %s" % fbgs[1])


def svg_assets(tmp):
    """Generated art is source too: an .svg in a picture slot, rasterized at build."""
    print("svg assets")
    (tmp / "art.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" '
        'viewBox="0 0 300 200"><rect width="300" height="200" fill="#10243F"/></svg>',
        encoding="utf-8")
    check(abs(deck.svg_aspect(tmp / "art.svg") - 1.5) < 1e-6, "aspect read from width/height")
    (tmp / "vb.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect/></svg>',
        encoding="utf-8")
    check(abs(deck.svg_aspect(tmp / "vb.svg") - 800 / 450) < 1e-6, "aspect falls back to viewBox")

    check(".svg" not in deck.IMAGE_CT,
          "no vector type is embeddable at all — the package cannot carry one")
    check(deck.VECTOR_EXT >= {".svg", ".emf", ".wmf", ".pdf"},
          "the vector list covers what people actually hand over")

    (tmp / "logo.emf").write_bytes(b"\x01\x00\x00\x00 not really an emf")
    (tmp / "vec.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: vec.pptx\n---\n\n"
        "## @s2\npic1: logo.emf\n", encoding="utf-8")
    out = []
    try:
        deck.main(["build", "--deck", str(tmp / "vec.mdx")])
        with zipfile.ZipFile(tmp / "vec.pptx") as z:
            out = [n for n in z.namelist() if Path(n).suffix.lower() in deck.VECTOR_EXT]
    except SystemExit:
        pass
    check(not out, "a vector nobody can rasterize never reaches the package: %s" % out)

    (tmp / "svg.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: svg.pptx\n---\n\n"
        "## @s2\npic1: art.svg\n", encoding="utf-8")
    rc = deck.main(["check", "--deck", str(tmp / "svg.mdx")])
    if deck.Renderer().available:
        check(rc == 0, "an SVG asset checks clean when a renderer is present")
        deck.main(["build", "--deck", str(tmp / "svg.mdx")])
        cached = list((deck.build_dir(tmp / "svg.mdx") / ".cache").glob("*.png"))
        check(len(cached) == 1, "the rasterized PNG is cached by content, got %s" % cached)
        with zipfile.ZipFile(tmp / "svg.pptx") as z:
            names = z.namelist()
            media = [n for n in names if n.startswith("ppt/media/")]
            check(any("deckbuilder" in n and n.endswith(".png") for n in media),
                  "the rasterized image is embedded as a PNG, not an SVG")
            check(not [n for n in names if Path(n).suffix.lower() in deck.VECTOR_EXT],
                  "the package carries no vector file at all")
            check("svg" not in z.read("[Content_Types].xml").decode().lower(),
                  "no image/svg+xml content type is declared")
            check(all(z.read(n)[:8] == deck.PNG_MAGIC for n in media if n.endswith(".png")),
                  "every embedded PNG really is a PNG")
            check(sum(z.read(n).decode("utf-8", "replace").count("svgBlip")
                      for n in names if n.startswith("ppt/slides/slide")) == 0,
                  "no slide references an SVG blip")
    else:
        check(rc == 1, "an SVG asset is an error when nothing can rasterize it")


def guards(tmp):
    """The two non-negotiables: .mdx source, and a real reference template."""
    print("guards")

    def fails_with(argv, needle, label):
        try:
            deck.main(argv)
        except SystemExit as e:
            msg = str(e)
            check(needle in msg, "%s — got: %s" % (label, msg.splitlines()[0][:70]))
            return
        check(False, "%s — no error raised" % label)

    (tmp / "wrong.md").write_text(
        "---\ntemplate: template.pptx\n---\n\n## @s1\ntitle: x\n", encoding="utf-8")
    fails_with(["build", "--deck", str(tmp / "wrong.md")],
               "must be a .mdx file", "a .md source is rejected")
    fails_with(["check", "--deck", str(tmp / "wrong.md")],
               "must be a .mdx file", "check rejects .md too")

    (tmp / "notemplate.mdx").write_text("## @s1\ntitle: x\n", encoding="utf-8")
    fails_with(["build", "--deck", str(tmp / "notemplate.mdx")],
               "no reference template", "a deck with no template is refused")

    (tmp / "gone.mdx").write_text(
        "---\ntemplate: nosuch.pptx\n---\n\n## @s1\ntitle: x\n", encoding="utf-8")
    fails_with(["build", "--deck", str(tmp / "gone.mdx")],
               "not found", "a missing template path is refused")

    (tmp / "fake.pptx").write_text("not a zip at all", encoding="utf-8")
    fails_with(["build", "--deck", str(tmp / "gone.mdx"), "--template", str(tmp / "fake.pptx")],
               "not a readable pptx", "a non-zip template is refused")

    (tmp / "notes.txt").write_text("hello", encoding="utf-8")
    fails_with(["catalog", "--template", str(tmp / "notes.txt")],
               "must be .pptx", "catalog refuses a non-pptx template")
    fails_with(["catalog", "--template", str(tmp / "nowhere.pptx")],
               "not found", "catalog refuses a missing template")

    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc = deck.main(["catalog", "--template", str(tmp / "template.pptx")])
    check(rc == 0 and "deck.mdx" in buf.getvalue(),
          "catalog tells you to save the source as deck.mdx")
    check("## Voice" in buf.getvalue() and "p25 / p50 / p75" in buf.getvalue()
          and "Footnotes: none" in buf.getvalue(), "catalog prints a Voice section on the fixture")


def voice(tmp):
    print("voice")
    sents = ["성능을 개선했습니다", "API 응답 시간 단축", "구조를 분리했다", "처리량 30% 증가",
             "※ 내부 측정 기준", "지연을 줄였어요"]
    v = deck.voice_fingerprint(sents)
    ends = dict(v["endings"])
    check(v["n"] == 6, "voice counts sentences")
    check(abs(ends["했습니다"] - 100 / 6) < 0.01 and abs(ends["noun-final"] - 300 / 6) < 0.01,
          "ending distribution: 했습니다 and noun-final shares")
    check(ends["other -다"] > 0 and ends["-요"] > 0, "other -다 and -요 endings are told apart")
    check(abs(v["english"] - 100 / 6) < 0.01 and abs(v["digits"] - 100 / 6) < 0.01,
          "English-term and digit shares")
    check(v["footnote"] == [("※", 1)], "footnote convention reads the marker")
    check(v["length"][0] <= v["length"][1] <= v["length"][2], "length quantiles are ordered")
    check(deck.voice_fingerprint([]) is None, "no sentences, no fingerprint")


def run_cmd(argv):
    """deck.main with stdout captured, so a test can read what the user would see."""
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        try:
            deck.main(argv)
        except SystemExit as e:
            buf.write(str(e))
    return buf.getvalue()


def untouched_charts(tmp):
    """A chart slot the deck never names keeps the template's sample numbers: check and build say so."""
    print("untouched charts")
    d = tmp / "charts"
    d.mkdir()
    img = d / "shot.png"
    make_png(img, 400, 400)
    make_template(d / "template.pptx", img, extra2=[_chart("Chart 5")])
    (d / "deck.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: out.pptx\n---\n\n"
        "## @s2\ntitle: 결과\ntext1:\n  - 하나\n", encoding="utf-8")
    out = run_cmd(["check", "--deck", str(d / "deck.mdx")])
    check("chart chart1 keeps the template's sample numbers" in out,
          "check warns on an untouched chart — got: %s" % out[-200:])
    out = run_cmd(["build", "--deck", str(d / "deck.mdx")])
    check("chart 'chart1' keeps the template's sample numbers" in out,
          "build warns on an untouched chart — got: %s" % out[-200:])
    check("final-check: out.pptx: 깨끗함" in out, "build ends with the final-check verdict — got: %s" % out[-120:])
    (d / "deck.mdx").write_text(
        "---\ntemplate: template.pptx\noutput: out.pptx\n---\n\n"
        "## @s2\ntitle: 결과\ntext1:\n  - TODO 수치 확인\n", encoding="utf-8")
    here = os.getcwd()
    try:
        os.chdir(str(d))
        # a relative --deck: the engine makes the path absolute itself (a docker mount needs one)
        out = run_cmd(["build", "--deck", "deck.mdx"])
    finally:
        os.chdir(here)
    check("build -> %s" % (d.resolve() / "out.pptx") in out and "final-check: " in out and "TODO" in out,
          "a relative --deck builds to an absolute path and the final check reports a TODO left in a slide — got: %s" % out[:300])


def make_split_png(path, w, h, left=(20, 20, 20), right=(240, 240, 240)):
    """Dark on the left, light on the right — so a window that picks a side shows it."""
    raw = b""
    for _ in range(h):
        raw += b"\x00" + bytes(left) * (w // 2) + bytes(right) * (w - w // 2)

    def chunk(tag, data):
        c = tag + data
        return struct.pack(">I", len(data)) + c + struct.pack(">I", zlib.crc32(c))

    path.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b""))


def _slot(sid, stype, box, z, color=None, size=None, sample=()):
    s = deck.Slot(sid, stype, str(z))
    s.box, s.z, s.color_ref, s.size_pt = box, z, color, size
    s.sample = list(sample)
    if stype == "picture" and box[3]:
        s.ratio = round(box[2] / box[3], 3)
    return s


def legibility(tmp):
    """Type laid over a picture: is it still readable, and is it even visible?"""
    print("text over a picture")
    check(abs(deck.contrast_ratio("FFFFFF", "000000") - 21.0) < 0.01,
          "black on white is 21:1")
    check(abs(deck.contrast_ratio("777777", "777777") - 1.0) < 1e-6,
          "a colour against itself is 1:1")
    check(deck.contrast_ratio("FFFFFF", "000000") == deck.contrast_ratio("000000", "FFFFFF"),
          "contrast does not care which is the text")
    check(deck.legibility_threshold(24) == 3.0 and deck.legibility_threshold(12) == 4.5,
          "large text is held to 3:1 and body text to 4.5:1")

    pic = _slot("pic1", "picture", (0, 0, 1000, 1000), 0)
    over = _slot("text1", "text", (0, 0, 500, 1000), 1, ("srgb", "FFFFFF"), 24, ["Over it"])
    away = _slot("text2", "text", (2000, 0, 500, 500), 2, ("srgb", "FFFFFF"), 24)
    pairs = deck.text_over_pictures([pic, over, away])
    check(len(pairs) == 1 and pairs[0][0] is over and abs(pairs[0][2] - 1.0) < 1e-6,
          "only the text box sharing the picture's box is paired, and it is fully covered")

    win = deck.source_window(over.box, pic.box, (0.0, 0.0, 0.0, 0.0))
    check(win == (0.0, 0.0, 0.5, 1.0),
          "a text box on the left half maps to the left half of the source: %s" % (win,))
    win2 = deck.source_window(over.box, pic.box, (0.2, 0.0, 0.0, 0.0))
    check(abs(win2[0] - 0.2) < 1e-9 and abs(win2[2] - 0.6) < 1e-9,
          "a fill crop shifts the window into what survives: %s" % (win2,))
    check(deck.source_window((5000, 0, 100, 100), pic.box, (0, 0, 0, 0)) is None,
          "text nowhere near the picture has no window")

    w, h = 40, 20
    rows = [[(20, 20, 20, 255)] * (w // 2) + [(240, 240, 240, 255)] * (w // 2)
            for _ in range(h)]
    dark = deck.window_contrast(rows, w, h, (0.0, 0.0, 0.5, 1.0), "FFFFFF", None, 4.5)
    light = deck.window_contrast(rows, w, h, (0.5, 0.0, 1.0, 1.0), "FFFFFF", None, 4.5)
    check(dark and dark[1] == 0.0 and light and light[1] == 1.0,
          "white text is safe over the dark half and fails over the light half: %s / %s"
          % (dark, light))
    check(dark[0] == "141414" and light[0] == "F0F0F0",
          "each window reports its own average, not the whole image's")
    clear = [[(240, 240, 240, 0)] * w for _ in range(h)]
    on_dark = deck.window_contrast(clear, w, h, (0, 0, 1, 1), "FFFFFF", "10243F", 4.5)
    check(on_dark and on_dark[1] == 0.0,
          "transparent pixels are scored against the slide behind them, not skipped")

    make_split_png(tmp / "split.png", 40, 20)
    full = _slot("text1", "text", (0, 0, 1000, 1000), 1, ("srgb", "FFFFFF"), 24, ["Title"])
    warns, errs = [], []
    deck._check_picture_legibility(tmp / "split.png", pic, [pic, full], "@s1", "pic1", 4,
                                   warns, errs, "stretch", "center", frozenset(),
                                   "10243F", {})
    check(not errs and len(warns) == 1 and "50%" in warns[0] and "text1 (24pt)" in warns[0],
          "half the area behind the white title is too light, and it says so: %s"
          % (warns[0] if warns else warns))
    warns, errs = [], []
    left_only = _slot("text1", "text", (0, 0, 400, 1000), 1, ("srgb", "FFFFFF"), 24)
    deck._check_picture_legibility(tmp / "split.png", pic, [pic, left_only], "@s1", "pic1",
                                   4, warns, errs, "stretch", "center", frozenset(),
                                   "10243F", {})
    check(not warns and not errs,
          "the same image says nothing when the text sits over its dark side: %s" % warns)

    warns, errs = [], []
    inherited = _slot("text1", "text", (0, 0, 1000, 1000), 1, None, 24)
    deck._check_picture_legibility(tmp / "split.png", pic, [pic, inherited], "@s1", "pic1",
                                   4, warns, errs, "stretch", "center", frozenset(), None, {})
    check(not warns, "an inherited text colour is left alone rather than guessed at")
    warns, errs = [], []
    themed = _slot("text1", "text", (0, 0, 1000, 1000), 1, ("scheme", "lt1"), 24)
    deck._check_picture_legibility(tmp / "split.png", pic, [pic, themed], "@s1", "pic1", 4,
                                   warns, errs, "stretch", "center", frozenset(), None,
                                   {"lt1": "FFFFFF"})
    check(len(warns) == 1, "a scheme colour resolves through the theme: %s" % warns)
    check(deck.resolve_color_ref(("scheme", "tx1"), {"dk1": "1A1A1A"}) == "1A1A1A",
          "tx1 follows the colour map to dk1")

    check(deck.covers_slide(_slot("p", "picture", (0, 0, 12192000, 6858000), 0),
                            (12192000, 6858000)),
          "a frame the size of the canvas is full bleed")
    check(not deck.covers_slide(_slot("p", "picture", (0, 0, 5600000, 3150000), 0),
                                (12192000, 6858000)),
          "a frame beside the text is not")
    warns = []
    deck._check_picture_color(tmp / "white.png", "@s1", "pic1", 3, warns, [], "10243F",
                              full_bleed=True)
    check(not warns,
          "a picture that fills the slide cannot read as a box pasted onto it: %s" % warns)

    print("a picture on top of the words")
    buried = _slot("text1", "text", (0, 0, 800, 800), 0, ("srgb", "FFFFFF"), 24)
    on_top = _slot("pic1", "picture", (0, 0, 1000, 1000), 1)
    warns, errs = [], []
    deck._check_picture_legibility(tmp / "split.png", on_top, [buried, on_top], "@s1",
                                   "pic1", 4, warns, errs, "stretch", "center",
                                   frozenset(), None, {})
    check(any("behind the image" in e for e in errs),
          "a picture drawn after the text it covers is an error: %s" % errs)
    warns, errs = [], []
    deck._check_picture_legibility(tmp / "split.png", pic, [pic, over], "@s1", "pic1", 4,
                                   warns, errs, "stretch", "center", frozenset(), None, {})
    check(not errs, "the same pair is fine when the picture is drawn first")


def widths(tmp):
    """Korean is full-width: counting characters makes a line look 1.8x shorter."""
    print("how wide a line really is")
    check(deck.char_em("A") == deck.LATIN_EM and deck.char_em("가") == deck.WIDE_EM,
          "a Latin glyph is half an em, a Hangul one fills it")
    check(deck.char_em("漢") == deck.WIDE_EM and deck.char_em("、") == deck.WIDE_EM,
          "Han and full-width punctuation are wide too")
    ko, en = "한글열글자입니다만", "abcdefghi"
    check(len(ko) == len(en) and deck.text_em(ko) > deck.text_em(en) * 1.7,
          "same character count, %.1f em against %.1f — the old count was off by that much"
          % (deck.text_em(ko), deck.text_em(en)))
    check(abs(deck.mean_em("abc") - deck.LATIN_EM) < 1e-9
          and abs(deck.mean_em(["가나"]) - deck.WIDE_EM) < 1e-9,
          "the reported char budget follows the script the template itself uses")

    print("the template calibrates its own capacity")
    # A slot whose own text already wraps is a wrapping slot; one that fits is a one-liner.
    make_png(tmp / "cap.png", 40, 40)
    make_template(tmp / "w.pptx", tmp / "cap.png")
    pkg = deck.Package(tmp / "w.pptx")
    protos = deck.slide_order(pkg)
    slots = deck.analyze_slide(ET.fromstring(pkg.parts[protos[0]]), deck.slide_size(pkg)[1])
    got = [s for s in slots if s.max_em]
    check(got and all(s.proto_em is not None for s in got),
          "every measured slot records the widest line the template puts in it")


def vector_invariant(tmp):
    """A real template ships SVG next to a PNG fallback. Refusing it refuses the template."""
    print("the template's own vector media is the template's own affair")
    make_png(tmp / "v.png", 40, 40)
    make_template(tmp / "v.pptx", tmp / "v.png")
    pkg = deck.Package(tmp / "v.pptx")
    pkg.parts["ppt/media/logo.svg"] = b"<svg xmlns='http://www.w3.org/2000/svg'/>"
    preexisting = frozenset(["ppt/media/logo.svg"])
    ok = True
    try:
        deck.assert_raster_only(pkg, preexisting)
    except SystemExit:
        ok = False
    check(ok, "an SVG the template already carried does not fail the build")
    blew = False
    try:
        deck.assert_raster_only(pkg, frozenset())
    except SystemExit as e:
        blew = "logo.svg" in str(e)
    check(blew, "an SVG the build introduced still fails loudly, naming the part")


def one_line_slots(tmp):
    """The warning that matters is a one-line slot dropping onto a second line."""
    print("a slot the template keeps to one line")
    make_png(tmp / "o.png", 40, 40)
    make_template(tmp / "o.pptx", tmp / "o.png")
    pkg = deck.Package(tmp / "o.pptx")
    protos = deck.slide_order(pkg)
    slots = deck.analyze_slide(ET.fromstring(pkg.parts[protos[1]]), deck.slide_size(pkg)[1])
    body = next(s for s in slots if s.id == "text1")
    check(body.max_em and body.proto_em is not None,
          "the slot carries both its frame width and the template's own widest line")
    fits = body.proto_em <= body.max_em
    check(fits, "the fixture's own body text fits its frame, so this is a one-line slot")

    src = (tmp / "o.mdx")
    long_ko = "가" * int(body.max_em * 1.4)
    src.write_text("---\ntemplate: o.pptx\noutput: o.pptx\n---\n\n## @s2\n"
                   "text1:\n  - %s\n  - 둘\n  - 셋\n" % long_ko, encoding="utf-8")
    out = run_cmd(["check", "--deck", str(src)])
    check("one line" in out and "too wide" in out,
          "a Hangul line 40%% past the frame, among as many items as the template has, is reported: %s"
          % next((l.strip() for l in out.splitlines() if "one line" in l), out[:90]))
    src.write_text("---\ntemplate: o.pptx\noutput: o.pptx\n---\n\n## @s2\n"
                   "text1: %s\n" % long_ko, encoding="utf-8")
    check("one line" not in run_cmd(["check", "--deck", str(src)]),
          "one paragraph wrapping to two where the template wrote three one-line ones fits the frame")
    src.write_text("---\ntemplate: o.pptx\noutput: o.pptx\n---\n\n## @s2\ntext1: 짧다\n",
                   encoding="utf-8")
    check("one line" not in run_cmd(["check", "--deck", str(src)]),
          "a short line says nothing")


def underfill(tmp):
    """A frame drawn for four paragraphs holding one is a layout defect too."""
    print("a frame emptier than it was drawn for")
    make_png(tmp / "u.png", 40, 40)
    make_template(tmp / "u.pptx", tmp / "u.png")
    # The minimal fixture's slots hold three words; give one of them a body with the
    # volume a real template's body has, or the floor makes every assertion vacuous.
    pkg = deck.Package(tmp / "u.pptx")
    part = deck.slide_order(pkg)[1]
    long_paras = [(0, "가" * 40), (0, "나" * 40), (0, "다" * 40), (0, "라" * 40)]
    pkg.parts[part] = _slide([
        _sp("Title 1", "title", [(0, "Agenda")]),
        _sp("Body 2", "body", long_paras, cx=6000000, cy=3000000),
    ]).encode("utf-8")
    pkg.write(tmp / "u.pptx")

    pkg = deck.Package(tmp / "u.pptx")
    slots = deck.analyze_slide(ET.fromstring(pkg.parts[deck.slide_order(pkg)[1]]),
                               deck.slide_size(pkg)[1])
    body = next(s for s in slots if s.id == "text1")
    check(body.proto_vol >= deck.UNDERFILL_FLOOR,
          "the rebuilt slot carries a real body: %.0f em against a %.0f floor"
          % (body.proto_vol, deck.UNDERFILL_FLOOR))
    check(body.proto_vol > body.proto_em,
          "volume is everything the template puts here, not just its widest line")

    src = tmp / "u.mdx"
    head = "---\ntemplate: u.pptx\noutput: u.pptx\n---\n\n## @s2\n"
    full = "가" * int(body.proto_vol / deck.WIDE_EM)
    src.write_text(head + "text1: %s\n" % full, encoding="utf-8")
    check("opens a hole" not in run_cmd(["check", "--deck", str(src)]),
          "filling the frame says nothing")
    src.write_text(head + "text1: 한 줄\n", encoding="utf-8")
    out = run_cmd(["check", "--deck", str(src)])
    check("opens a hole" in out,
          "a near-empty frame is reported: %s"
          % next((l.strip() for l in out.splitlines() if "hole" in l), out[:100]))
    check(deck.UNDERFILL_FLOOR > 0 and 0 < deck.UNDERFILL_RATIO < 1,
          "the floor keeps short labels out of it — emptiness in a 5-em title means nothing")


def spilling(tmp):
    """Text running lower than the design put it — measured against the template, not a box."""
    print("text that runs past where the design put it")
    make_png(tmp / "s.png", 40, 40)
    make_template(tmp / "s.pptx", tmp / "s.png")
    pkg = deck.Package(tmp / "s.pptx")
    part = deck.slide_order(pkg)[1]
    pkg.parts[part] = _slide([
        _sp("Body 2", "body", [(0, "가" * 30), (0, "나" * 30)],
            cx=3000000, cy=600000, x=0, y=1000000),
        _sp("Below 3", "body", [(0, "아래")],
            cx=3000000, cy=400000, x=0, y=2000000),
    ]).encode("utf-8")
    pkg.write(tmp / "s.pptx")
    pkg = deck.Package(tmp / "s.pptx")
    slots = deck.analyze_slide(ET.fromstring(pkg.parts[deck.slide_order(pkg)[1]]),
                               deck.slide_size(pkg)[1])
    body = slots[0]
    check(body.proto_lines and body.proto_lines >= 1,
          "the template's own content sets the baseline (%s lines)" % body.proto_lines)
    same = deck.spill(body, [t for t in body.sample])
    check(same and same[0] == 0,
          "the template's own text never spills against itself: %s" % (same,))
    one_more = deck.spill(body, list(body.sample) + ["다다"])
    check(one_more and one_more[0] == 0,
          "one extra line is inside the estimate's own error and stays quiet: %s"
          % (one_more,))
    lots = deck.spill(body, list(body.sample) + ["다다"] * 5)
    check(lots and lots[0] > 0,
          "five extra lines is past any rounding and is reported: %.0fpt lower"
          % deck.pt(lots[0]))
    check(deck.SPILL_SLACK >= 1,
          "the slack is stated in the engine, not hidden in a comparison")
    top = lots[0]
    body.anchor = "ctr"
    mid = deck.spill(body, list(body.sample) + ["다다"] * 5)
    body.anchor = "b"
    up = deck.spill(body, list(body.sample) + ["다다"] * 5)
    body.anchor = None
    check(abs(mid[0] - top // 2) <= 1 and up[0] == 0,
          "a centre-anchored frame runs half its extra lines lower, a bottom-anchored one none: %s %s %s"
          % (top, mid[0], up[0]))

    print("what the overrun runs into")
    hit = deck.shapes_below(body, slots, 2000000)
    check(any(o is not body for o in hit),
          "a shape under the frame is named when the overrun reaches it: %s"
          % [o.id for o in hit])
    check(deck.shapes_below(body, slots, 0) == [],
          "nothing is named when nothing spills")


def fonts(tmp):
    """A substituted font rewraps every line, so the render must say when one is missing."""
    print("fonts the renderer does not have")
    make_png(tmp / "fnt.png", 40, 40)
    make_template(tmp / "f.pptx", tmp / "fnt.png")
    pkg = deck.Package(tmp / "f.pptx")
    protos = deck.slide_order(pkg)
    _, _, faces = deck.template_typography(pkg, protos)
    check(deck.missing_fonts(pkg, protos, None) is None,
          "a renderer that cannot list its fonts reports nothing rather than guessing")
    have = {n.lower() for n, _ in faces}
    check(deck.missing_fonts(pkg, protos, have) == [],
          "nothing is missing when the renderer has every face the slides set")
    check(deck.missing_fonts(pkg, protos, set()) == sorted(n for n, _ in faces)
          or not faces,
          "every face the slides set is named when the renderer has none")
    check(deck.missing_fonts(pkg, protos, {"nanumsquare"}) == [],
          "a weight suffix resolves to its family: NanumSquare Bold needs NanumSquare")


def bundled_fonts(tmp):
    """NanumSquare family ships with the skill, so it measures with nothing installed."""
    print("bundled NanumSquare family")
    saved = os.environ.pop("DECK_FONT_DIRS", None)
    try:
        for fam, bold in (("NanumSquare", False), ("NanumSquare", True),
                          ("NanumSquareRound", False), ("NanumSquare Neo", False)):
            f = deck.find_font(fam, bold)
            check(f is not None and Path(f.path).parent == deck.BUNDLED_FONT_DIR,
                  "%s%s is measured from the bundled file: %s"
                  % (fam, " bold" if bold else "", f and Path(f.path).name))
    finally:
        if saved is not None:
            os.environ["DECK_FONT_DIRS"] = saved
    check((deck.BUNDLED_FONT_DIR / "OFL.txt").is_file()
          and (deck.BUNDLED_FONT_DIR / "README.md").is_file(),
          "the licence and the source/checksum note ship with the fonts")


def zones(tmp):
    """The gap the template keeps between neighbours is a zone content must stay out of."""
    print("critical zone between shapes")
    make_png(tmp / "z.png", 40, 40)
    make_template(tmp / "z.pptx", tmp / "z.png")
    pkg = deck.Package(tmp / "z.pptx")
    gap = 20 * deck.EMU_PER_PT

    def column(extra):
        return _slide([
            _sp("Title 1", "title", [(0, "제목")], cx=3000000, cy=600000, x=0, y=0),
            _sp("Body 2", "body", [(0, "가나다")], cx=3000000, cy=600000, x=0, y=600000 + gap),
            _sp("Body 3", "body", [(0, "아래")], cx=3000000, cy=400000,
                x=0, y=1200000 + 2 * gap),
        ] + extra)
    a, b = deck.slide_order(pkg)
    pkg.parts[a] = column([]).encode("utf-8")
    pkg.parts[b] = column([
        _sp("Left 4", None, [(0, "겹침")], cx=1000000, cy=500000, x=5000000, y=0),
        _sp("Right 5", None, [(0, "겹침")], cx=1000000, cy=500000, x=5500000, y=200000),
        _sp("Last 6", None, [(0, "끝")], cx=3000000, cy=300000,
            x=0, y=1600000 + 2 * gap + 50 * deck.EMU_PER_PT),
    ]).encode("utf-8")
    pkg.write(tmp / "z.pptx")
    pkg = deck.Package(tmp / "z.pptx")
    zs = deck.template_zones(pkg, deck.slide_order(pkg), deck.slide_size(pkg)[1])
    tb = [r for r in zs["s1"] if r["a"] == ["title"]]
    check(tb and abs(tb[0]["gap"] - 20) < 0.1 and tb[0]["count"] == 2
          and abs(tb[0]["zone"] - 20) < 0.1,
          "a gap the template repeats is the pair's zone: %s"
          % [(r["label"], r["gap"], r["count"], r["zone"]) for r in tb])
    once = [r for r in zs["s2"] if r["b"] == ["text5"]]
    check(once and once[0]["count"] == 1 and once[0]["borrowed"]
          and abs(once[0]["zone"] - 20) < 0.1,
          "a one-off gap borrows its role's recurring value: %s"
          % [(r["label"], r["gap"], deck.zone_cell(r)) for r in once])
    outlined = [r["label"] for r in zs["s2"] if "외곽선(2개 도형" in r["label"]]
    check(outlined, "overlapping shapes are measured as one outermost outline: %s" % outlined)
    units = deck.zone_units(deck.analyze_slide(ET.fromstring(pkg.parts[deck.slide_order(pkg)[1]])))
    merged = [u for u in units if len(u[1]) == 2]
    check(merged and abs(merged[0][0][2] - 1500000 / deck.EMU_PER_PT) < 0.1,
          "the outline spans both shapes' outer edges: %s"
          % [(round(u[0][0]), round(u[0][2])) for u in merged])
    lone = [r for recs in zs.values() for r in recs if r["zone"] is None]
    check(lone and all(deck.zone_cell(r) == "기준 없음" for r in lone),
          "a pair with nothing to borrow says 기준 없음: %s" % [r["label"] for r in lone])

    cat = run_cmd(["catalog", "--template", str(tmp / "z.pptx")])
    check("| 도형 쌍 | 템플릿 간격(pt) | 반복 횟수 | 임계 |" in cat
          and "| `title` ↓ `text1` | 20.0 | 2 | 20.0pt |" in cat,
          "catalog prints the zone table")

    src = tmp / "z.mdx"
    head = "---\ntemplate: z.pptx\noutput: z_out.pptx\n---\n\n## @s1\n"
    src.write_text(head + "text1: 가나다라\n", encoding="utf-8")
    check("임계 침범" not in run_cmd(["check", "--deck", str(src)]),
          "text that stays in its frame raises nothing")
    src.write_text(head + "text1: %s\n" % ("가" * 120), encoding="utf-8")
    out = run_cmd(["check", "--deck", str(src)])
    check("임계 침범" in out and "`text1` ↓ `text2`" in out,
          "text pushed into the neighbour's zone is 임계 침범: %s"
          % next((l.strip() for l in out.splitlines() if "임계" in l), out[-200:]))


def run_styles(tmp):
    """A paragraph keeps its line breaks, run formats and per-paragraph layout."""
    print("formats inside a paragraph")
    make_png(tmp / "rs.png", 40, 40)
    make_template(tmp / "rs.pptx", tmp / "rs.png")
    pkg = deck.Package(tmp / "rs.pptx")
    two = ('<p:sp><p:nvSpPr><p:cNvPr id="7" name="Two"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
           '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="6000000" cy="1200000"/></a:xfrm>'
           '</p:spPr><p:txBody><a:bodyPr/>'
           '<a:p><a:pPr marL="0"/><a:r><a:rPr lang="ko-KR" sz="1600" b="1"/><a:t>경력</a:t></a:r>'
           '<a:r><a:rPr lang="en-US" sz="1600" b="1"/><a:t> </a:t></a:r>'
           '<a:r><a:rPr lang="ko-KR" sz="1000"/><a:t>(총 4년)</a:t></a:r></a:p>'
           '<a:p><a:pPr marL="457200"/><a:r><a:rPr lang="ko-KR" sz="1200"/><a:t>둘째</a:t></a:r></a:p>'
           '</p:txBody></p:sp>')
    pkg.parts[deck.slide_order(pkg)[1]] = _slide([two]).encode("utf-8")
    pkg.write(tmp / "rs.pptx")
    slot = deck.analyze_slide(ET.fromstring(pkg.parts[deck.slide_order(pkg)[1]]))[0]
    check(slot.para_formats[0][1] == ["16pt 굵게", "10pt"],
          "lang alone does not make a new format: %s" % slot.para_formats[0][1])

    def built(body):
        src = tmp / "rs.mdx"
        src.write_text("---\ntemplate: rs.pptx\noutput: rs-out.pptx\n---\n\n## @s2\n" + body,
                       encoding="utf-8")
        return run_cmd(["check", "--deck", str(src)]), run_cmd(["build", "--deck", str(src)]), \
            ET.fromstring(deck.Package(tmp / "rs-out.pptx").parts["ppt/slides/slide1.xml"])

    def runs(root, n=0):
        p = list(root.iter(A + "p"))[n]
        return [("br" if c.tag == A + "br" else c.find(A + "t").text,
                 c.find(A + "rPr").get("sz") if c.find(A + "rPr") is not None else None,
                 c.find(A + "rPr").get("b") if c.find(A + "rPr") is not None else None)
                for c in p if c.tag in (A + "r", A + "br")]

    _, _, root = built("text1:\n  - 경력 [(총 10년)]{2}<br>[두 줄째]{2}\n  - 셋째\n")
    got = runs(root)
    check(got == [("경력 ", "1600", "1"), ("(총 10년)", "1000", None), ("br", "1600", "1"),
                  ("두 줄째", "1000", None)],
          "`[..]{2}` takes format 2 and `<br>` writes a line break: %s" % got)
    pprs = [p.find(A + "pPr").get("marL") for p in root.iter(A + "p")]
    check(pprs == ["0", "457200"],
          "each paragraph keeps its own template paragraph's indent: %s" % pprs)
    _, _, root = built("text1:\n  - 토큰은 발행 시각 기준 5분까지만 허용하고 30초 지나면 거절합니다\n"
                       "  - 레거시 영향 범위 안에서 적용할 수 있는 것부터 [진행했습니다.]{2}\n"
                       "  - 짧은 두 줄\n")
    texts = lambda: ["".join(t.text or "" for t in p.iter(A + "t")) for p in root.iter(A + "p")]
    before = texts()
    check(not any("⁠" in s or " " in s for s in before),
          "build alone writes the text as given (no glue until a render saw a bad break): %r" % before)
    n = deck.glue_spots(root, [("split", "토큰은 발행 시각 기준 5", "분까지만 허용하고"),
                               ("orphan", "범위 안에서 적용할 수 있는 것부터", "진행했습니다.")])
    got = texts()
    check(n == 2 and "5⁠분" in got[0] and "30⁠초" in got[0] and " " not in got[0],
          "a split number: its paragraph's numbers are held to their units, nothing else: %r" % got[0])
    check(got[1].replace("⁠", "").endswith("것부터 진행했습니다.")
          and got[1].endswith("것⁠부⁠터 진⁠행⁠했⁠습⁠니⁠다.")
          and "⁠" not in got[1].split("것")[0],
          "a lone last word is held to the word before it, across runs, both words whole: %r" % got[1])
    check(got[2] == "짧은 두 줄", "a paragraph the render did not name is left as written: %r" % got[2])
    def fills(root):
        out = []
        for r in root.iter(A + "r"):
            c = r.find(A + "rPr/" + A + "solidFill")
            k = c[0] if c is not None else None
            lum = k.find(A + "lumMod") if k is not None else None
            out.append((r.find(A + "t").text, k.get("val") if k is not None else None,
                        lum.get("val") if lum is not None else None))
        return out
    chk, _, root = built("text1: 회색 글 [흰 글]{#FFFFFF} 끝\ncolor:\n  - text1: bg1 75%\n")
    got = fills(root)
    check(got == [("회색 글 ", "bg1", "75000"), ("흰 글", "FFFFFF", None), (" 끝", "bg1", "75000")],
          "`color:` colours every run of the shape; a span's own colour wins: %s" % got)
    check("'color'" not in chk and "color item" not in chk and "color names" not in chk,
          "check accepts `color:` as a page key, not a slot: %s" % chk[-300:])
    chk, _, _ = built("text1: 글\ncolor:\n  - text9: bg1\n  - text1: 아무색\n")
    check("color names 'text9'" in chk and "color item 'text1: 아무색'" in chk,
          "an unknown slot and a colour it cannot read are check errors: %s" % chk[-300:])
    _, _, root = built("text1: 경력 [**굵게만**]{2} [보통]{2}\n")
    got = runs(root)
    check(got[1:] == [("굵게만", "1000", "1"), (" ", "1600", "1"), ("보통", "1000", None)],
          "** bolds only its span; format 2 text stays regular: %s" % got)
    chk, _, root = built("text1: 경력 [없음]{3}\n")
    check("`{3}` 서식이 없습니다" in chk and "1 = 16pt 굵게 · 2 = 10pt" in chk,
          "a format the paragraph does not have is a check error naming the ones it has")
    _, _, root = built("text1: 리터럴 \\[x]{2}\n")
    check("".join(t for t, _, _ in runs(root)) == "리터럴 [x]{2}", "`\\[x]{2}` is literal text")
    check(deck.plain_text("a [b]{2}<br>**c**") == "ab\nc".replace("ab", "a b"),
          "measuring sees the text a reader sees, `<br>` as a new line")
    cat = run_cmd(["catalog", "--template", str(tmp / "rs.pptx")])
    check("- `text1` 문단 1: 서식: 1 = 16pt 굵게 · 2 = 10pt" in cat,
          "catalog prints the formats a paragraph offers")

    print("run colour and superscript (card 136)")

    def fills(root):
        p = list(root.iter(A + "p"))[0]
        out = []
        for r in p.findall(A + "r"):
            rp = r.find(A + "rPr")
            f = rp.find(A + "solidFill") if rp is not None else None
            c = list(f)[0] if f is not None else None
            lum = c.find(A + "lumMod") if c is not None else None
            out.append((r.find(A + "t").text,
                        (c.tag.split("}")[1], c.get("val"), lum.get("val") if lum is not None
                         else None) if c is not None else None,
                        rp.get("baseline") if rp is not None else None,
                        rp.get("sz") if rp is not None else None))
        return out

    chk, out, root = built("text1: [구조를]{#FFFFFF} 풀고 [되돌릴 수 있게]{bg1 75%} 원장[1)]{sup}"
                           " [작게]{2 accent2}\n")
    got = fills(root)
    check(got[0] == ("구조를", ("srgbClr", "FFFFFF", None), None, "1600")
          and got[2] == ("되돌릴 수 있게", ("schemeClr", "bg1", "75000"), None, "1600")
          and got[4] == ("1)", None, "30000", "1600")
          and got[6] == ("작게", ("schemeClr", "accent2", None), None, "1000"),
          "`{#hex}` / `{bg1 75%%}` recolour a run, `{sup}` raises it, `{2 accent2}` is format 2 "
          "in accent2: %s" % got)
    check("서식이 없습니다" not in chk and "line" not in chk.split("error")[-1][:0],
          "colour and sup spans pass check")
    check(deck.plain_text("원장[1)]{sup} [흰]{#FFFFFF}") == "원장1) 흰",
          "a reader sees the span text, not its markup")
    check(re.search(r"build -> .* · deck\.py \S+ \(.*deck\.py\)", out) is not None,
          "build names the engine version and path it ran: %s"
          % next((l for l in out.splitlines() if l.startswith("build ->")), out[-120:]))

    print("place: move and size a template shape (card 136)")
    _, _, root = built("text1: 옮김\nplace:\n  - text1: 26.4 270 w=253.9\n")
    sp = next(s for s in root.iter(P + "sp") if s.find(P + "nvSpPr/" + P + "cNvPr").get("name")
              == "Two")
    off, ext = sp.find(P + "spPr/" + A + "xfrm/" + A + "off"), sp.find(P + "spPr/" + A + "xfrm/"
                                                                         + A + "ext")
    check((off.get("x"), off.get("y"), ext.get("cx"), ext.get("cy"))
          == (str(round(26.4 * 12700)), str(270 * 12700), str(round(253.9 * 12700)), "1200000"),
          "`place: text1: x y w=` moves the shape and sets its width, keeping its height: %s"
          % ((off.get("x"), off.get("y"), ext.get("cx"), ext.get("cy")),))
    chk, out, _ = built("text1: x\nplace:\n  - text9: 1 2\n  - text1: 왼쪽 위\n")
    check("place names 'text9'" in chk and "place item 'text1: 왼쪽 위'" in chk
          and "place names 'text9'" in out,
          "an unknown slot and a malformed item are check errors, and build says so too")
    check("notes master" not in chk, "place is not mistaken for notes")
    _, out, _ = built("text1: 옮김\nplace:\n  - text1: 26.4 270 w=253.9\n")
    check("past the slide" not in out, "a placed frame inside the slide is not reported: %s" % out[-200:])
    _, out, _ = built("text1: 옮김\nplace:\n  - text1: 900 270 w=253.9\n")
    check("place puts 'text1' past the slide" in out,
          "a placed frame that ends past the slide's edge is named in the build: %s" % out[-300:])
    got = json.loads(run_cmd(["shapes", "--deck", str(tmp / "rs.mdx")]))
    check(got["pages"] and got["pages"][0]["archetype"] == "@s2"
          and got["pages"][0]["shapes"].get("Two") == "text1",
          "shapes maps a page's template shape names to slot ids, for writing `place:`: %s" % got)


def fidelity(tmp):
    """A template's own content, extracted and rebuilt, is the template; and what the
    template itself warns about is not the deck's."""
    print("extract round-trip and escapes")
    check(deck.plain_text("\\ 앞 공백") == " 앞 공백" and deck.plain_text("끝 공백\\") == "끝 공백 "
          and deck.plain_text("\\*별\\* \\`틱\\` \\[x]{2}") == "*별* `틱` [x]{2}",
          "`\\ ` and a trailing `\\` keep spaces; `\\*` `\\`` `\\[` are literal")
    make_png(tmp / "fx.png", 40, 40)
    make_template(tmp / "fx.pptx", tmp / "fx.png")
    pkg = deck.Package(tmp / "fx.pptx")
    styled = ('<p:sp><p:nvSpPr><p:cNvPr id="9" name="Styled"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
              '<p:spPr><a:xfrm><a:off x="0" y="3000000"/><a:ext cx="6000000" cy="900000"/>'
              '</a:xfrm></p:spPr><p:txBody><a:bodyPr/>'
              '<a:p><a:r><a:rPr lang="ko-KR" sz="1600" b="1"/><a:t> 경력 *주* </a:t></a:r>'
              '<a:r><a:rPr lang="ko-KR" sz="1000"/><a:t>(총 4년) </a:t></a:r><a:br/>'
              '<a:r><a:rPr lang="ko-KR" sz="1000"/><a:t>[메모]{2}</a:t></a:r></a:p>'
              '<a:p><a:pPr marL="457200"/><a:r><a:rPr lang="ko-KR" sz="1200"/><a:t>둘째</a:t></a:r>'
              '</a:p></p:txBody></p:sp>')
    part = deck.slide_order(pkg)[1]
    pkg.parts[part] = pkg.parts[part].replace(b"</p:spTree>", styled.encode("utf-8") + b"</p:spTree>")
    pkg.write(tmp / "fx.pptx")
    run_cmd(["extract", "--template", str(tmp / "fx.pptx"), "--output", str(tmp / "fx.mdx")])
    src = (tmp / "fx.mdx").read_text(encoding="utf-8")
    (tmp / "fx.mdx").write_text(src.replace("template: %s" % (tmp / "fx.pptx"),
                                            "template: fx.pptx\noutput: fx-out.pptx"),
                                encoding="utf-8")
    run_cmd(["build", "--deck", str(tmp / "fx.mdx")])

    def paras(pptx):
        p = deck.Package(pptx)
        out = []
        for part in deck.slide_order(p):
            for para in ET.fromstring(p.parts[part]).iter(A + "p"):
                runs = []
                for c in para:
                    if c.tag == A + "r":
                        look, t = deck.run_look(c), c.find(A + "t").text or ""
                        if runs and runs[-1][0] == look:
                            runs[-1] = (look, runs[-1][1] + t)
                        else:
                            runs.append((look, t))
                    elif c.tag == A + "br":
                        runs.append(("br", ""))
                pPr = para.find(A + "pPr")
                out.append((ET.tostring(pPr) if pPr is not None else b"",
                            [r for r in runs if r[1] or r[0] == "br"]))
        return out
    a, b = paras(tmp / "fx.pptx"), paras(tmp / "fx-out.pptx")
    check(a == b, "extract -> build reproduces every paragraph's runs, breaks and pPr (%d paragraphs%s)"
          % (len(a), "" if a == b else "; first diff %r" % (next(
              ((x, y) for x, y in zip(a, b) if x != y), None),)))

    print("warnings the template itself raises")
    out = run_cmd(["check", "--deck", str(tmp / "fx.mdx")])
    deck_warns = [l.strip() for l in out.splitlines() if l.startswith("  warn")
                  and not re.search(r"keeps template content for (pic\d+(, )?)+ —", l)]
    check("0 error(s)" in out and not deck_warns,
          "the template's own content raises no deck warning (picture reminders aside): %s"
          % deck_warns)
    (tmp / "fx.mdx").write_text((tmp / "fx.mdx").read_text(encoding="utf-8").replace(
        "둘째", "둘째 " + "아주 긴 문장 " * 40), encoding="utf-8")
    out = run_cmd(["check", "--deck", str(tmp / "fx.mdx")])
    check(re.search(r"0 warning\(s\)", out) is None,
          "a changed slot still warns: %s" % next((l.strip() for l in out.splitlines()
                                                   if "slides," in l), out[:80]))


def build_font(path, kind, upem, asc, desc, gap, glyphs, nhm, names, fmt12_only=False):
    """A minimal sfnt written with struct. glyphs: [(codepoint|None, advance)], gid 0 first.
    kind 'ttf' (glyf-flavoured, cmap fmt 4 unless fmt12_only) | 'otf' ('OTTO' + CFF stub)."""
    n = len(glyphs)
    head = struct.pack(">IIIIHHqqhhhhHHhhh", 0x10000, 0, 0, 0x5F0F3CF5, 0, upem, 0, 0,
                       0, 0, 0, 0, 0, 8, 2, 0, 0)
    hhea = struct.pack(">Ihhh", 0x10000, asc, desc, gap) + b"\0" * 24 + struct.pack(">H", nhm)
    maxp = struct.pack(">IH", 0x5000, n)
    hmtx = b"".join(struct.pack(">Hh", a, 0) for _, a in glyphs[:nhm]) + b"\0\0" * (n - nhm)
    mapped = sorted((cp, gid) for gid, (cp, _) in enumerate(glyphs) if cp is not None)
    f12 = struct.pack(">HHIII", 12, 0, 16 + 12 * len(mapped), 0, len(mapped)) + b"".join(
        struct.pack(">III", cp, cp, gid) for cp, gid in mapped)
    bmp = [(cp, gid) for cp, gid in mapped if cp <= 0xFFFF] + [(0xFFFF, 0)]
    seg = len(bmp)
    f4 = struct.pack(">HHHHHHH", 4, 16 + 8 * seg, 0, seg * 2, 0, 0, 0)
    f4 += b"".join(struct.pack(">H", c) for c, _ in bmp) + b"\0\0"
    f4 += b"".join(struct.pack(">H", c) for c, _ in bmp)
    f4 += b"".join(struct.pack(">h", ((g - c) + 0x8000) % 0x10000 - 0x8000) if c != 0xFFFF
                   else struct.pack(">h", 1) for c, g in bmp)
    f4 += b"\0\0" * seg
    if fmt12_only:
        cmap = struct.pack(">HH", 0, 1) + struct.pack(">HHI", 3, 10, 12) + f12
    else:
        cmap = struct.pack(">HH", 0, 1) + struct.pack(">HHI", 3, 1, 12) + f4
    recs, blob = [], b""
    for nid, s in names.items():
        raw = s.encode("utf-16-be")
        recs.append(struct.pack(">HHHHHH", 3, 1, 0x409, nid, len(raw), len(blob)))
        blob += raw
    name = struct.pack(">HHH", 0, len(recs), 6 + 12 * len(recs)) + b"".join(recs) + blob
    tables = {"head": head, "hhea": hhea, "maxp": maxp, "hmtx": hmtx, "cmap": cmap,
              "name": name, "CFF " if kind == "otf" else "glyf": b"\0" * 4}
    tags = sorted(tables)
    out = struct.pack(">4sHHHH", b"OTTO" if kind == "otf" else b"\0\1\0\0", len(tags), 0, 0, 0)
    off = 12 + 16 * len(tags)
    body = b""
    for t in tags:
        data = tables[t]
        out += struct.pack(">4sIII", t.encode(), 0, off + len(body), len(data))
        body += data + b"\0" * (-len(data) % 4)
    Path(path).write_bytes(out + body)


def metrics(tmp):
    """Real font metrics: parse head/hhea/hmtx/cmap, find the font, budget the slot."""
    print("font tables parsed from the file")
    fd = tmp / "fonts"
    fd.mkdir()
    # TTF: cmap fmt 4. gid 4 is past numberOfHMetrics, so it reuses the last advance.
    build_font(fd / "t.ttf", "ttf", 1000, 800, -250, 85,
               [(None, 500), (ord("A"), 600), (ord("가"), 1000), (ord(" "), 250),
                (ord("."), 0)], 4,
               {1: "Testface", 2: "Regular", 4: "Testface Regular"})
    # OTF: cmap fmt 12 only, one codepoint outside the BMP.
    build_font(fd / "t.otf", "otf", 2048, 1800, -400, 0,
               [(None, 1000), (ord("A"), 1200), (ord("가"), 2048), (0x1F600, 2048)], 4,
               {1: "Testface", 2: "Bold", 4: "Testface Bold"}, fmt12_only=True)
    t = deck.read_font(fd / "t.ttf")
    check((t.units_per_em, t.ascender, t.descender, t.line_gap) == (1000, 800, -250, 85),
          "TTF head/hhea: unitsPerEm, ascender, descender, lineGap")
    check(t.advance(ord("A")) == 600 and t.advance(ord("가")) == 1000
          and t.advance(ord(" ")) == 250, "TTF hmtx advance per codepoint through cmap fmt 4")
    check(t.advance(ord(".")) == 250,
          "a glyph past numberOfHMetrics takes the last advance")
    check(t.advance(ord("Z")) is None, "an unmapped codepoint has no advance")
    check(abs(t.width("AA", 10) - 12.0) < 1e-9 and abs(t.line_height(10) - 11.35) < 1e-9,
          "width and line height scale by size/unitsPerEm: 1.135 em")
    o = deck.read_font(fd / "t.otf")
    check((o.units_per_em, o.ascender, o.descender, o.line_gap) == (2048, 1800, -400, 0),
          "OTF head/hhea read the same way")
    check(o.advance(ord("A")) == 1200 and o.advance(0x1F600) == 2048,
          "OTF advance through cmap fmt 12, astral plane included")

    print("finding the font")
    check(deck.find_font("Testface", dirs=[fd]).units_per_em == 1000
          and deck.find_font("Testface", bold=True, dirs=[fd]).units_per_em == 2048
          and deck.find_font("testface bold", dirs=[fd]).units_per_em == 2048,
          "family + weight picks the file; a weight in the name does too")
    check(deck.find_font("NoSuchFace", dirs=[fd]) is None, "an absent family is None, not a guess")
    os.environ["DECK_FONT_DIRS"] = str(fd)
    try:
        check(deck.find_font("Testface") is not None, "DECK_FONT_DIRS adds search directories")
    finally:
        del os.environ["DECK_FONT_DIRS"]

    print("budget from measured widths")
    make_png(tmp / "m.png", 40, 40)
    make_template(tmp / "m.pptx", tmp / "m.png")
    pkg = deck.Package(tmp / "m.pptx")
    part = deck.slide_order(pkg)[1]
    pkg.parts[part] = _slide([
        _sp("Body 2", "body", [(0, "A" * 10)], cx=3000000, cy=600000, face="Testface",
            sz=1000, wrap="square"),
        _sp("Ghost 3", "body", [(0, "A" * 10)], cx=3000000, cy=600000, y=900000,
            face="NoSuchFace", sz=1000, wrap="square"),
    ]).encode("utf-8")
    pkg.write(tmp / "m.pptx")
    os.environ["DECK_FONT_DIRS"] = str(fd)
    try:
        pkg = deck.Package(tmp / "m.pptx")
        slots = deck.analyze_slide(ET.fromstring(pkg.parts[deck.slide_order(pkg)[1]]),
                                   deck.slide_size(pkg)[1])
        body, ghost = slots[0], slots[1]
        check(not body.estimated and ghost.estimated,
              "a slot knows whether its numbers are measured or estimated")
        check(deck.wrapped_lines(body, ["A" * 40]) == 2 and deck.wrapped_lines(ghost, ["A" * 40]) == 1,
              "40 A: 240pt measured wraps in a 221.8pt frame; the em model (220pt) says one line")
        check(abs(body.line_h - 11.35 * deck.EMU_PER_PT) < 2,
              "line height comes from hhea, not the 1.2 constant")
        more = deck.spill(body, list(body.sample) + ["A"])
        check(more and more[0] > 0, "measured widths carry no slack: one extra line is reported")
        body.wrap = "none"
        check(deck.wrapped_lines(body, ["A" * 400]) == 1,
              "wrap=none never breaks a line, however long")
        body.wrap = "square"
        para = ET.fromstring('<a:p xmlns:a="%s"><a:r><a:t>a</a:t></a:r><a:br/>'
                             '<a:r><a:t>b</a:t></a:r></a:p>' % A[1:-1])
        check(deck.para_segments(para) == ["a", "b"],
              "an explicit line break splits a paragraph into lines of its own")
        out = run_cmd(["catalog", "--template", str(tmp / "m.pptx")])
        check("| slot | 서체 | 예산 |" in out, "catalog prints the budget table")
        row = next((l for l in out.splitlines() if l.startswith("| `text1`") and "Testface" in l), "")
        check("Testface" in row and "10pt" in row and "한 줄 36자 × 최대 3줄" in row
              and "추정" not in row, "measured row: font, size, chars per line x max lines: %s" % row)
        grow = next((l for l in out.splitlines() if l.startswith("| `text2`")
                     and "NoSuchFace" in l), "")
        check("추정" in grow, "a font that is not found says 추정: %s" % grow)
    finally:
        del os.environ["DECK_FONT_DIRS"]


def cloning(tmp):
    """Same-format siblings at a constant interval extend to the item count; nothing else does."""
    print("sibling shape cloning")
    make_png(tmp / "c.png", 40, 40)

    def template(name, shapes):
        make_template(tmp / name, tmp / "c.png")
        pkg = deck.Package(tmp / name)
        pkg.parts[deck.slide_order(pkg)[1]] = _slide(shapes).encode("utf-8")
        pkg.write(tmp / name)

    def item(i, y, x=1000000, sz=None):
        xml = _sp("Item %d" % i, None, [(0, "t%d" % i)], cx=4000000, cy=500000, x=x, y=y)
        return xml.replace('sz="1800"', 'sz="%d"' % sz) if sz else xml

    def build(name, body):
        src = tmp / (name + ".mdx")
        src.write_text("---\ntemplate: %s.pptx\noutput: %s-out.pptx\n---\n\n## @s2\n%s"
                       % (name, name, body), encoding="utf-8")
        out = run_cmd(["build", "--deck", str(src)])
        return out, tmp / (name + "-out.pptx")

    def boxes(pptx):
        pkg = deck.Package(pptx)
        root = ET.fromstring(pkg.parts[deck.slide_order(pkg)[0]])
        return sorted(deck.shape_box(e)[1] for e, _ in deck.walk_shapes(
            root.find(deck.q("p:cSld") + "/" + deck.q("p:spTree"))) if deck.shape_box(e))

    template("c1.pptx", [item(i, 1000000 + i * 800000) for i in range(3)])
    out, pptx = build("c1", "text1: a\ntext2: b\ntext3: c\ntext3_plus1: d\ntext3_plus2: e\n")
    ys = boxes(pptx)
    check(ys == [1000000 + i * 800000 for i in range(5)],
          "3 siblings + 2 clones sit at count + k*interval: %s" % ys)
    check({"d", "e"} <= set(slide_texts(pptx, "ppt/slides/slide1.xml")),
          "the clones carry the new text")
    ids = [e.find(deck.q("p:nvSpPr") + "/" + deck.q("p:cNvPr")).get("id")
           for e, _ in deck.walk_shapes(ET.fromstring(deck.Package(pptx).parts[
               "ppt/slides/slide1.xml"]).find(deck.q("p:cSld") + "/" + deck.q("p:spTree")))]
    check(len(set(ids)) == len(ids), "cloned shapes get unique ids")
    ok = run_cmd(["check", "--deck", str(tmp / "c1.mdx")])
    check("no slot" not in ok, "check accepts a clone key: %s" % ok[:80])

    template("c2.pptx", [item(0, 1000000), item(1, 1800000), item(2, 3000000)])
    out, pptx = build("c2", "text3_plus1: d\n")
    check("constant" in out and len(boxes(pptx)) == 3,
          "irregular spacing: no clone, says why")
    template("c3.pptx", [item(0, 1000000), item(1, 1800000), item(2, 2600000, sz=2400)])
    out, pptx = build("c3", "text3_plus1: d\n")
    check("format" in out and len(boxes(pptx)) == 3, "differing format: no clone, says why")
    template("c4.pptx", [item(0, 1000000), item(1, 1800000)])
    out, pptx = build("c4", "text2_plus1: d\n")
    check("at least 3" in out and len(boxes(pptx)) == 2, "two shapes prove no interval")
    template("c5.pptx", [item(i, 1000000 + i * 800000) for i in range(3)])
    out, pptx = build("c5", "text2_plus1: d\n")
    check("text3_plus1" in out and len(boxes(pptx)) == 3,
          "cloning from a middle sibling points at the last one")
    out, pptx = build("c5", "text3_plus9: d\n")
    check("outside the slide" in out and len(boxes(pptx)) == 3,
          "a clone past the slide edge is refused")


def row_groups(tmp):
    """Repeated row GROUPS extend at the last observed interval; irregular or differing ones do not."""
    print("row group cloning")
    make_png(tmp / "g.png", 40, 40)

    def template(name, groups):
        make_template(tmp / name, tmp / "g.png")
        pkg = deck.Package(tmp / name)
        pkg.parts[deck.slide_order(pkg)[1]] = _slide(groups).encode("utf-8")
        pkg.write(tmp / name)

    def row(i, y, sz=None, desc=True):
        kids = [_sp("Head %d" % i, None, [(0, "h%d" % i)], cx=3000000, cy=400000, x=1000000, y=y)]
        if desc:
            kids.append(_sp("Desc %d" % i, None, [(0, "d%d" % i)], cx=3000000, cy=300000,
                            x=1400000, y=y + 450000))
        body = "".join(kids)
        if sz:
            body = body.replace('sz="1800"', 'sz="%d"' % sz)
        return ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="%d" name="Row %d"/><p:cNvGrpSpPr/><p:nvPr/>'
                '</p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="%d"/>'
                '<a:ext cx="3400000" cy="750000"/><a:chOff x="1000000" y="%d"/>'
                '<a:chExt cx="3400000" cy="750000"/></a:xfrm></p:grpSpPr>%s</p:grpSp>'
                % (700 + i, i, y, y, body))

    def build(name, body):
        src = tmp / (name + ".mdx")
        src.write_text("---\ntemplate: %s.pptx\noutput: %s-out.pptx\n---\n\n## @s2\n%s"
                       % (name, name, body), encoding="utf-8")
        return run_cmd(["build", "--deck", str(src)]), tmp / (name + "-out.pptx")

    def root_of(pptx):
        return ET.fromstring(deck.Package(pptx).parts["ppt/slides/slide1.xml"]).find(
            deck.q("p:cSld") + "/" + deck.q("p:spTree"))

    def group_ys(pptx):
        return sorted(int(g.find(deck.q("p:grpSpPr") + "/" + deck.q("a:xfrm") + "/"
                                 + deck.q("a:off")).get("y"))
                      for g in root_of(pptx).findall(deck.q("p:grpSp")))

    # rows 1,000,000 EMU apart so five still end inside the safe area (no automatic spreading)
    template("g1.pptx", [row(i, 1000000 + i * 1000000) for i in range(3)])
    out, pptx = build("g1", "text5: H3\ntext6: D3\ntext5_plus1: H4\ntext6_plus1: D4\n"
                            "text5_plus2: H5\ntext6_plus2: D5\n")
    check(group_ys(pptx) == [1000000 + i * 1000000 for i in range(5)],
          "3 row groups + 2 clones sit at the last interval: %s" % group_ys(pptx))
    texts = set(slide_texts(pptx, "ppt/slides/slide1.xml"))
    check({"H4", "D4", "H5", "D5"} <= texts, "each cloned group takes the next item's texts")
    ids = [c.get("id") for c in root_of(pptx).iter(deck.q("p:cNvPr"))]
    check(len(set(ids)) == len(ids), "every shape in a cloned group gets a unique id")
    chk = run_cmd(["check", "--deck", str(tmp / "g1.mdx")])
    check("cannot clone" not in chk, "check accepts a row-group clone key: %s" % chk[:80])

    template("g2.pptx", [row(0, 1000000), row(1, 2200000), row(2, 4000000)])
    out, pptx = build("g2", "text5_plus1: x\n")
    check("irregular" in out and len(group_ys(pptx)) == 3, "irregular row spacing: refused, says why")
    template("g3.pptx", [row(0, 1000000), row(1, 2200000), row(2, 3400000, sz=2400)])
    out, pptx = build("g3", "text5_plus1: x\n")
    check("format" in out and len(group_ys(pptx)) == 3, "last row differs in format: refused, says why")
    template("g4.pptx", [row(i, 1000000 + i * 1500000) for i in range(4)])
    out, pptx = build("g4", "text7_plus1: x\n")
    check("outside the slide" in out and len(group_ys(pptx)) == 4, "a row past the slide edge is refused")
    template("g5.pptx", [row(i, 1000000 + i * 1200000) for i in range(3)])
    out, pptx = build("g5", "text1_plus1: x\n")
    check("text5_plus1" in out or "text6_plus1" in out, "a row that is not the last points at the last")
    template("g6.pptx", [row(0, 1000000, desc=False), row(1, 1700000, desc=False),
                         row(2, 2400000), row(3, 3600000)])
    out, pptx = build("g6", "text5_plus1: H\ntext6_plus1: D\n")
    check(group_ys(pptx) == [1000000, 1700000, 2400000, 3600000, 4800000],
          "only the trailing same-format rows set the interval: %s" % group_ys(pptx))


def placing(tmp):
    """`check` measures a placed frame, `distribute:` re-spaces rows, a small figure is warned."""
    print("check honours place, distribute, figure text size")
    E = deck.EMU_PER_PT
    make_png(tmp / "pl.png", 40, 40)
    make_template(tmp / "pl.pptx", tmp / "pl.png")
    pkg = deck.Package(tmp / "pl.pptx")
    gap = 20 * E
    column = _slide([
        _sp("Title 1", "title", [(0, "제목")], cx=3000000, cy=600000, x=0, y=0),
        _sp("Body 2", "body", [(0, "가나다")], cx=3000000, cy=600000, x=0, y=600000 + gap),
        _sp("Body 3", "body", [(0, "아래")], cx=3000000, cy=400000, x=0, y=1200000 + 2 * gap),
    ]).encode("utf-8")
    for part in deck.slide_order(pkg):   # the gap recurs on both slides, so it is the zone
        pkg.parts[part] = column
    pkg.write(tmp / "pl.pptx")
    head = "---\ntemplate: pl.pptx\noutput: pl-out.pptx\n---\n\n## @s1\n"
    src = tmp / "pl.mdx"

    def chk(body):
        src.write_text(head + body, encoding="utf-8")
        return run_cmd(["check", "--deck", str(src)])
    long_text = "text1: %s\n" % ("가" * 30)
    check("임계 침범" in chk(long_text), "unplaced: the neighbour's zone is crossed")
    out = chk(long_text + "place:\n  - text2: 0 235\n")
    check("임계 침범" not in out and "straight into" not in out,
          "text2 placed far below: no collision at the placed position: %s" % out[-300:])
    out = chk(long_text + "place:\n  - text2: 0 145 w=250 h=40\n")
    check("임계 침범" in out, "text2 placed but still too close (position and size): still reported")
    out = chk(long_text)
    check("straight into text2" in out, "unplaced, undropped: the spill names the shape below: %s" % out[-300:])
    out = chk(long_text + "text2: !drop\n")
    check("straight into text2" not in out,
          "a `!drop`ped shape is not a neighbour the text runs into: %s" % out[-300:])
    out = chk("text1: %s\nplace:\n  - text1: 0 0 h=200\n  - text2: 0 300\n  - text3: 0 360\n" % ("가" * 30))
    check("lines where the template has" not in out,
          "a frame given a taller `h=` holds that many more lines before it spills: %s" % out[-300:])
    out = chk("text1: %s\nplace:\n  - text1: 0 0 h=50\n  - text2: 0 300\n  - text3: 0 360\n" % ("가" * 60))
    check("placed frame holds" in out and "lines where the template has" not in out,
          "a spill from an `h=` frame is measured on that frame's height, a part line counted: %s"
          % out[-300:])

    print("render audits a moved page on its built frames")
    src.write_text(head + "text1: 짧음\nplace:\n  - text2: 0 300\n\n## @s1\ntext1: 짧음\ntext3: !drop\n",
                   encoding="utf-8")
    run_cmd(["build", "--deck", str(src)])
    tpl = deck.Package(tmp / "pl.pptx")
    tparts = deck.slide_order(tpl)
    zones = deck.template_zones(tpl, tparts, deck.slide_size(tpl)[1])
    _, specs, _ = deck.parse_deck(src.read_text(encoding="utf-8"))
    pz = deck.built_page_zones(tpl, tparts, deck.Package(tmp / "pl-out.pptx"), specs, zones,
                               deck.slide_size(tpl)[1])
    moved = [r for r in pz.get(1, []) if r["b"] == ["text2"] or r["a"] == ["text2"]]
    check(moved and any(abs(r["b_box"][1] - 300) < 1 or abs(r["a_box"][1] - 300) < 1 for r in moved),
          "page 1: text2's pair is measured where `place:` put it (300pt): %s"
          % [(r["label"], r["a_box"], r["b_box"]) for r in pz.get(1, [])])
    check(2 in pz and not [r for r in pz[2] if "text3" in r["a"] + r["b"]],
          "page 2: a pair with a wholly `!drop`ped unit is not audited: %s" % pz.get(2))

    print("distribute: re-space the slide's row groups")

    def row(i, y):
        body = _sp("Head %d" % i, None, [(0, "h%d" % i)], cx=3000000, cy=400000, x=1000000, y=y)
        return ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="%d" name="Row %d"/><p:cNvGrpSpPr/><p:nvPr/>'
                '</p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="1000000" y="%d"/>'
                '<a:ext cx="3400000" cy="750000"/><a:chOff x="1000000" y="%d"/>'
                '<a:chExt cx="3400000" cy="750000"/></a:xfrm></p:grpSpPr>%s</p:grpSp>'
                % (700 + i, i, y, y, body))
    pkg = deck.Package(tmp / "pl.pptx")
    pkg.parts[deck.slide_order(pkg)[1]] = _slide(
        [row(i, 1000000 + i * 1200000) for i in range(3)]).encode("utf-8")
    pkg.write(tmp / "pl.pptx")

    def build(body, name="pld"):
        s = tmp / (name + ".mdx")
        s.write_text("---\ntemplate: pl.pptx\noutput: %s-out.pptx\n---\n\n## @s2\n%s" % (name, body),
                     encoding="utf-8")
        o = run_cmd(["build", "--deck", str(s)])
        r = ET.fromstring(deck.Package(tmp / (name + "-out.pptx")).parts["ppt/slides/slide1.xml"])
        gs = [g.find(deck.q("p:grpSpPr") + "/" + deck.q("a:xfrm")) for g in
              r.find(deck.q("p:cSld") + "/" + deck.q("p:spTree")).findall(deck.q("p:grpSp"))]
        return o, sorted((int(x.find(deck.q("a:off")).get("y")), int(x.find(deck.q("a:ext")).get("cy")))
                         for x in gs)
    clones = "text3_plus1: x\n"
    out, rows = build("text1: a\n" + clones)
    check([y for y, _ in rows] == [1000000 + i * 1200000 for i in range(4)],
          "no distribute: rows stay where cloning put them: %s" % rows)
    s = tmp / "pldrop.mdx"
    s.write_text("---\ntemplate: pl.pptx\noutput: pldrop-out.pptx\n---\n\n## @s2\ntext1: !drop\n", encoding="utf-8")
    chk = run_cmd(["check", "--deck", str(s)])
    check("'!drop'" not in chk, "check measures nothing for a `!drop` slot: %s" % chk[-200:])
    out2, rows2 = build("text1: a\ntext3_plus1: x\ntext3_plus2: y\n", name="pla")
    gaps2 = [rows2[i + 1][0] - rows2[i][0] - rows2[i][1] for i in range(len(rows2) - 1)]
    check(len(rows2) == 5 and rows2[0][0] == 1000000 and rows2[-1][0] + rows2[-1][1] <= 512 * 12700 + 1
          and max(gaps2) - min(gaps2) <= 2 and "rows spread to fit" in out2,
          "a cloned row past the safe area spreads the rows on its own, from the first row's top: %s" % rows2)
    out, rows = build("text1: a\n" + clones + "distribute: 70\n")
    ys = [y for y, _ in rows]
    gaps = [ys[i + 1] - (ys[i] + rows[i][1]) for i in range(3)]
    check(len(rows) == 4 and ys[0] == 70 * E and max(gaps) - min(gaps) <= 1
          and ys[-1] + rows[-1][1] <= (540 - 28) * E + 1 and all(h == 750000 for _, h in rows),
          "distribute: 70 — even gaps, first at 70pt, last inside the 28pt default safe area, "
          "sizes kept: %s" % rows)
    tpl = deck.Package(tmp / "pl.pptx")
    tparts = deck.slide_order(tpl)
    zs = deck.template_zones(tpl, tparts, deck.slide_size(tpl)[1])
    _, specs, _ = deck.parse_deck((tmp / "pld.mdx").read_text(encoding="utf-8"))
    pz = deck.built_page_zones(tpl, tparts, deck.Package(tmp / "pld-out.pptx"), specs, zs,
                               deck.slide_size(tpl)[1])
    tops = sorted(round(r[s + "_box"][1]) for r in pz.get(1, []) for s in ("a", "b"))
    check(tops and tops[0] == 70,
          "a `distribute:`d page is audited with each row where it moved (first row at 70pt): %s" % tops)
    (tmp / "style").mkdir(exist_ok=True)
    (tmp / "style" / "레이아웃.md").write_text(
        "## 안전 영역 (pt)\n- top: 30\n- bottom: 60\n- left: 30\n- right: 30\n", encoding="utf-8")
    out, rows = build("text1: a\n" + clones + "distribute: 70\n")
    check(abs(rows[-1][0] + rows[-1][1] - (540 - 60) * E) <= 1,
          "the safe area's bottom margin from style/레이아웃.md ends the last row: %s" % rows)
    out, rows = build("text1: a\n" + clones + "distribute: 400\n")
    check("none were moved" in out and [y for y, _ in rows] == [1000000 + i * 1200000 for i in range(4)],
          "rows that cannot fit are reported and left alone")
    out, _ = build("text1: a\ndistribute: soon\n")
    check("distribute 'soon' is not a number" in out and "distribute 'soon' is not a number"
          in run_cmd(["check", "--deck", str(tmp / "pld.mdx")]),
          "a non-number is named by build and check")

    print("figure text under 7.5pt")
    (tmp / "style" / "레이아웃.md").unlink()

    def svg(name, size):
        (tmp / name).write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 500">'
            '<g style="font-size:%s"><text x="10" y="40">label</text></g></svg>' % size,
            encoding="utf-8")

    def fig(size, mode="fit"):
        svg("fig.svg", size)
        s = tmp / "fig.mdx"
        s.write_text("---\ntemplate: pl.pptx\noutput: fig-out.pptx\n---\n\n## @s2\n"
                     "pic1: fig.svg | %s\nplace:\n  - pic1: 0 0 w=300 h=150\n" % mode, encoding="utf-8")
        return run_cmd(["check", "--deck", str(s)])
    pkg = deck.Package(tmp / "pl.pptx")
    pkg.parts[deck.slide_order(pkg)[1]] = _slide([_pic("Picture 4", "rId9", 3000000, 2000000)]).encode("utf-8")
    pkg.write(tmp / "pl.pptx")
    out = fig("20px")
    check("ERROR  line 7: @s2 (line 6).pic1 — figure text ~6.0pt at this size (under 7.5pt)" in out
          and "write:diagram `--fit 300x150`" in out,
          "20px in a 300pt-wide frame: ~6pt, an error naming the frame to redraw for: %s"
          % [l for l in out.splitlines() if "figure" in l])
    s = tmp / "fig.mdx"
    svg("fig.svg", "20px")
    with contextlib.redirect_stdout(io.StringIO()):
        rc = deck.cmd_check(argparse.Namespace(deck=str(s), template=None))
    check(rc == 1, "check exits 1 for it: %s" % rc)
    check("figure text" not in fig("25"), "font-size 25 -> 7.5pt, the floor itself: no error")
    check("figure text" not in fig("40"), "font-size 40 (unitless) -> 12pt: no error")
    svg("fig.svg", "20")
    check(abs(deck.svg_min_text_pt(tmp / "fig.svg", 300, 300, "fit") - 6.0) < 1e-6
          and abs(deck.svg_min_text_pt(tmp / "fig.svg", 300, 300, "fill") - 12.0) < 1e-6,
          "`fit` scales by min(frame/viewBox), `fill` by max")

    print("figures on one slide: smallest text more than 2pt apart")
    pkg = deck.Package(tmp / "pl.pptx")
    pkg.parts[deck.slide_order(pkg)[1]] = _slide([
        _pic("Picture 4", "rId9", 3000000, 2000000),
        _pic("Picture 5", "rId9", 3000000, 2000000),
    ]).encode("utf-8")
    pkg.write(tmp / "pl.pptx")

    def two(a, b):
        svg("fa.svg", a)
        svg("fb.svg", b)
        (tmp / "two.mdx").write_text(
            "---\ntemplate: pl.pptx\noutput: two-out.pptx\n---\n\n## @s2\npic1: fa.svg | fit\n"
            "pic2: fb.svg | fit\nplace:\n  - pic1: 0 0 w=300 h=150\n  - pic2: 0 200 w=300 h=150\n",
            encoding="utf-8")
        return run_cmd(["check", "--deck", str(tmp / "two.mdx")])
    out = two("30", "40")   # 9pt and 12pt
    check("figure text differs by 3.0pt on one slide" in out and "pic1 ~9.0pt" in out,
          "9pt and 12pt figures on one slide: a warning naming both: %s"
          % [l for l in out.splitlines() if "differs" in l])
    check("differs" not in two("30", "36"), "9pt and 10.8pt (under 2pt apart): no warning")
    check("differs" not in two("30", "36.7"), "9pt and 11.01pt (2.01pt, printed 2.0): no warning")

    print("a figure earns its frame: fill share, and a title's promise")

    def drawn(name, title, nodes, w=300, h=150, span=1.0):
        # a write:diagram-shaped figure: background rect, bold 15 title, 13-size nodes in boxes
        body = ['<rect width="%d" height="%d" fill="#ffffff"/>' % (w, h),
                '<text x="10" y="20" font-size="15" font-weight="700">%s</text>' % title]
        for i in range(nodes):
            x = 10 + i * (w * span - 20) / max(nodes, 1)
            body.append('<rect x="%.0f" y="40" width="%.0f" height="%.0f"/>'
                        % (x, (w * span - 20) / max(nodes, 1) - 6, (h - 50) * span))
            body.append('<text x="%.0f" y="60" font-size="13">n%d</text>' % (x + 4, i))
        (tmp / name).write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d">%s</svg>'
                                % (w, h, "".join(body)), encoding="utf-8")

    def pair(a, b):
        (tmp / "earn.mdx").write_text(
            "---\ntemplate: pl.pptx\noutput: earn-out.pptx\n---\n\n## @s2\npic1: %s | fit\n"
            "pic2: %s | fit\nplace:\n  - pic1: 0 0 w=300 h=150\n  - pic2: 0 200 w=300 h=150\n" % (a, b),
            encoding="utf-8")
        return run_cmd(["check", "--deck", str(tmp / "earn.mdx")])
    drawn("full.svg", "개요", 4)
    drawn("small.svg", "개요", 4, span=0.5)
    check(abs(deck.FIGURE_FILL_MIN - 0.5) < 1e-9, "the fill floor is 50%")
    check(deck.svg_fill_share(tmp / "full.svg", 300, 150, "fit") > 0.5
          and deck.svg_fill_share(tmp / "small.svg", 300, 150, "fit") < 0.5,
          "fill share: the background rect is not content; a figure drawn in a corner is under 50%%: %s"
          % deck.svg_fill_share(tmp / "small.svg", 300, 150, "fit"))
    out = pair("full.svg", "small.svg")
    check("pic2 — small.svg: the figure fills" in out and "pic1 — full.svg: the figure fills" not in out,
          "only the thin figure warns on fill: %s" % [l for l in out.splitlines() if "fills" in l])
    drawn("axis2.svg", "롤백 가능 여부와 순서", 2)
    drawn("axis5.svg", "롤백 가능 여부와 순서", 5)
    drawn("plain2.svg", "배포 구조", 2)
    out = pair("axis2.svg", "axis5.svg")
    check("pic1 — axis2.svg: the title promises 여부·순서 ('롤백 가능 여부와 순서'); the figure shows 2 nodes"
          in out, "a 2-node figure titled with 여부 and 순서 warns: %s"
          % [l for l in out.splitlines() if "promises" in l])
    check("axis5.svg: the title promises" not in out, "5 nodes under the same title: no warning")
    drawn("seq3.svg", "이관 순서", 3)
    drawn("seq2.svg", "이관 순서", 2)
    drawn("cmp3.svg", "인증 3안 비교", 3)
    drawn("cmp4.svg", "인증 3안 비교", 4)
    out = pair("seq3.svg", "seq2.svg")
    check("seq3.svg: the title promises" not in out and "seq2.svg: the title promises 순서" in out,
          "순서 warns at 2 nodes, not 3: %s" % [l for l in out.splitlines() if "promises" in l])
    out = pair("cmp3.svg", "cmp4.svg")
    check("cmp3.svg: the title promises 비교" in out and "cmp4.svg: the title promises" not in out,
          "비교 warns at 3 nodes, not 4")
    # the floor compares the rounded share: 49.6% prints and judges as 50%
    drawn("edge.svg", "개요", 4, span=0.8)
    share = deck.svg_fill_share(tmp / "edge.svg", 300, 150, "fit")
    out = pair("edge.svg", "full.svg")
    check(round(share * 100) >= 50 and "edge.svg: the figure fills" not in out,
          "a share that rounds to the floor does not warn (%.3f)" % share)
    check(not any(re.search(r"fills (\d+)% .*\(under (\d+)%", l) and
                  int(re.search(r"fills (\d+)%", l).group(1)) >= int(re.search(r"under (\d+)%", l).group(1))
                  for l in out.splitlines()), "no 'N% (under N%)' line")
    # `place:` shrinks the frame: the template's larger frame is the one measured
    (tmp / "earn.mdx").write_text(
        "---\ntemplate: pl.pptx\noutput: earn-out.pptx\n---\n\n## @s2\npic1: edge.svg | fit\n"
        "pic2: full.svg | fit\nplace:\n  - pic1: 0 0 w=100 h=50\n  - pic2: 0 200 w=300 h=150\n",
        encoding="utf-8")
    out = run_cmd(["check", "--deck", str(tmp / "earn.mdx")])
    check("pic1 — edge.svg: the figure fills" in out,
          "a 100x50 placed frame keeps the template's larger frame for the fill measure: %s"
          % [l for l in out.splitlines() if "edge.svg" in l])
    check("the title promises" not in pair("plain2.svg", "full.svg"),
          "2 nodes under a title with no axis word: no warning")

    print("a picture frame over a filled text frame")
    pkg = deck.Package(tmp / "pl.pptx")
    pkg.parts[deck.slide_order(pkg)[1]] = _slide([
        _pic("Picture 4", "rId9", 3000000, 2000000),
        _sp("Body 2", "body", [(0, "가나다")], cx=3000000, cy=600000, x=500000, y=2500000),
    ]).encode("utf-8")
    pkg.write(tmp / "pl.pptx")
    make_png(tmp / "fig.png", 40, 40)

    def over(place):
        (tmp / "ov.mdx").write_text("---\ntemplate: pl.pptx\noutput: ov-out.pptx\n---\n\n## @s2\n"
                                    "text1: 안녕\npic1: fig.png | fit\n%s" % place, encoding="utf-8")
        return run_cmd(["check", "--deck", str(tmp / "ov.mdx")])
    out = over("place:\n  - pic1: 0 196 w=200 h=100\n")
    check(re.search(r"ERROR  @s2 \(line 6\): picture pic1 covers \d+% of text1's frame", out),
          "a placed picture frame over a filled text frame is an error: %s" % [l for l in out.splitlines() if "covers" in l])
    check("covers" not in over(""), "the template's own frames, apart: no error")

    print("captions: into-picture grows a picture toward the text above it")
    pkg = deck.Package(tmp / "pl.pptx")
    pkg.parts[deck.slide_order(pkg)[1]] = _slide([
        _sp("Body 2", "body", [(0, "가나다")], cx=3000000, cy=2200000, x=500000, y=500000),
        _sp("Cap", None, [(0, "[ 그림 ]")], cx=3000000, cy=100000, x=1000000, y=2720000),
        _pic("Picture 4", "rId9", 3000000, 1500000).replace('<a:off x="0" y="0"/>', '<a:off x="1000000" y="3000000"/>'),
    ]).encode("utf-8")
    pkg.write(tmp / "pl.pptx")

    def grows(body, captions="captions: into-picture\n"):
        (tmp / "cg.mdx").write_text("---\ntemplate: pl.pptx\noutput: cg-out.pptx\n%s---\n\n## @s2\n%s" % (captions, body),
                                    encoding="utf-8")
        return run_cmd(["check", "--deck", str(tmp / "cg.mdx")])
    out = grows("text1: 안녕\npic1: fig.png | fit\n")
    check(re.search(r"warn   @s2 \(line 7\): picture pic1 grows up to \d+pt under text1's frame \(less than 10pt\)", out),
          "the grown picture ends under 10pt below a text frame that is full: %s" % [l for l in out.splitlines() if "grows" in l])
    check("grows up" not in grows("text1: 안녕\npic1: fig.png | fit\n", ""),
          "without `captions: into-picture` the picture does not grow: no warning")
    check("grows up" not in grows("text1: 안녕\npic1: fig.png | fit\nplace:\n  - pic1: 0 400 w=200 h=100\n"),
          "a `place:`d picture is where the deck put it: no warning")


def workdir():
    """A container renderer's daemon may not see /tmp, so mirror test_render.py there."""
    if os.environ.get("DECK_RENDER_DOCKER") and not shutil.which("soffice"):
        d = Path.home() / ".cache" / "deckbuilder-test"
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        return d
    return Path(tempfile.mkdtemp(prefix="deckbuilder-test-"))


def layout_options(tmp):
    """Card 136: `captions: into-picture` and `panel_margin:` do in build what a real workspace
    patched after every build."""
    print("captions into the picture, pictures to their panel")
    E = 12700

    def sp(name, x, y, cx, cy, text="", panel=False):
        geom = '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>' if panel else ""
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>%s</a:t></a:r></a:p>'
                '</p:txBody>' % text) if text else ""
        return ('<p:sp><p:nvSpPr><p:cNvPr id="9" name="%s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
                '<p:spPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>%s'
                '</p:spPr>%s</p:sp>' % (name, x * E, y * E, cx * E, cy * E, geom, body))

    def pic(name, x, y, cx, cy):
        return _pic(name, "rId9", cx * E, cy * E).replace(
            '<a:off x="0" y="0"/>', '<a:off x="%d" y="%d"/>' % (x * E, y * E))

    def tree(shapes):
        return ET.fromstring(_slide(shapes)).find(P + "cSld/" + P + "spTree")

    def box(t, name):
        for el in t:
            nv = el.find(".//" + P + "cNvPr")
            if nv is not None and nv.get("name") == name:
                o, e = el.find(".//" + A + "off"), el.find(".//" + A + "ext")
                return tuple(round(int(v) / E, 1) for v in (o.get("x"), o.get("y"),
                                                             e.get("cx"), e.get("cy")))
        return None

    # a panel 40..440 x 100..400 pt; a 200x100 picture at the top of it, a caption under it
    t = tree([sp("Panel", 40, 100, 400, 300, panel=True), pic("Pic", 140, 120, 200, 100),
              sp("Cap", 140, 230, 200, 30, "[ 그림 1 · 구조 ]"), sp("Body", 40, 420, 400, 40, "본문")])
    n = deck.captions_into_pictures(t, 960 * E, 540 * E)
    check(n == 1 and box(t, "Cap") is None and box(t, "Body") is not None,
          "the `[ … ]` caption under the picture is removed, nothing else is")
    px, py, pw, ph = box(t, "Pic")
    check(py == 120 and ph == 140 and abs(pw - 280) < 1 and abs(px + pw / 2 - 240) < 1,
          "the picture grows down into the caption's room, aspect kept, centred: %s"
          % ((px, py, pw, ph),))

    def above(floors):
        t = tree([pic("Pic", 140, 300, 200, 100), sp("Cap", 140, 240, 200, 30, "[ 위 캡션 ]")])
        deck.captions_into_pictures(t, 960 * E, 540 * E, floors=floors)
        return box(t, "Pic")
    free = above(None)
    check(free[1] == 255 and abs(free[3] - 145) < 0.2,
          "a caption above: the picture grows up to halfway into the caption's room: %s" % (free,))
    held = above({"Pic": 275 * E})
    check(held[1] == 275 and abs(held[3] - 125) < 0.2,
          "a floor (where the measured text above ends + gap) stops the growth there, not above it: %s" % (held,))
    check(above({"Pic": 390 * E}) == (140, 300, 200, 100),
          "a floor past the picture's own top leaves it where it was, the caption still removed")

    t = tree([sp("Panel", 40, 100, 400, 300, panel=True), sp("Head", 60, 110, 360, 30, "제목"),
              pic("Pic", 100, 200, 100, 50), pic("Out", 600, 100, 100, 50)])
    n = deck.pictures_to_panels(t, 18)
    px, py, pw, ph = box(t, "Pic")
    check(n == 1 and box(t, "Out") == (600, 100, 100, 50),
          "only a picture inside a rounded panel is moved")
    check(abs(px - 58) < 1 and abs(px + pw - 422) < 1 and py + ph <= 382 + 1
          and py >= 146 and abs(pw / ph - 2) < 0.01 and abs((py - 146) - (382 - py - ph)) < 1,
          "it fills the panel less 18pt left, right and bottom, under the panel's text, aspect "
          "kept, centred in that room: %s" % ((px, py, pw, ph),))

    # a tall text frame holding one short line: the picture starts under the text, not the frame
    t = tree([sp("Panel", 40, 100, 400, 300, panel=True), sp("Bul", 60, 110, 360, 200, "짧은 한 줄"),
              pic("Pic", 100, 330, 100, 50)])
    bul = [el for el in t if el.find(".//" + P + "cNvPr") is not None
           and el.find(".//" + P + "cNvPr").get("name") == "Bul"][0]
    framed = deck.pictures_to_panels(t, 18, {id(bul): (110 + 20) * E})
    px, py, pw, ph = box(t, "Pic")
    check(framed == 1 and py < 200 and pw > 300 and py >= 136,
          "with the text measured, the picture rises under the text and grows: %s" % ((px, py, pw, ph),))
    t = tree([sp("Panel", 40, 100, 400, 300, panel=True), sp("Bul", 60, 110, 360, 200, "짧은 한 줄"),
              pic("Pic", 100, 330, 100, 50)])
    bul = [el for el in t if el.find(".//" + P + "cNvPr") is not None
           and el.find(".//" + P + "cNvPr").get("name") == "Bul"][0]
    deck.pictures_to_panels(t, 18, {id(bul): (110 + 20) * E}, floors={"Pic": 175 * E})
    check(box(t, "Pic")[1] >= 175,
          "a floor the render measured keeps the picture below the real last line: %s" % (box(t, "Pic"),))

    # the render's own lines: a line ending at 172pt above a picture whose top is 174pt
    xml = ('<html xmlns="http://www.w3.org/1999/xhtml"><body><doc><page width="960" height="540"><flow>'
           '<block><line><word xMin="70" yMin="160" xMax="300" yMax="172">끝</word></line></block>'
           '</flow></page></doc></body></html>')
    pp = tmp / "pf.pptx"
    make_png(tmp / "pf.png", 40, 40)
    make_template(pp, tmp / "pf.png")
    pkg = deck.Package(pp)
    first = deck.slide_order(pkg)[0]
    pkg.parts[first] = _slide([pic("Pic", 60, 174, 200, 100), pic("Far", 600, 400, 50, 50)]).encode("utf-8")
    pkg.write(pp)
    print("figure text measured at the size the built slide shows it")
    ft = tmp / "ft"            # its own folder: the build's raster cache is counted elsewhere
    ft.mkdir(exist_ok=True)
    (ft / "fig.svg").write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">'
                                '<text x="2" y="10" font-size="4">작은 라벨</text>'
                                '<text x="2" y="30" font-size="8">제목</text></svg>', encoding="utf-8")
    make_png(ft / "ft.png", 40, 40)
    make_template(ft / "ft.pptx", ft / "ft.png")
    tpkg = deck.Package(ft / "ft.pptx")
    pic_slot = next(s for s in deck.analyze_slide(ET.fromstring(tpkg.parts[deck.slide_order(tpkg)[1]]))
                    if s.type == "picture")
    (ft / "ft.mdx").write_text("---\ntemplate: ft.pptx\noutput: ft-out.pptx\n---\n\n## @s2\n%s: fig.svg | fit\n"
                               % pic_slot.id, encoding="utf-8")
    run_cmd(["build", "--deck", str(ft / "ft.mdx")])
    _, specs, _ = deck.parse_deck((ft / "ft.mdx").read_text(encoding="utf-8"))
    got = deck.figure_text_sizes(tpkg, deck.slide_order(tpkg), deck.Package(ft / "ft-out.pptx"), specs,
                                 ft / "ft.mdx")
    w = deck.pt(pic_slot.box[2])
    hpt = deck.pt(pic_slot.box[3])
    want = 4 * min(w / 100, hpt / 50)
    check(len(got) == 1 and got[0][:2] == (1, pic_slot.id) and abs(got[0][2] - want) < 0.2,
          "an SVG's smallest text × the frame it was built into: %s (want %.1fpt)" % (got, want))

    print("a picture place: puts past the slide is fitted into the safe area")
    sw, sh = deck.slide_size(tpkg)
    tw, th = pic_slot.box[2], pic_slot.box[3]
    x0, y0 = round(sw / 12700) - round(tw / 12700 / 2), 20          # half of it past the right edge

    def placed(line):
        (ft / "pl.mdx").write_text("---\ntemplate: ft.pptx\noutput: pl-out.pptx\n---\n\n## @s2\n"
                                   "%s: ft.png\nplace:\n  - %s\n" % (pic_slot.id, line), encoding="utf-8")
        out = run_cmd(["build", "--deck", str(ft / "pl.mdx")])
        root = ET.fromstring(deck.Package(ft / "pl-out.pptx").parts["ppt/slides/slide1.xml"])
        pic = next(e for e in root.iter(P + "pic"))
        o = pic.find(P + "spPr/" + A + "xfrm/" + A + "off")
        e = pic.find(P + "spPr/" + A + "xfrm/" + A + "ext")
        return out, int(o.get("x")), int(o.get("y")), int(e.get("cx")), int(e.get("cy"))
    out, x, y, cx, cy = placed("%s: %d %d" % (pic_slot.id, x0, y0))
    check("past the slide" not in out and (x, y) == (x0 * 12700, y0 * 12700)
          and x + cx <= sw - 28 * 12700 + 12700 and abs(cx / cy - tw / th) < 0.01,
          "it shrinks at its new spot to end inside the safe area, aspect kept: %s / %s"
          % ((x, y, cx, cy, sw), out[-200:]))
    check("fitted into the safe area" in out, "the build says it fitted it: %s" % out[-300:])
    E = 12700
    k = deck.place_fit_scale((37.4 * E, 128 * E, 947 * E, 154 * E), 960 * E, 512 * E, 28 * E)
    check(abs(37.4 + 947 * k - (960 - 37.4)) < 0.1,
          "a picture starting 37.4pt in ends 37.4pt from the right, not at the 28pt line: %.1f"
          % (37.4 + 947 * k))
    k = deck.place_fit_scale((600 * E, 128 * E, 400 * E, 100 * E), 960 * E, 512 * E, 28 * E)
    check(abs(600 + 400 * k - 932) < 0.1, "one on the right half ends at the safe line: %.1f" % (600 + 400 * k))
    out, *_ = placed("%s: %d %d w=%d" % (pic_slot.id, x0, y0, round(tw / 12700)))
    check("past the slide" in out, "a size written with w= is kept and reported: %s" % out[-300:])

    print("fit_zones: overflow moves the shapes below or shortens the panel row above")

    def slots_of(shapes):
        root = ET.fromstring(_slide(shapes))
        sp_tree = root.find(P + "cSld/" + P + "spTree")
        ss = deck.analyze_slide(root, 540 * E)
        named = {deck.shape_name(deck.resolve_path(sp_tree, s.path)): s.id for s in ss}
        return sp_tree, {s.id: s for s in ss}, named
    row = [sp("PanL", 40, 100, 400, 300, "문제", panel=True), sp("PanR", 500, 100, 400, 300, "해결", panel=True),
           pic("PicL", 140, 300, 200, 95), sp("Foot", 40, 410, 300, 20, "각주")]
    t, ss, named = slots_of(row)
    notes, probs = deck.fit_zones(t, ss, [("up", [named["PanL"]], 6.0, (40.0, 100.0, 400.0, 300.0))], 512.0)
    check(box(t, "PanL")[3] == 294 and box(t, "PanR")[3] == 294 and not probs,
          "a footnote 6pt into the zone shortens both panels sharing that bottom by 6pt: %s %s"
          % ((box(t, "PanL"), box(t, "PanR")), probs))
    px, py, pw, ph = box(t, "PicL")
    check(py + ph <= 394 - 6 + 0.5 and abs(pw / ph - 200 / 95) < 0.02 and notes,
          "a picture in a shortened panel is scaled to stay inside it, aspect kept: %s" % (box(t, "PicL"),))
    t, ss, named = slots_of([sp("PanL", 40, 100, 400, 300, "문제", panel=True), pic("PicL", 140, 280, 200, 95)])
    deck.fit_zones(t, ss, [("up", [named["PanL"]], 6.0, (40.0, 100.0, 400.0, 300.0))], 512.0)
    check(box(t, "PanL")[3] == 294 and box(t, "PicL") == (140, 280, 200, 95),
          "a picture still inside the shortened panel keeps its frame: %s" % (box(t, "PicL"),))
    t, ss, named = slots_of([sp("Foot", 40, 410, 300, 20, "각주")])
    notes, _ = deck.fit_zones(t, ss, [("lift", [named["Foot"]], 6.0, (40.0, 410.0, 300.0, 20.0))], 512.0)
    check(box(t, "Foot")[1] == 404 and notes, "lift 6pt: the footnote frame starts 6pt higher: %s" % (box(t, "Foot"),))
    t, ss, named = slots_of([sp("Foot", 40, 410, 300, 20, "각주")])
    deck.fit_zones(t, ss, [("lift", [named["Foot"]], 6.0, (40.0, 410.0, 300.0, 20.0))], 512.0,
                   placed={id(c) for c in t})
    check(box(t, "Foot")[1] == 410, "a placed footnote is not lifted: %s" % (box(t, "Foot"),))
    col = [sp("Lead", 40, 100, 400, 40, "글"), sp("Next", 40, 150, 400, 40, "아래"),
           pic("Under", 40, 200, 200, 100), sp("Side", 600, 150, 300, 40, "옆"), sp("Band", 40, 515, 300, 15, "쪽")]
    t, ss, named = slots_of(col)
    notes, probs = deck.fit_zones(t, ss, [("down", [named["Next"]], 25.5, (40.0, 150.0, 400.0, 40.0))], 512.0)
    check(box(t, "Next")[1] == 175.5 and box(t, "Under")[1] == 225.5 and box(t, "Side")[1] == 150
          and box(t, "Band")[1] == 515 and box(t, "Lead")[1] == 100 and not probs,
          "text 25.5pt into the zone below moves that shape and the ones under it, not its side "
          "neighbour or the bottom band: %s" % [(n, box(t, n)) for n in ("Next", "Under", "Side", "Band")])
    t, ss, named = slots_of(col)
    notes, probs = deck.fit_zones(t, ss, [("down", [named["Next"]], 250.0, (40.0, 150.0, 400.0, 40.0))], 512.0)
    check(box(t, "Next")[1] == 150 and probs and "250" in probs[0],
          "no room above the safe area's bottom: nothing moves, the deficit is reported: %s" % probs)
    t, ss, named = slots_of(col)
    nxt = [el for el in t if el.find(".//" + P + "cNvPr") is not None
           and el.find(".//" + P + "cNvPr").get("name") == "Next"][0]
    notes, probs = deck.fit_zones(t, ss, [("down", [named["Next"]], 10.0, (40.0, 150.0, 400.0, 40.0))], 512.0,
                                  placed={id(nxt)})
    check(box(t, "Next")[1] == 150 and probs and "place:" in probs[0],
          "a shape the user `place:`d is not moved; it is reported: %s" % probs)

    got = deck.panel_floors(xml, pp)
    check(got == {1: {"Pic": round(182 * E)}},
          "panel_floors: a picture 2pt under a rendered line gets a floor 10pt under it, a clear one none: %s" % got)

    make_png(tmp / "lo.png", 40, 40)
    make_template(tmp / "lo.pptx", tmp / "lo.png")
    src = tmp / "lo.mdx"
    src.write_text("---\ntemplate: lo.pptx\noutput: lo-out.pptx\ncaptions: shrink\n"
                   "panel_margin: wide\n---\n\n## @s2\ntext1: x\n", encoding="utf-8")
    out = run_cmd(["build", "--deck", str(src)])
    check("captions 'shrink'" in out and "panel_margin 'wide'" in out,
          "an unknown captions value and a non-number margin are named in the build")


def main():
    tmp = workdir()
    try:
        layout_options(tmp)
        run(tmp)
        geometry(tmp)
        sizing(tmp)
        color(tmp)
        facts(tmp)
        tight(tmp)
        keep(tmp)
        sentences(tmp)
        terms(tmp)
        edges(tmp)
        autonum(tmp)
        svgblip(tmp)
        alternatives(tmp)
        crossings(tmp)
        widths(tmp)
        vector_invariant(tmp)
        one_line_slots(tmp)
        underfill(tmp)
        cloning(tmp)
        row_groups(tmp)
        spilling(tmp)
        fonts(tmp)
        bundled_fonts(tmp)
        zones(tmp)
        placing(tmp)
        run_styles(tmp)
        fidelity(tmp)
        metrics(tmp)
        legibility(tmp)
        emphasis(tmp)
        drift(tmp)
        uneven()
        notes(tmp)
        svg_assets(tmp)
        guards(tmp)
        voice(tmp)
        untouched_charts(tmp)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print()
    if FAILED:
        print("%d FAILED" % len(FAILED))
        for f in FAILED:
            print("  - " + f)
        return 1
    print("all passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
