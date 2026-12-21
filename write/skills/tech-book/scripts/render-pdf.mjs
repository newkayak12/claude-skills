#!/usr/bin/env node
// render-pdf — tech-book stage 7: tmp/books/<slug>/final/NN.md → book.html → book.pdf, typeset in the
// NanumGothic fonts bundled with this skill (assets/fonts, SIL OFL 1.1). Prints with a Chrome-family browser;
// no npm dependency. The markdown converter covers only what references/house-style.md emits.
//
// Usage:  node render-pdf.mjs <book-dir>
// Exit 0 → book.pdf written · 1 → no browser / print failed (book.html kept) · 2 → usage or no chapters
//      · 3 → book.pdf written but partial: a toc chapter has no final/ file, a referenced image is missing,
//        an image is not on its own line (it prints as a link), a chapter or a diagram IR `final/fig-*.json` still contains `[확인 필요`,
//        a footnote ref `[^id]` has no `[^id]:` definition, a footnote definition is never referenced, or a chapter
//        leaks the pipeline (`artifacts/`, `rebuild-end-state.sh`, a relative `tmp/`, a lab/run id `<slug>-chNN-<role>-rK`; code blocks included).
// Footnotes: `[^id]` prints as a numbered mark (first-reference order per chapter); the chapter's notes print
// as one numbered list at its end (Chrome print has no page-bottom footnotes).
// CHROME=<path> uses that browser only (no search).

import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename, delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

const SKILL = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = join(SKILL, 'assets', 'fonts');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// inlineImages collects the src of every `![a](p)` outside a code span: one that reaches inline() prints as a link.
// fn is a chapter's footnote state (newFn()): without it `[^id]` stays literal text.
export function inline(s, inlineImages = [], fn = null) {
  return s
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return `<code>${esc(part.slice(1, -1))}</code>`;
      for (const m of part.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) inlineImages.push(m[1]);
      let h = esc(part);
      if (fn)
        h = h.replace(/\[\^([^\]\s]+)\](?!:)/g, (_, id) => {
          let n = fn.order.indexOf(id) + 1;
          if (!n) n = fn.order.push(id);
          return `<sup class="fnref"><a href="#${fn.prefix}fn-${id}">${n}</a></sup>`;
        });
      return h
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
    })
    .join('');
}

// One chapter's footnotes: order = ids in first-reference order, defs = id → definition text.
// Ids are html-escaped (as inline() sees them); prefix scopes element ids per chapter (`c2-`).
export const newFn = (scope = '') => ({ order: [], defs: new Map(), prefix: scope ? `c${scope}-` : '' });
const FNDEF = /^\[\^([^\]\s]+)\]:\s*(.*)$/;

function notesHtml(fn, inlineImages) {
  if (!fn.order.length) return '';
  const items = fn.order.map((id) => `<li id="${fn.prefix}fn-${id}">${fn.defs.has(id) ? inline(fn.defs.get(id), inlineImages) : '—'}</li>`);
  return `<ol class="footnotes">\n${items.join('\n')}\n</ol>`;
}

// Refs without a definition and definitions never referenced (ids as written).
const fnProblems = (fn) => ({
  undef: fn.order.filter((id) => !fn.defs.has(id)),
  unused: [...fn.defs.keys()].filter((id) => !fn.order.includes(id)),
});

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const LIST = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

function list(items, inlineImages, fn) {
  // items: [{indent, ordered, text}] — one nesting level, as house-style allows
  const tag = items[0].ordered ? 'ol' : 'ul';
  const base = items[0].indent;
  let out = `<${tag}>`;
  for (let i = 0; i < items.length; i++) {
    out += `<li>${inline(items[i].text, inlineImages, fn)}`;
    const sub = [];
    while (i + 1 < items.length && items[i + 1].indent > base) sub.push(items[++i]);
    if (sub.length) out += list(sub, inlineImages, fn);
    out += '</li>';
  }
  return out + `</${tag}>`;
}

const IMAGE = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;

// The leading `그림|표|코드|예제 N-M` of a caption becomes a coloured label (one colour per kind, see css).
const LABEL_KIND = { 그림: 'fig', 표: 'tbl', 코드: 'code', 예제: 'ex' };
export const labelCaption = (html) => html.replace(/^(그림|표|코드|예제) (\d+-\d+)/, (m, k) => `<span class="label label-${LABEL_KIND[k]}">${m}</span>`);

// Box class from the first bold token of a blockquote: 노트 note · 주의 warn · 팁 tip · 실습 환경 lab · 정리/정의 key ·
// `…에서는` (the MySQL에서는 / Postgres에서는 anchor) anchor. Anything else: no class (default box).
export function boxClass(firstLine) {
  const tok = (firstLine.match(/^\*\*(.+?)\*\*/)?.[1] || '').replace(/[:：]\s*$/, '').trim();
  if (/^노트/.test(tok)) return 'note';
  if (/^주의/.test(tok)) return 'warn';
  if (/^팁/.test(tok)) return 'tip';
  if (/^실습 환경/.test(tok)) return 'lab';
  if (/^(정리|정의)/.test(tok)) return 'key';
  if (/에서는$/.test(tok)) return 'anchor';
  return '';
}

// Wide output. Text column = 182 − 2×18 = 146 mm = 413.8 pt; pre padding 4 mm a side leaves 138 mm = 391.2 pt.
// NanumGothicCoding is half-width 0.5 em, so at the 9.5 pt code font a column is 4.75 pt: 391.2 / 4.75 = 82 columns
// (Hangul and other full-width = 2 columns). A pre with a longer line gets class `wide`: 7.5 pt (the floor), wraps.
export const PRE_COLS = 82;
export const displayWidth = (s) => [...s].reduce((w, ch) => w + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);
export const isWide = (lines) => lines.some((l) => displayWidth(l) > PRE_COLS);

// baseDir: where image paths resolve (final/). missingImages collects referenced images that do not exist;
// inlineImages collects images not on their own line (IMAGE did not match, so they print as links).
// headings collects {id, level, html} of each chapter `# ` and `## N.M ` / `### N.M ` heading (the contents page); they get ids.
// scope (chapter ordinal) prefixes section ids (`c2-sec-1-1`) so two chapters' N.M never collide; blockquote
// headings get no id and never enter headings.
// fn: the chapter's footnote state; the blockquote recursion shares it. Without it (a top-level call) this call
// owns one and appends the chapter's notes list; buildHtml passes its own so it can read the problems.
export function mdToHtml(md, baseDir = '.', missingImages = [], inlineImages = [], headings = [], scope = '', noIds = false, fn = null) {
  const owns = !fn;
  if (owns) fn = newFn(scope);
  const inl = (t) => inline(t, inlineImages, fn);
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (IMAGE.test(line)) {
      const [, alt, src] = line.match(IMAGE);
      const file = resolve(baseDir, src);
      if (!existsSync(file)) missingImages.push(src);
      // the `그림 N-M` caption paragraph below goes inside the figure, so a page break cannot split them
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === '') j++;
      const cap = [];
      if (/^그림 \d+-\d+/.test(lines[j] || ''))
        for (; j < lines.length && lines[j].trim() !== '' && !/^(```|~~~|#{1,6}\s|>|\s*\|)/.test(lines[j]) && !LIST.test(lines[j]) && !IMAGE.test(lines[j]); j++)
          cap.push(lines[j].trim());
      const figcaption = cap.length ? `<figcaption class="caption">${labelCaption(inl(cap.join(' ')))}</figcaption>` : '';
      out.push(`<figure><img src="${pathToFileURL(file).href}" alt="${esc(alt)}">${figcaption}</figure>`);
      i = cap.length ? j : i + 1;
    } else if (/^(```|~~~)/.test(line)) {
      const close = line[0].repeat(3); // closes only on its own fence char: a ``` line inside ~~~ stays code
      const body = [];
      for (i++; i < lines.length && !lines[i].startsWith(close); i++) body.push(lines[i]);
      i++;
      out.push(`<pre${isWide(body) ? ' class="wide"' : ''}><code>${esc(body.join('\n'))}</code></pre>`);
    } else if (/^#{1,6}\s/.test(line)) {
      const [, hashes, text] = line.match(/^(#{1,6})\s+(.*)$/);
      const level = hashes.length;
      const plain = text.trim();
      const sec = (level === 2 || level === 3) && plain.match(/^(\d+)\.(\d+)\s/);
      const ch = level === 1 && plain.match(/^(\d+)장/);
      const secId = sec ? `${scope ? `c${scope}-` : ''}sec-${sec[1]}-${sec[2]}` : '';
      const id = noIds ? '' : secId || (level === 1 ? (ch ? `ch-${ch[1]}` : `ch-x${headings.length + 1}`) : '');
      if (id) headings.push({ id, level: level === 1 ? 1 : 2, html: inl(plain) });
      out.push(`<h${level}${id ? ` id="${id}"` : ''}>${inl(plain)}</h${level}>`);
      i++;
    } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] || '')) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inl(c)}</th>`).join('')}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inl(c)}</td>`).join('')}</tr>`).join('') +
          '</tbody></table>',
      );
    } else if (/^>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^>/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ''));
      // house-style boxes are one item per line (MySQL에서는 / Postgres에서는 / 깨지는 지점) — keep the lines apart
      const bc = boxClass(body[0] || '');
      out.push(`<blockquote${bc ? ` class="${bc}"` : ''}>${mdToHtml(body.join('\n\n'), baseDir, missingImages, inlineImages, [], scope, true, fn)}</blockquote>`);
    } else if (LIST.test(line)) {
      const items = [];
      for (; i < lines.length && LIST.test(lines[i]); i++) {
        const [, ws, marker, text] = lines[i].match(LIST);
        items.push({ indent: ws.length, ordered: /\d/.test(marker), text });
      }
      out.push(list(items, inlineImages, fn));
    } else if (line.trim() === '') {
      i++;
    } else if (FNDEF.test(line)) {
      const [, id, text] = line.match(FNDEF);
      fn.defs.set(esc(id), text.trim());
      i++;
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() !== '' && !/^(```|~~~|#{1,6}\s|>|\s*\|)/.test(lines[i]) && !LIST.test(lines[i]) && !IMAGE.test(lines[i]) && !FNDEF.test(lines[i]); i++)
        para.push(lines[i].trim());
      const text = para.join(' ');
      out.push(/^(그림|표|코드|예제) \d+-\d+/.test(text) ? `<p class="caption">${labelCaption(inl(text))}</p>` : `<p>${inl(text)}</p>`);
    }
  }
  if (owns) out.push(notesHtml(fn, inlineImages));
  return out.filter(Boolean).join('\n');
}

// Chapter order comes from toc.md (`## N장`); without a toc, final/*.md sorted by name.
export function chapterFiles(bookDir) {
  const finalDir = join(bookDir, 'final');
  const have = existsSync(finalDir) ? readdirSync(finalDir).filter((f) => /\.md$/.test(f)).sort() : [];
  const tocPath = join(bookDir, 'toc.md');
  if (!existsSync(tocPath)) return { files: have.map((f) => join(finalDir, f)), missing: [] };
  const nums = [...readFileSync(tocPath, 'utf8').matchAll(/^##\s*(\d+)장/gm)].map((m) => Number(m[1]));
  const files = [];
  const missing = [];
  for (const n of nums) {
    const f = have.find((name) => Number(name.match(/^(\d+)/)?.[1]) === n);
    if (f) files.push(join(finalDir, f));
    else missing.push(n);
  }
  return { files, missing };
}

// footnoteIssues collects {chapter (0-based index), undef, unused} per chapter with a ref without definition or an unused definition.
export function buildHtml(title, chaptersMd, baseDir = '.', missingImages = [], inlineImages = [], footnoteIssues = []) {
  const font = (file) => pathToFileURL(join(FONTS, file)).href;
  const css = `
@font-face { font-family: 'NanumGothic'; font-weight: 400; src: url('${font('NanumGothic-Regular.ttf')}'); }
@font-face { font-family: 'NanumGothic'; font-weight: 700; src: url('${font('NanumGothic-Bold.ttf')}'); }
@font-face { font-family: 'NanumGothicCoding'; src: url('${font('NanumGothicCoding-Regular.ttf')}'); }
@page { size: 182mm 257mm; margin: 22mm 18mm 24mm; @bottom-center { content: counter(page); font: 9pt 'NanumGothic'; } }
html { font-family: 'NanumGothic', sans-serif; font-size: 10.5pt; line-height: 1.7; color: #1a1a1a; word-break: keep-all; }
h1 { font-size: 22pt; line-height: 1.3; margin: 0 0 14mm; }
h2 { font-size: 15pt; margin: 9mm 0 3mm; break-after: avoid; }
h3 { font-size: 12pt; margin: 6mm 0 2mm; break-after: avoid; }
p { margin: 0 0 3mm; }
.caption { font-size: 9pt; font-weight: 700; color: #444; margin: 4mm 0 1.5mm; break-after: avoid; }
.label { font-weight: 700; } .label-fig { color: #1f5fa8; } .label-tbl { color: #1f7a4d; } .label-code { color: #b4531a; } .label-ex { color: #7b3fb0; }
.chapter { break-before: page; }
.cover { height: 200mm; display: flex; align-items: center; } .cover h1 { font-size: 28pt; }
.chcover { page: chcover; }
.chcover-in { height: 200mm; display: flex; flex-direction: column; justify-content: center; }
.chcover .ch-no { font-size: 16pt; font-weight: 700; color: #1f5fa8; margin-bottom: 4mm; }
.chcover h1 { font-size: 26pt; margin: 0 0 12mm; }
.chcover .ch-secs { font-size: 10.5pt; line-height: 1.9; border-top: 0.4mm solid #999; padding-top: 5mm; }
code, pre { font-family: 'NanumGothicCoding', monospace; font-size: 9.5pt; }
code { background: #f2f2f2; padding: 0 1mm; border-radius: 1mm; }
pre { background: #f6f6f6; border: 0.3mm solid #ddd; padding: 3mm 4mm; line-height: 1.5; white-space: pre-wrap; break-inside: avoid; }
pre.wide { font-size: 7.5pt; white-space: pre-wrap; overflow-wrap: anywhere; padding: 3mm 2mm; }
pre code { background: none; padding: 0; }
blockquote { margin: 4mm 0; padding: 3mm 4mm; border-left: 1mm solid #3d6fb4; background: #f3f6fb; break-inside: avoid; }
blockquote.note { border-left-color: #2b7bb9; background: #eef6fc; }
blockquote.warn { border-left-color: #c0392b; background: #fdf0ee; }
blockquote.tip { border-left-color: #2e8b57; background: #eef8f1; }
blockquote.lab { border-left-color: #6b6b6b; background: #f4f4f4; }
blockquote.key { border-left-color: #b8860b; background: #fcf7e8; }
blockquote.anchor { border-left-color: #3d6fb4; background: #f3f6fb; }
blockquote p { margin: 0 0 1.5mm; } blockquote p:last-child { margin: 0; }
table { border-collapse: collapse; width: 100%; margin: 3mm 0 5mm; font-size: 9.5pt; break-inside: avoid; }
th, td { border: 0.3mm solid #ccc; padding: 1.5mm 2.5mm; text-align: left; vertical-align: top; }
th { background: #eef0f3; }
ul, ol { margin: 0 0 3mm; padding-left: 6mm; } li { margin: 0.5mm 0; }
figure { margin: 4mm 0 0; text-align: center; break-inside: avoid; } img { max-width: 100%; max-height: 126mm; } /* 60 % of the 211 mm text area (257 − 22 − 24) */
figcaption.caption { text-align: left; }
a { color: inherit; text-decoration: none; }
nav.toc { break-before: page; break-after: page; }
nav.toc h2 { margin-top: 0; }
nav.toc .toc-ch { font-weight: 700; margin: 3mm 0 1mm; }
nav.toc .toc-sec { margin: 0.5mm 0 0.5mm 7mm; }
sup.fnref { font-size: 7.5pt; line-height: 0; }
ol.footnotes { font-size: 9pt; line-height: 1.5; margin: 8mm 0 0; padding-top: 3mm; border-top: 0.3mm solid #999; }`;
  const cssStr = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ');
  const plainTitle = (md) => (md.match(/^#\s+(.+)$/m)?.[1] || '').replace(/[`*]/g, '').trim();
  // Header text is cut to HEAD_COLS display columns with an ellipsis so a long title cannot run into the other side.
  const HEAD_COLS = 44;
  const clip = (s) => {
    if (displayWidth(s) <= HEAD_COLS) return s;
    let out = '';
    for (const ch of s) { if (displayWidth(out + ch) > HEAD_COLS - 1) break; out += ch; }
    return out.trimEnd() + '…';
  };
  // Running header: one named @page chN per chapter (Chrome has no string-set, so the text is literal). Book cover,
  // contents and chapter cover pages use no chN page, so they carry no header; the page number stays bottom centre.
  const pageRules = chaptersMd
    .map((md, k) => `@page ch${k + 1} { @top-left { content: "${cssStr(clip(title))}"; font: 8pt 'NanumGothic'; color: #666; white-space: nowrap; } @top-right { content: "${cssStr(clip(plainTitle(md)))}"; font: 8pt 'NanumGothic'; color: #666; white-space: nowrap; } }\n.body-ch${k + 1} { page: ch${k + 1}; }`)
    .join('\n');
  const headings = [];
  const body = chaptersMd
    .map((md, k) => {
      const fn = newFn(String(k + 1));
      const h0 = headings.length;
      const html = mdToHtml(md, baseDir, missingImages, inlineImages, headings, String(k + 1), false, fn);
      const { undef, unused } = fnProblems(fn);
      if (undef.length || unused.length) footnoteIssues.push({ chapter: k, undef, unused });
      const notes = `${fn.order.length ? '\n' : ''}${notesHtml(fn, inlineImages)}`;
      // The chapter's own page: `N장`, title and its N.M list; the body starts on the next page.
      const m = html.match(/^<h1( id="[^"]*")?>([^]*?)<\/h1>\n?/);
      if (!m) return `<section class="chapter">\n<div class="body-ch${k + 1}">\n${html}${notes}\n</div>\n</section>`;
      const num = m[2].match(/^(\d+장)\s*([^]*)$/);
      const secs = headings.slice(h0).filter((h) => h.level === 2).map((h) => `<div class="ch-sec"><a href="#${h.id}">${h.html}</a></div>`).join('\n');
      const cover = `<div class="chcover"><div class="chcover-in">${num ? `<div class="ch-no">${num[1]}</div>` : ''}<h1${m[1] || ''}>${num ? num[2] : m[2]}</h1>${secs ? `\n<div class="ch-secs">\n${secs}\n</div>` : ''}</div></div>`;
      const rest = (html.slice(m[0].length) + notes).trim();
      return `<section class="chapter">\n${cover}${rest ? `\n<div class="body-ch${k + 1}">\n${rest}\n</div>` : ''}\n</section>`;
    })
    .join('\n');
  const toc = headings.length
    ? `<nav class="toc">\n<h2>목차</h2>\n${headings.map((h) => `<div class="toc-${h.level === 1 ? 'ch' : 'sec'}"><a href="#${h.id}">${h.html}</a></div>`).join('\n')}\n</nav>\n`
    : '';
  return `<!doctype html>\n<html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}\n${pageRules}</style></head>\n<body>\n<section class="cover"><h1>${esc(title)}</h1></section>\n${toc}${body}\n</body></html>\n`;
}

function findIn(dir, names, depth) {
  if (depth < 0 || !existsSync(dir)) return null;
  for (const e of readdirSync(dir).sort().reverse()) {
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isFile() && names.includes(e)) return p;
    if (st.isDirectory()) { const hit = findIn(p, names, depth - 1); if (hit) return hit; }
  }
  return null;
}

// CHROME set → that path only. Otherwise: macOS app bundles, PATH, then Playwright's browser cache.
export function findBrowser(env = process.env) {
  if (env.CHROME) return existsSync(env.CHROME) ? env.CHROME : null;
  const home = homedir();
  const apps = ['Google Chrome.app/Contents/MacOS/Google Chrome', 'Chromium.app/Contents/MacOS/Chromium', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  for (const root of ['/Applications', join(home, 'Applications')])
    for (const a of apps) if (existsSync(join(root, a))) return join(root, a);
  for (const dir of (env.PATH || '').split(delimiter))
    for (const n of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'])
      if (dir && existsSync(join(dir, n))) return join(dir, n);
  for (const cache of [join(home, '.cache', 'ms-playwright'), join(home, 'Library', 'Caches', 'ms-playwright')]) {
    const hit = findIn(cache, ['headless_shell', 'chrome-headless-shell', 'chrome', 'Chromium'], 4);
    if (hit) return hit;
  }
  return null;
}

// pipelineLeaks(md) → [[pattern, count], …]: build-pipeline names that must never reach a reader (code blocks included).
// A lab/run id is `<slug>-chNN-<anything>-rK` (any role), or `<slug>-chNN-<known role>` without a run number; a footnote id
// like `refman-ch08-locks` or a reader container `shop-ch03-db` has neither, so it is not flagged. Absolute `/tmp/…` is a reader path.
const LEAKS = [
  ['artifacts/', /(?<![A-Za-z0-9_-])artifacts\//g],
  ['rebuild-end-state.sh', /rebuild-end-state\.sh/g],
  ['tmp/', /(?<![\w/])tmp\//g],
  ['lab id', /(?<![A-Za-z0-9])[a-z0-9]+(?:-[a-z0-9]+)*-ch\d{2}-(?:(?:fact|reader|reviser|closure|6b)(?![a-z0-9])|[a-z0-9]+(?:-[a-z0-9]+)*?-r\d+(?![a-z0-9]))/g],
];
export const pipelineLeaks = (md) => LEAKS.map(([name, re]) => [name, (md.match(re) || []).length]).filter(([, n]) => n > 0);

export function render(bookDir, env = process.env) {
  const dir = resolve(bookDir);
  const { files, missing } = chapterFiles(dir);
  if (files.length === 0) return { code: 2, msg: `no chapters in ${join(dir, 'final')}` };
  const brief = join(dir, 'brief.md');
  const title = (existsSync(brief) && readFileSync(brief, 'utf8').match(/^#\s+(.+)$/m)?.[1].trim()) || basename(dir);
  const html = join(dir, 'book.html');
  const missingImages = [];
  const inlineImages = [];
  const footnoteIssues = [];
  const mds = files.map((f) => readFileSync(f, 'utf8'));
  const unverified = files.map((f, k) => [basename(f), mds[k].split('[확인 필요').length - 1]).filter(([, n]) => n > 0);
  const finalDir = join(dir, 'final');
  for (const f of existsSync(finalDir) ? readdirSync(finalDir).filter((f) => /^fig-.*\.json$/.test(f)).sort() : []) {
    const n = readFileSync(join(finalDir, f), 'utf8').split('[확인 필요').length - 1;
    if (n > 0) unverified.push([f, n]);
  }
  writeFileSync(html, buildHtml(title, mds, join(dir, 'final'), missingImages, inlineImages, footnoteIssues));
  const fnWarn = footnoteIssues
    .map(({ chapter, undef, unused }) => {
      const f = basename(files[chapter]);
      return (undef.length ? `\nfootnote reference without definition in ${f}: ${undef.join(', ')}` : '') +
        (unused.length ? `\nfootnote definition never referenced in ${f}: ${unused.join(', ')}` : '');
    })
    .join('');
  const leaks = files.flatMap((f, k) => pipelineLeaks(mds[k]).map(([p, n]) => `${basename(f)}: ${p} ×${n}`));
  const warn = fnWarn +
    (leaks.length ? `\npipeline leak in final/: ${leaks.join(', ')} (the build pipeline's paths and lab ids are not reader text; the appendix holds reader commands only)` : '') +
    (unverified.length ? `\nunverified in final/: ${unverified.map(([f, n]) => `${f} ×${n}`).join(', ')} (each [확인 필요] must be resolved or moved to status-NN.md)` : '') +
    (missing.length ? `\nmissing final/ for chapters: ${missing.join(', ')}` : '') +
    (missingImages.length ? `\nmissing images: ${missingImages.join(', ')}` : '') +
    (inlineImages.length ? `\nimages not on their own line (print as links): ${inlineImages.join(', ')}` : '');
  const browser = findBrowser(env);
  if (!browser)
    return { code: 1, msg: `no Chrome-family browser found — set CHROME=<path to Chrome/Chromium/Edge>. book.html written: ${html}${warn}` };
  const pdf = join(dir, 'book.pdf');
  rmSync(pdf, { force: true }); // a stale book.pdf must not read as success
  const r = spawnSync(browser, ['--headless', '--no-sandbox', '--disable-gpu', '--allow-file-access-from-files',
    '--no-pdf-header-footer', `--print-to-pdf=${pdf}`, pathToFileURL(html).href], { encoding: 'utf8', timeout: 180000 });
  // Chrome can write the PDF, then hang in shutdown until its teardown watchdog kills it non-zero: a printed
  // %PDF file is the success test, not the exit status.
  const printed = existsSync(pdf) && statSync(pdf).size > 0 && readFileSync(pdf).subarray(0, 4).toString() === '%PDF';
  if (!printed && (r.status !== 0 || !existsSync(pdf)))
    return { code: 1, msg: `print failed (${browser}): ${(r.stderr || r.error?.message || '').trim().slice(-400)}${warn}` };
  return { code: warn ? 3 : 0, msg: `book.pdf: ${pdf} (${files.length} chapters, ${browser})${warn ? ' — PARTIAL' : ''}${warn}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) {
    process.stderr.write('usage: node render-pdf.mjs <book-dir>\n');
    process.exit(2);
  }
  const { code, msg } = render(process.argv[2]);
  (code === 0 || code === 3 ? process.stdout : process.stderr).write(msg + '\n');
  process.exit(code);
}
