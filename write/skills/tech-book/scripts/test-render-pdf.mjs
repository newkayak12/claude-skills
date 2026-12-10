// node --test write/skills/tech-book/scripts/test-render-pdf.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mdToHtml, chapterFiles, buildHtml, findBrowser, render } from './render-pdf.mjs';

const CH1 = `# 1장 PostgreSQL 첫걸음

## 1.1 데이터베이스 서버

MySQL에서 쓰던 **InnoDB 버퍼 풀**과 \`shared_buffers\`를 비교합니다.

> **MySQL에서는** 버퍼 풀이 데이터 페이지를 캐시합니다.
> **Postgres에서는** shared_buffers가 같은 일을 합니다.
> **이 비유가 깨지는 지점:** Postgres는 OS 페이지 캐시에도 기댑니다.

표 1-1 용어 대응

| MySQL | PostgreSQL |
|---|---|
| InnoDB 버퍼 풀 | shared_buffers |

- 첫째
  - 하위 항목
- 둘째

코드 1-1 테이블 만들기 (PostgreSQL 16)

\`\`\`sql
CREATE TABLE t (id int); -- a < b && c
\`\`\`
`;
const CH2 = `# 2장 트랜잭션\n\n1. 원자성\n2. 격리성\n`;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tech-book-'));
  mkdirSync(join(dir, 'final'));
  writeFileSync(join(dir, 'brief.md'), '# 비전공자를 위한 PostgreSQL\n\nreader: 비전공\n');
  writeFileSync(join(dir, 'toc.md'), '## 1장 첫걸음\ngoal: x\nrequires: none\n\n## 2장 트랜잭션\ngoal: y\nrequires: 1\n');
  writeFileSync(join(dir, 'final', '02.md'), CH2);
  writeFileSync(join(dir, 'final', '01.md'), CH1);
  return dir;
}

test('table, anchor box, nested list, code block, escaping', () => {
  const h = mdToHtml(CH1);
  assert.match(h, /<h1 id="ch-1">1장 PostgreSQL 첫걸음<\/h1>/);
  assert.match(h, /<h2 id="sec-1-1">1\.1 데이터베이스 서버<\/h2>/);
  assert.match(h, /<strong>InnoDB 버퍼 풀<\/strong>/);
  assert.match(h, /<code>shared_buffers<\/code>/);
  assert.match(h, /<blockquote><p><strong>MySQL에서는<\/strong>[^]*이 비유가 깨지는 지점:[^]*<\/blockquote>/);
  assert.equal(h.match(/<blockquote>([^]*?)<\/blockquote>/)[1].match(/<p>/g).length, 3, 'one paragraph per box line');
  assert.match(h, /<p class="caption">표 1-1 용어 대응<\/p>/);
  assert.match(h, /<p class="caption">코드 1-1 /);
  assert.match(h, /<table><thead><tr><th>MySQL<\/th><th>PostgreSQL<\/th><\/tr><\/thead><tbody><tr><td>InnoDB 버퍼 풀<\/td>/);
  assert.match(h, /<ul><li>첫째<ul><li>하위 항목<\/li><\/ul><\/li><li>둘째<\/li><\/ul>/);
  assert.match(h, /<pre><code>CREATE TABLE t \(id int\); -- a &lt; b &amp;&amp; c<\/code><\/pre>/);
  assert.match(mdToHtml('1. a\n2. b'), /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.equal(mdToHtml('<script>x</script>'), '<p>&lt;script&gt;x&lt;/script&gt;</p>');
});

test('chapter order follows toc.md, missing chapters reported', () => {
  const dir = fixture();
  const { files, missing } = chapterFiles(dir);
  assert.deepEqual(files.map((f) => f.slice(-5)), ['01.md', '02.md']);
  assert.deepEqual(missing, []);
  writeFileSync(join(dir, 'toc.md'), '## 1장 a\n## 2장 b\n## 3장 c\n');
  assert.deepEqual(chapterFiles(dir).missing, [3]);
});

test('html embeds the bundled fonts by absolute file URL and sets the page', () => {
  const h = buildHtml('제목', [CH2]);
  for (const f of ['NanumGothic-Regular.ttf', 'NanumGothic-Bold.ttf', 'NanumGothicCoding-Regular.ttf']) {
    const m = h.match(new RegExp(`url\\('(file://[^']*${f})'\\)`));
    assert.ok(m, f);
    assert.ok(existsSync(new URL(m[1])), `${f} exists in assets/fonts`);
  }
  assert.match(h, /size: 182mm 257mm/);
  assert.match(h, /font-size: 10\.5pt/);
});

test('CHROME set to a missing path: exit 1 naming CHROME=, book.html still written', () => {
  const dir = fixture();
  assert.equal(findBrowser({ CHROME: '/nonexistent/chrome', PATH: '' }), null);
  const r = render(dir, { CHROME: '/nonexistent/chrome', PATH: '' });
  assert.equal(r.code, 1);
  assert.match(r.msg, /CHROME=/);
  assert.ok(existsSync(join(dir, 'book.html')));
  assert.ok(!existsSync(join(dir, 'book.pdf')));
});

test('image line → figure resolved against final/, caption paragraph follows; missing image named', () => {
  const dir = fixture();
  const finalDir = join(dir, 'final');
  writeFileSync(join(finalDir, 'fig-1-1.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  const missing = [];
  const h = mdToHtml('![heap page](fig-1-1.svg)\n그림 1-1 힙 페이지\n\n![x](fig-9-9.svg)', finalDir, missing);
  assert.match(h, /<figure><img src="file:\/\/[^"]*\/final\/fig-1-1\.svg" alt="heap page"><figcaption class="caption">그림 1-1 힙 페이지<\/figcaption><\/figure>/);
  assert.doesNotMatch(mdToHtml('![a](x.svg)\n\n| t |\n|---|\n| 1 |', finalDir), /<figcaption/);
  assert.deepEqual(missing, ['fig-9-9.svg']);
});

test('missing image → code 3 naming it (or 1 without a browser), book.html written', () => {
  const dir = fixture();
  writeFileSync(join(dir, 'final', '02.md'), CH2 + '\n![x](fig-9-9.svg)\n');
  const r = render(dir);
  assert.equal(r.code, findBrowser() ? 3 : 1, r.msg);
  assert.match(r.msg, /missing images: fig-9-9\.svg/);
  assert.ok(existsSync(join(dir, 'book.html')));
});

test('image not on its own line → code 3 naming it (or 1 without a browser); code, own-line and box images not reported', () => {
  const dir = fixture();
  const finalDir = join(dir, 'final');
  writeFileSync(join(finalDir, 'fig-1-1.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  const found = (md) => { const inl = []; mdToHtml(md, finalDir, [], inl); return inl; };
  assert.deepEqual(found('```\n글 ![x](fig-1-1.svg) 글\n```'), [], 'fenced code');
  assert.deepEqual(found('글 `![x](fig-1-1.svg)` 글'), [], 'inline code span');
  assert.deepEqual(found('![a](fig-1-1.svg)'), [], 'own line');
  assert.deepEqual(found('> ![a](fig-1-1.svg)'), [], 'own line in a box');
  assert.deepEqual(found('  ![x](fig-1-1.svg)'), ['fig-1-1.svg'], 'indented line');
  assert.deepEqual(found('- ![x](fig-1-1.svg)'), ['fig-1-1.svg'], 'list item');
  writeFileSync(join(finalDir, '02.md'), CH2 + '\n글 ![x](fig-1-1.svg) 글\n');
  const r = render(dir);
  assert.equal(r.code, findBrowser() ? 3 : 1, r.msg);
  assert.match(r.msg, /own line[^\n]*fig-1-1\.svg/);
});

function stub(body) {
  const p = join(mkdtempSync(join(tmpdir(), 'tech-book-stub-')), 'chrome');
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return p;
}

test('browser exits non-zero after writing a %PDF file (teardown hang) → still success', { skip: process.platform === 'win32' }, () => {
  const dir = fixture();
  const CHROME = stub('for a in "$@"; do case "$a" in --print-to-pdf=*) printf "%%PDF-1.4 stub" > "${a#--print-to-pdf=}";; esac; done\necho "Teardown watchdog expired" >&2\nexit 1');
  const r = render(dir, { CHROME });
  assert.equal(r.code, 0, r.msg);
  assert.ok(existsSync(join(dir, 'book.pdf')));
});

test('browser exits non-zero with no PDF, or a non-PDF file → code 1 print failed', { skip: process.platform === 'win32' }, () => {
  const none = render(fixture(), { CHROME: stub('exit 1') });
  assert.equal(none.code, 1);
  assert.match(none.msg, /print failed/);
  const junk = render(fixture(), { CHROME: stub('for a in "$@"; do case "$a" in --print-to-pdf=*) printf "junk" > "${a#--print-to-pdf=}";; esac; done\nexit 1') });
  assert.equal(junk.code, 1);
  assert.match(junk.msg, /print failed/);
});

test('[확인 필요] left in final/ → code 3 naming file and count (1 without a browser), book.html written; clean book prints no unverified line', () => {
  const dir = fixture();
  writeFileSync(join(dir, 'final', '02.md'), CH2 + '\n버전은 [확인 필요: 버전] 입니다.\n\n```sql\n-- [확인 필요: 실행]\n```\n');
  const r = render(dir);
  assert.equal(r.code, findBrowser() ? 3 : 1, r.msg);
  assert.match(r.msg, /unverified in final\/: 02\.md ×2/);
  assert.doesNotMatch(r.msg, /01\.md/);
  assert.ok(existsSync(join(dir, 'book.html')));
  assert.ok(!existsSync(join(dir, 'status-02.md')));
  const clean = render(fixture());
  assert.doesNotMatch(clean.msg, /unverified/);
});

test('예제 N-M paragraph renders as a caption', () => {
  assert.match(mdToHtml('예제 1-1 한 줄 조회'), /<p class="caption">예제 1-1 한 줄 조회<\/p>/);
});

test('contents page lists chapters and N.M sections only, every href resolves to an id', () => {
  const ch = `# 1장 첫걸음\n\n## 1.1 서버\n\n\`\`\`\n## 9.9 코드 안\n# 코드 제목\n\`\`\`\n\n## 1.2 쿼리\n\n## 풀이와 정리\n`;
  const h = buildHtml('책 제목 XYZ', [ch, CH2]);
  const nav = h.match(/<nav class="toc">([^]*?)<\/nav>/)?.[1];
  assert.ok(nav, 'nav.toc present');
  assert.ok(h.indexOf('<nav class="toc">') > h.indexOf('class="cover"'), 'after the cover');
  assert.ok(h.indexOf('<nav class="toc">') < h.indexOf('<section class="chapter">'), 'before the chapters');
  for (const t of ['1장 첫걸음', '1.1 서버', '1.2 쿼리', '2장 트랜잭션']) assert.ok(nav.includes(t), t);
  for (const t of ['풀이와 정리', '9.9', '코드 제목', '책 제목 XYZ']) assert.ok(!nav.includes(t), `excluded: ${t}`);
  const hrefs = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 4);
  const body = h.slice(h.indexOf('</nav>'));
  for (const id of hrefs) assert.ok(body.includes(`id="${id}"`), `id ${id} in body`);
});

const browser = findBrowser();
test('toc chapter without final/ file → code 3, book.pdf still written, chapter named', { skip: browser ? false : 'no Chrome-family browser on this host' }, () => {
  const dir = fixture();
  writeFileSync(join(dir, 'toc.md'), '## 1장 a\n## 2장 b\n## 3장 c\n');
  const r = render(dir);
  assert.equal(r.code, 3, r.msg);
  assert.ok(existsSync(join(dir, 'book.pdf')));
  assert.match(r.msg, /missing final\/ for chapters: 3/);
});

test('renders a PDF with NanumGothic and NanumGothicCoding embedded', { skip: browser ? false : 'no Chrome-family browser on this host' }, () => {
  const dir = fixture();
  const r = render(dir);
  assert.equal(r.code, 0, r.msg);
  const pdf = readFileSync(join(dir, 'book.pdf'));
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  const fonts = [...pdf.toString('latin1').matchAll(/\/BaseFont\s*\/([A-Za-z0-9+_-]+)/g)].map((m) => m[1].replace(/^[A-Z]{6}\+/, ''));
  assert.ok(fonts.includes('NanumGothic'), fonts.join(','));
  assert.ok(fonts.includes('NanumGothicBold'), fonts.join(','));
  assert.ok(fonts.includes('NanumGothicCoding'), fonts.join(','));
});

test('~~~ fence is code; a ``` line inside stays code; text after the close is a paragraph', () => {
  const h = mdToHtml('~~~sql\nSELECT 1 < 2;\n```\n# x\n~~~\nafter');
  assert.equal(h, '<pre><code>SELECT 1 &lt; 2;\n```\n# x</code></pre>\n<p>after</p>');
  assert.doesNotMatch(h, /<h1/);
});

test('contents page lists N.M from ## and ###, not other ### headings', () => {
  const h = buildHtml('t', ['# 1장 c\n\n### 1.1 a\n\nx\n\n## 1.2 b\n\ny\n\n### 단계 1 c\n\nz\n']);
  const nav = h.match(/<nav[^]*?<\/nav>/)[0];
  assert.equal(nav.match(/class="toc-sec"/g).length, 2);
  assert.match(nav, /1\.1 a/);
  assert.match(nav, /1\.2 b/);
  assert.doesNotMatch(nav, /단계 1/);
});

test('ids are unique per chapter and box headings never reach the contents page', () => {
  const a = '# 1장 A\n\n## 1.1 x\n\np\n\n> ## 9.9 박스 안\n> body\n';
  const b = '# 2장 B\n\n## 1.1 x\n\nq\n';
  const h = buildHtml('t', [a, b]);
  const nav = h.match(/<nav[^]*?<\/nav>/)[0];
  const hrefs = [...nav.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const ids = [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs.length, 4);
  assert.equal(new Set(hrefs).size, hrefs.length);
  for (const x of hrefs) assert.equal(ids.filter((i) => i === x).length, 1, x);
  assert.equal(new Set(ids).size, ids.length);
  assert.doesNotMatch(nav, /9\.9/);
  assert.match(h, /<h2>9\.9 박스 안<\/h2>/);
  assert.match(mdToHtml('## 1.1 x\n', '.', [], [], []), /id="sec-1-1"/);
});

const fnMark = (id, n) => `<sup class="fnref"><a href="#${id}">${n}</a></sup>`;

test('footnote refs are numbered by first reference, repeats reuse the number, href resolves to a note id', () => {
  const h = buildHtml('t', ['# 1장 A\n\n첫째[^b] 둘째[^a] 다시[^b]\n\n[^a]: 출처 A\n[^b]: 출처 B\n']);
  assert.ok(h.includes(fnMark('c1-fn-b', 1)));
  assert.ok(h.includes(fnMark('c1-fn-a', 2)));
  assert.equal(h.split(fnMark('c1-fn-b', 1)).length - 1, 2);
  for (const [, id] of h.matchAll(/class="fnref"><a href="#([^"]+)"/g)) assert.ok(h.includes(` id="${id}"`), id);
});

test('definition lines leave the flow; notes print as one ol.footnotes at the chapter end in reference order', () => {
  const h = buildHtml('t', ['# 1장 A\n\n본문[^z] 끝[^y]\n\n[^y]: 노트 Y\n[^z]: 노트 Z\n\n마지막 문단\n']);
  assert.doesNotMatch(h, /\[\^[yz]\]:/);
  assert.equal(h.match(/<ol class="footnotes">/g).length, 1);
  const ol = h.match(/<ol class="footnotes">[^]*?<\/ol>/)[0];
  assert.ok(ol.indexOf('노트 Z') < ol.indexOf('노트 Y'));
  assert.ok(h.indexOf('마지막 문단') < h.indexOf('<ol class="footnotes">'));
  assert.ok(h.indexOf('<ol class="footnotes">') < h.lastIndexOf('</section>'));
});

test('note ids are unique across two chapters that both use [^1]', () => {
  const md = '# 1장 A\n\n본문[^1]\n\n[^1]: 출처\n';
  const h = buildHtml('t', [md, md.replace('1장 A', '2장 B')]);
  const ids = [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('c1-fn-1') && ids.includes('c2-fn-1'));
  assert.ok(h.includes(fnMark('c2-fn-1', 1)));
});

test('[^id] in a code span and a fence stays literal; [a](b) is still a link; mdToHtml alone renders refs', () => {
  const h = mdToHtml('`[^a]` 와 [링크](http://x) 그리고 x[^a]\n\n```\n[^a] 코드\n[^a]: 코드 정의\n```\n\n[^a]: 출처\n');
  assert.match(h, /<code>\[\^a\]<\/code>/);
  assert.match(h, /<a href="http:\/\/x">링크<\/a>/);
  assert.match(h, /\[\^a\] 코드\n\[\^a\]: 코드 정의/);
  assert.equal(h.match(/class="fnref"/g).length, 1);
  assert.match(h, /<li id="fn-a">출처<\/li>/);
});

test('a ref inside a > box shares the chapter numbering, including the first ref of an id', () => {
  const h = buildHtml('t', ['# 1장 A\n\n> 상자[^c]\n\n본문[^a] 또[^c]\n\n[^a]: A\n[^c]: C\n']);
  assert.ok(h.includes(fnMark('c1-fn-c', 1)));
  assert.ok(h.includes(fnMark('c1-fn-a', 2)));
  assert.equal(h.split(fnMark('c1-fn-c', 1)).length - 1, 2);
});

test('footnote ref without definition / unused definition → code 3 (1 without a browser) naming file and id; clean book has no footnote warning', () => {
  const mk = (body) => {
    const dir = mkdtempSync(join(tmpdir(), 'tech-book-fn-'));
    mkdirSync(join(dir, 'final'));
    writeFileSync(join(dir, 'final', '01-fnchap.md'), body);
    return dir;
  };
  const bad = render(mk('# 1장 A\n\n본문[^nodefzz] 끝[^okk]\n\n[^okk]: 출처\n[^unusedqq]: 쓰이지 않음\n'));
  assert.equal(bad.code, findBrowser() ? 3 : 1, bad.msg);
  assert.match(bad.msg, /footnote/);
  assert.match(bad.msg, /01-fnchap\.md/);
  assert.match(bad.msg, /nodefzz/);
  assert.match(bad.msg, /unusedqq/);
  assert.doesNotMatch(bad.msg, /okk/);
  assert.doesNotMatch(render(mk('# 1장 A\n\n본문[^okk]\n\n[^okk]: 출처\n')).msg, /footnote/);
});

test('notes never reach the contents page', () => {
  const h = buildHtml('t', ['# 1장 A\n\n## 1.1 x\n\n본문[^a]\n\n[^a]: 출처\n']);
  const nav = h.match(/<nav[^]*?<\/nav>/)[0];
  assert.doesNotMatch(nav, /fn-|출처|footnotes/);
});
