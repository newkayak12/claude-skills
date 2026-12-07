#!/usr/bin/env python3
"""portfolio:resume-builder — resume-deck.mdx written into the user's own Word template, then PDF.

The source is resume-deck.mdx (designed in resume-skeleton.md); a workspace older than 2.14 calls
it resume.md, read when resume-deck.mdx is absent. Its format is the "resume.md" block below.

Stdlib only. Run from the workspace root; every subcommand prints one JSON object.

    resume.py catalog [--template template/resume.docx]
        the template's paragraph styles: id, name, how many paragraphs use it, a sample,
        and a suggested role (name | section | entry | bullet | body)
    resume.py build [--source resume-deck.mdx] [--out build/resume.docx]
        copies the template, drops its sample body, writes each resume.md line with the style
        its front matter maps to that role, copying the template's own paragraph and run format
        for that style (numbering included); `글감:` lines are dropped
    resume.py render [--docx build/resume.docx]
        LibreOffice (portfolio/scripts/office_render.py: soffice on PATH or DECK_RENDER_DOCKER) to PDF;
        reports the page count against the front matter's `pages:`; rewrites the page previews
        build/pages/resume-p-N.png (the old ones deleted first) and prints the final-check verdicts.
        Before calling anything submittable: `office_render.py final-check [--dir build]
        [--allow "Claude Code,Codex"] [--author NAME]`

resume.md:
    ---
    template: template/resume.docx
    pages: 2
    styles:
      name: Title
      section: Heading1
      entry: Heading2
      bullet: ListBullet
      body: Normal
    ---
    # 이름                       -> name
    contact line                 -> body
    ## 경력                      -> section
    ### 회사 · 기간 · 역할        -> entry
    - 한 일과 결과 **강조**       -> bullet
    {meta} 기술: Kotlin, Spring   -> meta (any role, named outright)
    글감: <id>                    -> dropped (cited for `manage claims`)

    A template that tells its lines apart by run format only (every paragraph Normal, as most hand-made
    resumes) is mapped with `samples:` instead of `styles:` — role: the opening text of the template
    paragraph whose look it takes (font, size, colour, spacing, list numbering, all copied):
    samples:
      name: 홍길동
      contact: Email
      section: 핵심역량
      company: 달빛상점
      meta: 기술
    `catalog` lists each distinct look once (`looks`: sample text, pt, bold, colour, list) to pick from.
    The template's photo (an anchored drawing) is kept on the first paragraph.
    Finish keys (no post-build script): `keep: section, entry` (roles kept with the next line),
    `spacing:` role: <before> <after> in pt, `look:` role: size <pt> color <RRGGBB> label <RRGGBB>,
    `title:`, `author:`, `photo_alt:`, `break:` sections on a new page, `photo:` a picture into the
    template photo's frame (cropped to fill). A `라벨: 값` line takes a
    two-format sample's label and value runs; URLs and mail addresses become links.
"""
import html
import json
import os
import re
import shutil
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))
import office_render  # noqa: E402  the renderer and the AI-trace check, shared with deck-builder

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
ROLES = ("name", "section", "entry", "bullet", "body")
PARA = re.compile(r"<w:p[ >].*?</w:p>", re.S)
STYLE_OF = re.compile(r'<w:pStyle w:val="([^"]+)"')


def fail(msg):
    raise SystemExit(json.dumps({"error": msg}, ensure_ascii=False))


def exposed(paths):
    """The paths git would carry: inside a work tree and not ignored. The user's real material
    (their template, resume.md, the built resume) never goes to git (user, 2026-10-30)."""
    import subprocess
    out = []
    for p in paths:
        d = Path(p).resolve().parent
        while not d.exists():
            d = d.parent
        inside = subprocess.run(["git", "-C", str(d), "rev-parse", "--is-inside-work-tree"],
                                capture_output=True, text=True)
        if inside.returncode != 0 or inside.stdout.strip() != "true":
            continue
        ignored = subprocess.run(["git", "-C", str(d), "check-ignore", "-q", str(Path(p).resolve())])
        if ignored.returncode != 0:
            out.append(str(p))
    return out


def guard(paths):
    bad = exposed(paths)
    if bad:
        fail("inside a git repository and not ignored: %s — your material never goes to git; "
             "add these to that repository's .gitignore or work outside it" % ", ".join(bad))


def front(text):
    """The front matter's `key: value` lines and its `styles:` block; the rest is the body."""
    m = re.match(r"---\n(.*?)\n---\n?", text, re.S)
    if not m:
        return {}, text
    meta, block = {}, None
    for line in m.group(1).split("\n"):
        kv = re.match(r"^(\s*)([A-Za-z_]+):\s*(.*)$", line)
        if not kv:
            continue
        indent, key, val = kv.groups()
        if indent and block is not None:
            meta[block][key] = val.strip()
        elif not val.strip():
            block = key
            meta[key] = {}
        else:
            block = None
            meta[key] = val.strip()
    return meta, text[m.end():]


def lines(body):
    """(role, text) per resume.md line; `글감:` lines and blanks are not written. `{role} text` names
    any role outright (contact, company, meta …), for lines the five markdown shapes do not tell apart."""
    out = []
    for raw in body.split("\n"):
        s = raw.strip()
        if not s or re.match(r"^(?:[-*]\s*)?글감\s*:", s):
            continue
        named = re.match(r"^\{([a-z][a-z0-9_-]*)\}\s*(.*)$", s)
        if named:
            out.append((named.group(1), named.group(2).strip()))
            continue
        for prefix, role in (("### ", "entry"), ("## ", "section"), ("# ", "name"), ("- ", "bullet"), ("* ", "bullet")):
            if s.startswith(prefix):
                out.append((role, s[len(prefix):].strip()))
                break
        else:
            out.append(("body", s))
    return out


def text_of(p):
    return "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", p))


def styles(zf):
    """Paragraph styles in styles.xml: id -> name."""
    xml = zf.read("word/styles.xml").decode("utf-8")
    out = {}
    for m in re.finditer(r'<w:style\b[^>]*w:type="paragraph"[^>]*>.*?</w:style>', xml, re.S):
        sid = re.search(r'w:styleId="([^"]+)"', m.group(0))
        name = re.search(r'<w:name w:val="([^"]+)"', m.group(0))
        if sid:
            out[sid.group(1)] = name.group(1) if name else sid.group(1)
    return out


def suggest(sid, name):
    n = (sid + " " + name).lower()
    if "title" in n:
        return "name"
    if re.search(r"heading ?1|제목 ?1", n):
        return "section"
    if re.search(r"heading ?2|제목 ?2", n):
        return "entry"
    if "list" in n or "bullet" in n or "목록" in n:
        return "bullet"
    if "normal" in n or "body" in n or "본문" in n:
        return "body"
    return None


def catalog(template):
    with zipfile.ZipFile(template) as zf:
        names = styles(zf)
        doc = zf.read("word/document.xml").decode("utf-8")
    used = {}
    for p in PARA.findall(doc):
        m = STYLE_OF.search(p)
        sid = m.group(1) if m else "Normal"
        u = used.setdefault(sid, {"count": 0, "sample": ""})
        u["count"] += 1
        if not u["sample"]:
            u["sample"] = text_of(p)[:40]
    rows = [{"id": sid, "name": names.get(sid, sid), **u, "role": suggest(sid, names.get(sid, sid))}
            for sid, u in used.items()]
    # a template that tells its lines apart by run format only (every paragraph Normal) is mapped by
    # `samples:`: each distinct look once, with the text that picks it
    looks, seen = [], set()
    for p in PARA.findall(doc):
        t = text_of(p).strip()
        if not t:
            continue
        rpr = first_rpr(p) or ""
        size = re.search(r'<w:sz w:val="(\d+)"', rpr)
        color = re.search(r'<w:color w:val="([0-9A-Fa-f]{6})"', rpr)
        look = (size.group(1) if size else None, "<w:b/>" in rpr or "<w:b " in rpr, color.group(1) if color else None,
                bool(re.search(r"<w:numPr>", p)))
        if look in seen:
            continue
        seen.add(look)
        looks.append({"sample": t[:30], "pt": int(look[0]) / 2 if look[0] else None, "bold": look[1],
                      "color": look[2], "list": look[3]})
    return {"template": str(template), "styles": rows, "looks": looks}


def first_rpr(p):
    """The run properties of the paragraph's first run that carries text."""
    for r in re.findall(r"<w:r[ >].*?</w:r>", p, re.S):
        if "<w:t" in r:
            m = re.search(r"<w:rPr>.*?</w:rPr>", r, re.S)
            return m.group(0) if m else None
    return None


def label_rpr(p):
    """A template line `라벨: 값` whose label and value are two run formats: (label rPr, value rPr), else None."""
    runs = [(("".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", r))), re.search(r"<w:rPr>.*?</w:rPr>", r, re.S))
            for r in re.findall(r"<w:r[ >].*?</w:r>", p, re.S) if "<w:t" in r]
    runs = [(t, m.group(0) if m else "") for t, m in runs if t]
    if len(runs) < 2:
        return None
    text = ""
    for i, (t, rpr) in enumerate(runs):
        text += t
        if re.search(r"[:：]\s*$", text) and i + 1 < len(runs) and runs[i + 1][1] != runs[0][1]:
            return runs[0][1], runs[i + 1][1]
    return None


def by_text(doc, prefix):
    """(pPr, rPr, label) of the first template paragraph whose text starts with `prefix`, or None."""
    for p in PARA.findall(doc):
        if text_of(p).strip().startswith(prefix):
            ppr = re.search(r"<w:pPr>.*?</w:pPr>", p, re.S)
            return (ppr.group(0) if ppr else "<w:pPr/>", first_rpr(p), label_rpr(p))
    return None


LINK = re.compile(r"(https?://[^\s·,]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)")


def text_runs(text, rpr, links):
    """Runs for `text` in `rpr`: **bold** parts bold; a URL or mail address a hyperlink (its target
    appended to `links` as (rId, url), written to the package rels by build)."""
    out = []
    for k, part in enumerate(re.split(r"\*\*(.+?)\*\*", text)):
        if not part:
            continue
        r = rpr or ""
        if k % 2:
            r = (r[:-len("</w:rPr>")] + "<w:b/></w:rPr>") if r else "<w:rPr><w:b/></w:rPr>"
        for j, bit in enumerate(LINK.split(part)):
            if not bit:
                continue
            run = '<w:r>%s<w:t xml:space="preserve">%s</w:t></w:r>'
            if j % 2 and links is not None:
                rid = "rIdResumeLink%d" % (len(links) + 1)
                links.append((rid, bit if bit.startswith("http") else "mailto:" + bit))
                lr = (r[:-len("</w:rPr>")] if r else "<w:rPr>") + '<w:u w:val="single"/></w:rPr>'
                out.append('<w:hyperlink r:id="%s">%s</w:hyperlink>' % (rid, run % (lr, escape(bit))))
            else:
                out.append(run % (r, escape(bit)))
    return "".join(out)


def para(style, text, ppr, rpr, label=None, links=None):
    """One paragraph in `style`, its pPr and rPr taken from the template's own sample when it has one;
    a `라벨: 값` line takes the sample's two formats when its sample has them."""
    if ppr is None:
        ppr = '<w:pPr><w:pStyle w:val="%s"/></w:pPr>' % style
    m = re.match(r"^([^:：]{1,12}[:：])(.*)$", text, re.S) if label else None
    if m:
        return "<w:p>%s%s%s</w:p>" % (ppr, text_runs(m.group(1), label[0], links), text_runs(m.group(2), label[1], links))
    return "<w:p>%s%s</w:p>" % (ppr, text_runs(text, rpr, links))


def page_break_before(ppr):
    """pPr that starts its paragraph on a new page (pageBreakBefore after pStyle/keepNext/keepLines)."""
    if "<w:pageBreakBefore/>" in ppr:
        return ppr
    m = list(re.finditer(r"<w:(pStyle [^>]*/|keepNext/|keepLines/)>", ppr))
    at = m[-1].end() if m else len("<w:pPr>")
    return ppr[:at] + "<w:pageBreakBefore/>" + ppr[at:]


def image_size(data):
    """(width, height) of PNG or JPEG bytes, else None."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if data[:2] == b"\xff\xd8":
        i = 2
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            mark, size = data[i + 1], int.from_bytes(data[i + 2:i + 4], "big")
            if 0xC0 <= mark <= 0xCF and mark not in (0xC4, 0xC8, 0xCC):
                return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
            i += 2 + size
    return None


def swap_photo(parts, rels_name, run, path):
    """The template photo's picture replaced by `path` (PNG or JPEG) in the same frame, cropped to
    fill it from the centre, never stretched. Returns the photo run to use in its place."""
    if not path.is_file():
        fail("photo: %s not found" % path)
    data = path.read_bytes()
    size = image_size(data)
    if not size:
        fail("photo: %s is not a PNG or JPEG" % path)
    rid = re.search(r'<a:blip\b[^>]*r:embed="([^"]+)"', run)
    ext = re.search(r'<wp:extent cx="(\d+)" cy="(\d+)"', run)
    if not rid or not ext:
        fail("photo: the template photo has no embedded picture or frame size")
    rels = parts[rels_name].decode("utf-8")
    rel = re.search(r'<Relationship\b[^>]*Id="%s"[^>]*/>' % re.escape(rid.group(1)), rels)
    target = re.search(r'Target="([^"]+)"', rel.group(0)).group(1)
    kind = "png" if data[:4] == b"\x89PNG" else "jpeg"
    new_target = re.sub(r"\.[A-Za-z]+$", ".png" if kind == "png" else ".jpeg", target)
    part = lambda t: t.lstrip("/") if t.startswith("/") else "word/" + t   # a rels target -> its part name
    parts.pop(part(target), None)
    parts[part(new_target)] = data
    parts[rels_name] = rels.replace(rel.group(0), rel.group(0).replace(target, new_target)).encode("utf-8")
    ct = parts["[Content_Types].xml"].decode("utf-8")
    if 'Extension="%s"' % new_target.rsplit(".", 1)[1] not in ct:
        ct = ct.replace("</Types>", '<Default Extension="%s" ContentType="image/%s"/></Types>' % (new_target.rsplit(".", 1)[1], kind))
        parts["[Content_Types].xml"] = ct.encode("utf-8")
    # crop to the frame's shape from the centre (srcRect in 1/1000 of a percent)
    fw, fh = int(ext.group(1)), int(ext.group(2))
    iw, ih = size
    crop = ""
    if iw * fh > ih * fw:      # wider than the frame: trim the sides
        cut = round((1 - (ih * fw) / (iw * fh)) / 2 * 100000)
        crop = '<a:srcRect l="%d" r="%d"/>' % (cut, cut)
    elif iw * fh < ih * fw:    # taller: trim top and bottom
        cut = round((1 - (iw * fh) / (ih * fw)) / 2 * 100000)
        crop = '<a:srcRect t="%d" b="%d"/>' % (cut, cut)
    new_run = re.sub(r"<a:srcRect\b[^>]*/>", "", run)
    return re.sub(r"(<a:blip\b[^>]*?(?:/>|>.*?</a:blip>))", lambda m: m.group(1) + crop, new_run, count=1, flags=re.S)


def restyle_rpr(rpr, size=None, color=None):
    """rPr with its size (pt) and colour replaced, each only when given."""
    r = rpr or "<w:rPr></w:rPr>"

    def put(r, tag, after_re):
        # schema order: the new element goes before the first element that must follow it
        m = re.search(after_re, r)
        at = m.start() if m else len(r) - len("</w:rPr>")
        return r[:at] + tag + r[at:]
    tail = r"<w:(highlight|u|effect|bdr|shd|fitText|vertAlign|rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b"
    if color:
        r = re.sub(r"<w:color\b[^>]*/>", "", r)
        r = put(r, '<w:color w:val="%s"/>' % color.upper(), r"<w:(spacing|w|kern|position|sz|szCs)\b|" + tail)
    if size:
        half = round(float(size) * 2)
        r = re.sub(r"<w:sz(?:Cs)?\b[^>]*/>", "", r)
        r = put(r, '<w:sz w:val="%d"/><w:szCs w:val="%d"/>' % (half, half), tail)
    return r


def tune(ppr, keep=False, before=None, after=None):
    """pPr with keepNext (a heading never ends a page) and spacing before/after (twips) set."""
    ppr = ppr if ppr and ppr != "<w:pPr/>" else "<w:pPr></w:pPr>"
    if keep and "<w:keepNext/>" not in ppr:
        st = re.search(r"<w:pStyle [^>]*/>", ppr)
        at = st.end() if st else len("<w:pPr>")
        ppr = ppr[:at] + "<w:keepNext/>" + ppr[at:]
    if before is None and after is None:
        return ppr
    sp = re.search(r"<w:spacing\b[^>]*/>", ppr)
    tag = sp.group(0) if sp else "<w:spacing/>"
    for k, v in (("before", before), ("after", after)):
        if v is None:
            continue
        tag = re.sub(r'\sw:%s="\d+"' % k, "", tag)
        tag = tag.replace("<w:spacing", '<w:spacing w:%s="%d"' % (k, v), 1)
    if sp:
        return ppr.replace(sp.group(0), tag, 1)
    # spacing sits after numPr/pBdr and before ind/jc in the schema order
    nxt = re.search(r"<w:(ind|contextualSpacing|mirrorIndents|suppressOverlap|jc|textDirection|textAlignment|"
                    r"textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b", ppr)
    at = nxt.start() if nxt else len(ppr) - len("</w:pPr>")
    return ppr[:at] + tag + ppr[at:]


def build(source, out):
    meta, body = front(source.read_text(encoding="utf-8"))
    template = Path(meta.get("template", "template/resume.docx"))
    if not template.is_file():
        fail("template not found: %s (the user's own .docx; no built-in look)" % template)
    guard([source, template, out])
    mapping = meta.get("styles") or {}
    by_sample = meta.get("samples") or {}
    with zipfile.ZipFile(template) as zf:
        known = styles(zf)
        doc = zf.read("word/document.xml").decode("utf-8")
        parts = {n: zf.read(n) for n in zf.namelist()}
    todo = lines(body)
    used_roles = {r for r, _ in todo}
    missing = sorted(r for r in used_roles if r not in mapping and r not in by_sample)
    unknown = ["%s: %s" % (r, s) for r, s in mapping.items() if r not in by_sample and s not in known]
    # samples: a role takes the exact look of a template paragraph picked by its opening text, so a
    # template whose lines differ by run format only (all Normal) is used as it is, not re-styled by hand
    from_text = {}
    for r, prefix in by_sample.items():
        got = by_text(doc, prefix)
        if got is None:
            unknown.append("%s: no template paragraph starts with %r (resume.py catalog lists the looks)" % (r, prefix))
        else:
            from_text[r] = got
    if missing or unknown:
        fail("map every role the resume uses to a template style (styles:) or sample paragraph (samples:) — "
             "missing %s, unknown %s" % (missing, unknown))
    # the template's own format per style: first paragraph using it gives pPr and its first run's rPr
    sample = {}
    for p in PARA.findall(doc):
        m = STYLE_OF.search(p)
        if m and m.group(1) not in sample:
            ppr = re.search(r"<w:pPr>.*?</w:pPr>", p, re.S)
            sample[m.group(1)] = (ppr.group(0) if ppr else None, first_rpr(p))
    b = re.search(r"(<w:body>)(.*)(</w:body>)", doc, re.S)
    sect = re.search(r"<w:sectPr\b.*?</w:sectPr>\s*$", b.group(2), re.S)
    # spacing: `role: <before> <after>` in pt overrides the template's; a heading (section, entry) is
    # kept with the line after it; the first line under a section starts with no space of its own
    spacing = {}
    for r, v in (meta.get("spacing") or {}).items():
        nums = re.findall(r"\d+(?:\.\d+)?", v)
        if len(nums) != 2:
            fail("spacing: %s: give two numbers in pt, before and after — got %r" % (r, v))
        spacing[r] = [round(float(n) * 20) for n in nums]
    keep = {k.strip() for k in meta.get("keep", "section, entry").split(",") if k.strip()}
    # look: `role: size 8 color 595959 label 000000` — the run size (pt) and colour a role takes over
    # its sample's, and a label colour for its `라벨: 값` lines (the value keeps `color`)
    looks = {}
    for r, v in (meta.get("look") or {}).items():
        words = v.split()
        kv = dict(zip(words[::2], words[1::2]))
        if (not kv or len(words) % 2 or set(kv) - {"size", "color", "label"}
                or any(not re.fullmatch(r"\d+(\.\d+)?" if k == "size" else r"[0-9A-Fa-f]{6}", x) for k, x in kv.items())):
            fail("look: %s: give size <pt>, color <RRGGBB>, label <RRGGBB> — got %r" % (r, v))
        looks[r] = kv
    # break: `경력, 사이드 프로젝트` — those sections start a new page
    breaks = {s.strip() for s in meta.get("break", "").split(",") if s.strip()}
    unused_breaks = set(breaks)
    # a kept heading holds the lines under it (설명·기술·역할) down to its first bullet, so a page
    # never ends between a project's head and its first bullet (seen 2026-11-17: a heading and its
    # 기술 line closed page 2 and the bullets went to page 3); a run that meets no bullet is left alone
    held = [r in keep for r, _ in todo]
    i = 0
    while i < len(todo):
        if not held[i]:
            i += 1
            continue
        j = i + 1
        while j < len(todo) and not held[j] and todo[j][0] != "bullet":
            j += 1
        if j < len(todo) and todo[j][0] == "bullet":
            for k in range(i + 1, j):
                held[k] = True
        i = max(j, i + 1)
    links, out_paras = [], []
    for i, (r, t) in enumerate(todo):
        ppr, rpr, label = from_text[r] if r in from_text else (*sample.get(mapping[r], (None, None)), None)
        if r in looks:
            rpr = restyle_rpr(rpr, looks[r].get("size"), looks[r].get("color"))
            if label or "label" in looks[r]:
                base = label or (rpr, rpr)
                label = (restyle_rpr(base[0], looks[r].get("size"), looks[r].get("label") or looks[r].get("color")),
                         restyle_rpr(base[1], looks[r].get("size"), looks[r].get("color")))
        if ppr is None:
            ppr = '<w:pPr><w:pStyle w:val="%s"/></w:pPr>' % mapping[r]
        before, after = spacing.get(r, (None, None))
        if i and todo[i - 1][0] == "section":
            before = 0
        ppr = tune(ppr, keep=held[i], before=before, after=after)
        if r == "section" and t.strip() in breaks:
            ppr = page_break_before(ppr)
            unused_breaks.discard(t.strip())
        out_paras.append(para(None, t, ppr, rpr, label, links))
    if unused_breaks:
        fail("break: no section line reads %s (the `##` lines of the resume)" % sorted(unused_breaks))
    new = "".join(out_paras)
    # the template's photo (an anchored <w:drawing> run) rides along on the first paragraph —
    # the user's resume carries a photo and the template is the only place its frame lives (user, 2026-11-09)
    pic = re.search(r"<w:r[ >](?:(?!</w:r>).)*?<w:drawing>.*?</w:drawing>.*?</w:r>", doc, re.S)
    if pic and new.startswith("<w:p>"):
        first = re.match(r"<w:p>(<w:pPr>.*?</w:pPr>)?", new, re.S)
        cut = first.end()
        new = new[:cut] + pic.group(0) + new[cut:]
    if meta.get("photo"):
        if not pic:
            fail("photo: the template has no photo (an anchored picture) to put %s into" % meta["photo"])
        new = new.replace(pic.group(0), swap_photo(parts, "word/_rels/document.xml.rels", pic.group(0), Path(meta["photo"])), 1)
    head = doc[:b.start(2)]
    if links and "xmlns:r=" not in head:
        head = head.replace("<w:document ", '<w:document xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ', 1)
    if meta.get("photo_alt"):
        new = re.sub(r'(<wp:docPr\b[^>]*?)\sdescr="[^"]*"', r"\1", new)
        new = re.sub(r"(<wp:docPr\b)", r'\1 descr="%s"' % escape(meta["photo_alt"], {'"': "&quot;"}), new)
    parts["word/document.xml"] = (head + new + (sect.group(0) if sect else "") + doc[b.end(2):]).encode("utf-8")
    rels_name = "word/_rels/document.xml.rels"
    if links:
        rels = parts.get(rels_name, b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                         b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>').decode("utf-8")
        rels = re.sub(r'<Relationship Id="rIdResumeLink\d+"[^>]*/>', "", rels)
        add = "".join('<Relationship Id="%s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" '
                      'Target="%s" TargetMode="External"/>' % (rid, escape(u, {'"': "&quot;"})) for rid, u in links)
        parts[rels_name] = rels.replace("</Relationships>", add + "</Relationships>").encode("utf-8")
    # document properties: the title and author the front matter names (never a tool's name)
    if "docProps/core.xml" in parts and (meta.get("title") or meta.get("author")):
        core = parts["docProps/core.xml"].decode("utf-8")
        for tag, val in (("dc:title", meta.get("title")), ("dc:creator", meta.get("author")), ("cp:lastModifiedBy", meta.get("author"))):
            if not val:
                continue
            el = "<%s>%s</%s>" % (tag, escape(val), tag)
            if re.search(r"<%s\b" % tag, core):
                core = re.sub(r"<%s\b[^>]*/>|<%s\b[^>]*>.*?</%s>" % (tag, tag, tag), el, core, count=1, flags=re.S)
            else:
                core = core.replace("</cp:coreProperties>", el + "</cp:coreProperties>")
        parts["docProps/core.xml"] = core.encode("utf-8")
    out.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for n, data in parts.items():
            z.writestr(n, data)
    held = [t for _, t in todo if "[확인 필요" in t]
    traces = office_render.ai_traces(out)   # the last check: every AI trace goes (alt text, properties, sentences)
    final = office_render.final_check([out])
    return {"docx": str(out), "paragraphs": len(todo), "template": str(template),
            "ai_traces": traces,
            "final_check": office_render.final_lines(final),
            # AI traces are in ai_traces.reported and final_check already; warnings holds the rest
            "warnings": ["unconfirmed line kept: %s" % t[:60] for t in held]}


def word_breaks(path):
    """Where Word last broke the pages of `path`: the text that opens each page after the first, from the
    `w:lastRenderedPageBreak` marks Word saves (whitespace dropped). [] when Word left none."""
    try:
        with zipfile.ZipFile(str(path)) as z:
            xml = z.read("word/document.xml").decode("utf-8")
    except (OSError, KeyError, zipfile.BadZipFile):
        return []
    out = []
    for m in re.finditer(r"<w:lastRenderedPageBreak/>", xml):
        t = "".join(re.findall(r"<w:t(?:\s[^>]*)?>([^<]*)</w:t>", xml[m.end():m.end() + 4000]))
        t = re.sub(r"\s+", "", html.unescape(t))[:10]
        if t:
            out.append(t)
    return out


def word_check(r, template, workdir):
    """The template converted with this renderer, its page breaks set against Word's. None when the template
    carries no Word page marks; else {word_breaks, matched, mismatch: [page, word, here]}."""
    want = word_breaks(template)
    if not want:
        return None
    d = Path(workdir) / ".word-check"
    d.mkdir(exist_ok=True)
    try:
        shutil.copyfile(str(template), str(d / "t.docx"))
        r.to_pdf(d.resolve(), "t.docx")
        text = r.text(d.resolve(), "t.pdf") if (d / "t.pdf").is_file() else None
    finally:
        shutil.rmtree(str(d), ignore_errors=True)
    if text is None:
        return None
    starts = [re.sub(r"\s+", "", p) for p in text.split("\f")[1:] if p.strip()]
    # a header repeats at the top of every page: the text all pages open with is not the page's own
    head = os.path.commonprefix(starts) if len(starts) > 1 else ""
    starts = [s[len(head):] for s in starts]
    mismatch = []
    for i, w in enumerate(want):
        here = starts[i] if i < len(starts) else ""
        if not here.startswith(w):
            mismatch.append({"page": i + 2, "word": w, "here": here[:10]})
    return {"word_breaks": len(want), "matched": len(want) - len(mismatch), "mismatch": mismatch}


def render(docx, pages=None, template=None):
    guard([docx, docx.with_suffix(".pdf")])
    r = office_render.Renderer()
    if not r.available:
        fail("no renderer: " + office_render.NO_RENDERER)
    log = r.to_pdf(docx.parent.resolve(), docx.name)
    pdf = docx.with_suffix(".pdf")
    if not pdf.is_file():
        fail("the renderer did not produce a PDF: %s" % log)
    count = len(re.findall(rb"/Type\s*/Page\b", pdf.read_bytes()))
    out = {"pdf": str(pdf), "pages": count, "renderer": r.describe()}
    # previews are always regenerated, so a page PNG never outlives the PDF it came from
    shots = r.previews(docx.parent.resolve(), pdf.name, dpi=80, prefix="resume-p")
    out["previews"] = [str(s) for s in shots]
    if not shots:
        out["previews_note"] = "no page previews: pdftoppm is not available"
    out["final_check"] = office_render.final_lines(office_render.final_check([docx, pdf]))
    out["warnings"] = []
    box = r.bbox(docx.parent.resolve(), pdf.name)
    if box:
        # a word alone on a line, a number torn from its unit, footnote marks typed two ways
        out["wraps"] = ["page %d %s: %s" % h for h in office_render.wraps(box)]
    if template and Path(template).is_file():
        # the template was laid out by Word: where this renderer breaks its pages elsewhere, its page
        # count is not Word's either
        wc = word_check(r, Path(template), docx.parent.resolve())
        if wc is not None:
            out["word_check"] = wc
            for m in wc["mismatch"]:
                out["warnings"].append("this renderer breaks the template's page %d where Word does not (Word opens "
                                       "it with '%s', here '%s'): page counts here may differ from Word's"
                                       % (m["page"], m["word"], m["here"]))
    if pages and count > int(pages):
        out["warnings"].append("%d pages, over the budget of %s" % (count, pages))
        over = overflow_lines(r, pdf, int(pages))
        if over is not None:
            # how much to cut, so the cut is sized before anything is shortened (text first, never the type)
            out["over_lines"] = over
            out["warnings"].append("%d text lines past page %s: shorten the text by that much, never the type size"
                                   % (over, pages))
        tails = tails_of(box) if box else []
        if tails:
            # one line saved per paragraph: cut this many characters from it (fewest first)
            out["short_tails"] = tails
    if not out["warnings"]:
        del out["warnings"]
    return out


def overflow_lines(r, pdf, budget):
    """Non-empty text lines on the pages past the budget (the renderer's pdftotext, else PyMuPDF), or None
    when neither is there."""
    text = r.text(pdf.parent.resolve(), pdf.name)
    if text is None:
        return None
    return sum(1 for page in text.split("\f")[budget:] for line in page.split("\n") if line.strip())


def tails_of(xml_text, limit=10):
    """Short last lines of paragraphs, from the line boxes of the render (office_render.bbox_pages). A tail is
    the last line of a block of 2+ lines whose previous line reaches the page's text-column right edge (within
    5% of the column) and whose own width is at most 30% of the column; a heading has no previous line in its
    block, so it is out. Ranked by width, narrowest first: cutting that much from the paragraph saves a line.
    Each entry: page, chars, width_pt, text, after (the previous line's opening words)."""
    found = []
    for n, (pw, ph, blocks) in enumerate(office_render.bbox_pages(xml_text), 1):
        boxes = [b for lines in blocks for b, _ in lines]
        if not boxes:
            continue
        left, right = min(b[0] for b in boxes), max(b[2] for b in boxes)
        col = right - left
        for lines in blocks:
            if len(lines) < 2:
                continue
            (pb, prev), (b, text) = lines[-2], lines[-1]
            if right - pb[2] <= 0.05 * col and b[2] - b[0] <= 0.3 * col:
                found.append({"page": n, "chars": len(text.strip()), "width_pt": round(b[2] - b[0], 1),
                              "text": text.strip(), "after": " ".join(prev.split()[:4])})
    return sorted(found, key=lambda f: (f["width_pt"], f["page"]))[:limit]


def default_source():
    """resume-deck.mdx (the build source beside resume-skeleton.md); resume.md in a workspace older than 2.14."""
    new = Path("resume-deck.mdx")
    return new if new.is_file() or not Path("resume.md").is_file() else Path("resume.md")


def main(argv):
    args = {argv[i][2:]: argv[i + 1] for i in range(1, len(argv) - 1, 2) if argv[i].startswith("--")}
    cmd = argv[0] if argv else ""
    if cmd == "catalog":
        t = Path(args.get("template", "template/resume.docx"))
        guard([t])
        return catalog(t)
    if cmd == "build":
        return build(Path(args["source"]) if "source" in args else default_source(), Path(args.get("out", "build/resume.docx")))
    if cmd == "render":
        src = Path(args["source"]) if "source" in args else default_source()
        meta = front(src.read_text(encoding="utf-8"))[0] if src.is_file() else {}
        return render(Path(args.get("docx", "build/resume.docx")), meta.get("pages"), meta.get("template"))
    fail("usage: resume.py catalog | build | render")


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1:]), ensure_ascii=False))
