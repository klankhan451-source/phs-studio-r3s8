/*
 * ============================================================
 *  PhonicsStrip Studio Pro — print book renderer
 * ============================================================
 *  Pure string building (no DOM): renders book data (from
 *  engine.buildBookData) into print-ready pages —
 *    front cover → belongs-to → how-to → focus words →
 *    activity sections → progress tracker → certificate →
 *    answer keys → back cover
 *  Answer keys render from bookData.answerKeys, which the
 *  engine derived from the very items that print.
 *
 *  Pagination is deterministic: pages are assembled in JS
 *  with conservative per-activity capacities, and counted
 *  as they are built (pageCount === number of page divs).
 *  Pages are packed sequentially (paginateItems) so that no
 *  picture emoji ever repeats on one printed page and the
 *  printed item numbers run in reading order; the answer
 *  keys are then derived from the printed items in printed
 *  order, so a key always matches the strip it belongs to.
 *
 *  Also home to the KDP Wrap Cover Builder maths + renderer:
 *  spine = pages × paper factor (white 0.002252 in/page,
 *  cream 0.0025 in/page); total width = 0.125 bleed + back
 *  trim + spine + front trim + 0.125 bleed; height = trim
 *  height + 0.25.
 * ============================================================
 */
'use strict';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* A picture value is an emoji string, a bundled artwork
   path (assets/pics/… from the Illustrated library), or the
   buyer's own uploaded picture (a data:image URL produced
   by the app's downscaler — base64 only, so it is
   attribute-safe). Images render as a real <img> fitted
   inside the same box the emoji occupied; anything else
   renders as text. */
function isPicDataUrl(e) {
  return typeof e === 'string' && e.indexOf('data:image/') === 0;
}
function isPicAsset(e) {
  return typeof e === 'string' && e.indexOf('assets/') === 0;
}
function picHtml(e) {
  if (isPicDataUrl(e) || isPicAsset(e)) return '<img class="pic-img" src="' + e + '" alt="">';
  return esc(e);
}

var TRIMS = {
  letter: { w: '8.5in', h: '11in', label: 'US Letter 8.5×11', wmm: 215.9, hmm: 279.4, win: 8.5, hin: 11 },
  a4: { w: '210mm', h: '297mm', label: 'A4', wmm: 210, hmm: 297, win: 8.27, hin: 11.69 },
  '8.5x10': { w: '8.5in', h: '10in', label: '8.5×10', wmm: 215.9, hmm: 254, win: 8.5, hin: 10 }
};
/* Print margins (mm): generous ergonomic margins for
   little hands — top/bottom 0.5in, outside 0.45in, and a
   0.6in gutter on the bound side. The @page rule puts the
   gutter on the left for right-hand pages and the
   :left rule mirrors it for left-hand pages; browsers
   that ignore :left/:right simply use the base rule. */
var PAGE_MARGIN = { top: 12.7, bottom: 12.7, gutter: 15.2, outside: 11.4 };
function contentWidthMm(trim) {
  var T = TRIMS[trim] || TRIMS.letter;
  return Math.round((T.wmm - PAGE_MARGIN.gutter - PAGE_MARGIN.outside) * 10) / 10;
}
function contentHeightMm(trim) {
  var T = TRIMS[trim] || TRIMS.letter;
  return Math.round((T.hmm - PAGE_MARGIN.top - PAGE_MARGIN.bottom) * 10) / 10;
}

/* items per page by activity — conservative so a page never
   overflows its frame in print (checked for the shortest
   trim, 8.5×10, as well as Letter/A4) at the retail type
   sizes (sentences 20pt, pictures ≥1.1in). The Compact
   density packs one more strip-style item per page (its
   CSS also tightens the strip spacing, so the page still
   fits). */
var CAPACITY = { circle: 3, builder: 4, draw: 2, trace: 3, comp: 1, seq: 1, custom: 3 };
var CAPACITY_COMPACT = { circle: 4, builder: 4, draw: 2, trace: 4, comp: 1, seq: 1, custom: 4 };
function capacityFor(type, density) {
  var table = density === 'compact' ? CAPACITY_COMPACT : CAPACITY;
  return table[type] || 4;
}

/* ---------- CSS ---------- */

function effectiveDesign(design, opts) {
  if (!opts.inkSaver) return design;
  var d = {};
  Object.keys(design).forEach(function (k) { d[k] = design[k]; });
  d.pageBg = '#ffffff'; d.cardBg = '#ffffff'; d.headerBg = '#ffffff';
  d.headerText = '#111111'; d.cellBg = '#ffffff'; d.cellAlt = '#ffffff';
  d.cellText = '#111111'; d.cellBorder = '#555555'; d.accent = '#111111';
  d.freeBg = '#eeeeee'; d.borderStyle = 'solid';
  d.coverBg = '#ffffff'; d.coverText = '#111111'; d.bandBg = '#ffffff';
  return d;
}

/* The pictures an item prints, as emoji strings — the unit
   of the no-repeat-on-a-page rule. */
function itemPics(it) {
  switch (it.type) {
    case 'circle': return it.options.map(function (o) { return o.e; });
    case 'builder': return [it.pic.e];
    case 'comp': return String(it.scene || '').split(/\s+/).filter(function (s) { return s.length > 0; });
    case 'seq': return it.printed.map(function (st) { return st.pic; });
    default: return [];
  }
}

/* Sequential page packing: items fill pages strictly in
   section order. An item joins the current page only when
   the page has room AND none of its pictures already
   appears on that page; otherwise the page is closed and
   the item starts the next one. Later items NEVER backfill
   an earlier page, so the printed numbers read 1, 2, 3 …
   in reading order across the pages — and the answer keys,
   which are derived from the printed items in printed
   order, line up with the strips exactly as a reader meets
   them. (The earlier greedy backfill printed e.g. item 9
   on an earlier page than item 8; the keys, listed in
   section order, then appeared "wrong" against the pages.)
   Returns pages of { it, n } where n is the item's number
   in its section. */
function paginateItems(items, capFor, kindOf) {
  var pages = [];
  var cur = null;
  (items || []).forEach(function (it, idx) {
    var kind = kindOf(it);
    var cap = capFor(it, kind);
    var pics = itemPics(it);
    var clash = false;
    if (cur && cur.kind === kind && cur.entries.length < cap) {
      for (var i = 0; i < pics.length; i++) if (cur.pics[pics[i]]) { clash = true; break; }
    }
    if (!cur || cur.kind !== kind || cur.entries.length >= cap || clash) {
      cur = { kind: kind, pics: {}, entries: [] };
      pages.push(cur);
    }
    pics.forEach(function (e) { cur.pics[e] = true; });
    cur.entries.push({ it: it, n: idx + 1 });
  });
  /* Tail rebalance (fix round 2): a section whose count
     lands one past a page boundary packed 4,4,1 — a final
     page holding a single item, three quarters empty
     (the Level 5 book's last Trace page). When the items
     carry no pictures, the previous page's last entry can
     move forward to join the lone one: the printed order
     is untouched (the moved entry still prints immediately
     before it), the page count is unchanged, and no page
     is left holding one item while its neighbour holds
     three or more. Sections with pictures keep the strict
     packing — a moved strip could repeat a picture on its
     new page (Read & Circle fill is the engine's D1 job). */
  var picFree = (items || []).every(function (it) { return itemPics(it).length === 0; });
  if (picFree) {
    for (var guard = 0; guard < 8 && pages.length >= 2; guard++) {
      var lastPg = pages[pages.length - 1];
      var prevPg = pages[pages.length - 2];
      if (lastPg.entries.length !== 1 || prevPg.kind !== lastPg.kind || prevPg.entries.length < 3) break;
      lastPg.entries.unshift(prevPg.entries.pop());
    }
  }
  return pages.map(function (pg) { return pg.entries; });
}

/* Decorative set for a book: the picture pack's deco when
   the book uses one, else the design's own. A decorative
   emoji that is one word's unambiguous bank emoji takes
   that word's own uploaded picture instead (the engine
   built data.customDeco for exactly this). */
function decoFor(data, opts, design) {
  var deco = (opts && opts.pack && opts.pack.deco) || (data && data.deco) || null;
  var map = (data && data.customDeco) || null;
  function apply(list) {
    return (list || []).map(function (e) { return (map && map[e]) || e; });
  }
  return {
    cluster: apply((deco && deco.cluster) || design.cluster),
    tiles: apply((deco && deco.tiles) || design.tiles),
    star: (deco && deco.star) || '☆'
  };
}

var ACT_ICONS = { circle: '🎯', draw: '✏️', comp: '🔍', trace: '✍️', seq: '🔢', builder: '🧩', custom: '⭐' };
var LEVELS_SHORT = ['Short A', 'Short I & O', 'Short E & U', 'Digraphs', 'Blends', 'Silent E', 'Vowel Teams', 'R-Controlled'];

function bookCss(design, opts) {
  var d = effectiveDesign(design, opts);
  var T = TRIMS[opts.trim] || TRIMS.letter;
  var coverH = (T.hmm - PAGE_MARGIN.top - PAGE_MARGIN.bottom - 1.5).toFixed(1) + 'mm'; var contentW = contentWidthMm(opts).toFixed(1) + 'mm'; var contentH = coverH;
  var bw = opts.bw ? '.bk-page .pic { filter: grayscale(1); }' : '';
  var dispFont = (typeof PHS_DISPLAY_FONT !== 'undefined') ? PHS_DISPLAY_FONT : d.headerFont;
  return '' +
  '@page { size: ' + T.w + ' ' + T.h + '; margin: ' + PAGE_MARGIN.top + 'mm ' + PAGE_MARGIN.outside + 'mm ' + PAGE_MARGIN.bottom + 'mm ' + PAGE_MARGIN.gutter + 'mm; }' +
  '@page :left { margin: ' + PAGE_MARGIN.top + 'mm ' + PAGE_MARGIN.gutter + 'mm ' + PAGE_MARGIN.bottom + 'mm ' + PAGE_MARGIN.outside + 'mm; }' +
  '.bk-page { width: ' + contentW + '; height: ' + contentH + '; overflow: hidden; box-sizing: border-box; page-break-after: always; break-after: page; font-family: ' + d.cellFont + '; color: ' + d.cellText + '; }' +
  '.bk-page:last-child { page-break-after: auto; break-after: auto; }' +
  bw +
  /* shared bits — every activity page: a header row (level
     pill + activity name + short friendly directive) and a
     footer with self-check stars and the imprint line; the
     page number badge is appended by buildBook. */
  '.pg-head { background: ' + d.headerBg + '; color: ' + d.headerText + '; font-family: ' + d.headerFont + '; border-radius: ' + (d.radius + 8) + 'px; padding: 3mm 5mm; margin-bottom: 4mm; }' +
  '.pg-head .ph-row { display: flex; align-items: center; gap: 3mm; }' +
  '.pg-head .ph-pill { flex: none; background: rgba(255,255,255,.22); border: 1.6px solid rgba(255,255,255,.65); color: inherit; font-family: ' + d.cellFont + '; font-size: 8.5pt; font-weight: bold; letter-spacing: 1.6px; padding: 1.4mm 3mm; border-radius: 999px; }' +
  '.pg-head .ph-title { font-size: 17pt; font-weight: bold; }' +
  '.pg-head .ph-how { font-size: 12.5pt; opacity: .95; font-family: ' + d.cellFont + '; margin-top: 1.6mm; }' +
  '.pg-foot { display: flex; justify-content: space-between; align-items: center; font-size: 9pt; opacity: .75; margin-top: 4mm; }' +
  '.pg-foot .pf-stars { font-size: 11pt; letter-spacing: 2px; opacity: 1; }' +
  /* covers — full, rich, unique per design: layered
     designed background, patterned bands, hero cluster,
     framed title plate, badges, what's-inside card and a
     decorative tile row. No live strip preview. */
  '.bk-cover { position: relative; display: flex; flex-direction: column; text-align: center; height: ' + coverH + '; box-sizing: border-box; overflow: hidden; padding: 0 7mm; background: ' + d.coverBg + '; color: ' + d.coverText + '; }' +
  '.bk-cover .cov-band-bottom { margin-top: auto; }' +
  /* master cover template (v2): series pill · corner level
     badge · big title · subtitle · belongs-to ribbon · ONE
     hero illustration stage · compact what's-inside · tiles
     · brand footband — same skeleton for every design */
  /* cover top row: a flex row (spacer · series pill ·
     level badge) — the badge sits in normal flow at the
     right, so it can NEVER overlap the centred series
     pill, whatever the design or trim (the old absolute
     badge overlapped the pill on the Dino cover). */
  /* cover v3 — retail structure (ChatGPT + Gemini
     consults): credential band coloured by LEVEL ·
     sticker title card (Fredoka, hard offset shadow —
     never a blur glow) · benefit line · ONE hero stage
     with the book's own word pictures · ONE callout
     badge · brand footband. Level accents arrive as
     CSS variables set inline by coverPage, so every
     design keeps its own background/bands identity. */
  '.cov-cred { margin-top: 1mm; background: var(--acc-band, ' + d.headerBg + '); color: var(--acc-cream, #FFFDF7); font-family: ' + d.cellFont + '; font-size: 11.5pt; font-weight: bold; letter-spacing: 2.6px; padding: 2.8mm 4mm; border-radius: 999px; }' +
  '.cov-cred .cred-dot { color: var(--acc-pop, ' + d.accent + '); }' +
  '.cov-seriesrow { margin-top: 3mm; }' +
  '.cov-title-card { background: var(--acc-cream, ' + d.cardBg + '); border: 1.2mm solid var(--acc-band, ' + d.headerBg + '); border-radius: 5mm; box-shadow: 2mm 2.2mm 0 var(--acc-pop, ' + d.accent + '); padding: 6mm 6mm 5mm; margin-top: 5mm; }' +
  '.bk-cover h1.cov-title { font-family: ' + dispFont + '; font-weight: 700; font-size: 37pt; margin: 0; color: var(--acc-band, ' + d.headerBg + '); line-height: 1.14; letter-spacing: .2px; }' +
  '.cov-benefit { margin-top: 5mm; font-family: ' + d.cellFont + '; font-size: 13.5pt; font-weight: bold; letter-spacing: 1.6px; color: ' + d.coverText + '; }' +
  '.cov-benefit .ben-dot { color: var(--acc-main, ' + d.accent + '); }' +
  '.cov-callout { display: inline-block; margin-top: 5mm; background: var(--acc-main, ' + d.accent + '); color: #ffffff; font-family: ' + d.cellFont + '; font-size: 12.5pt; font-weight: bold; letter-spacing: 1.2px; padding: 3mm 7mm; border-radius: 999px; border: .8mm solid var(--acc-band, ' + d.headerBg + '); }' +
  '.cov-hero-stage { flex: 1 1 auto; margin-top: 5mm; border-radius: ' + (d.radius + 6) + 'px; background: ' + (d.heroBg || 'transparent') + '; padding: 7mm 4mm 5mm; display: flex; align-items: flex-end; justify-content: center; gap: 6mm; min-height: 66mm; box-sizing: border-box; }' +
  '.cov-hero-main { font-size: 64pt; line-height: 1.1; }' +
  '.cov-hero-side { font-size: 40pt; line-height: 1.1; }' +
  /* when the hero art is the book's own picture art (SVG/img)
     instead of emoji text, size the images to fill the stage */
  '.cov-hero-main img { height: 46mm; width: auto; filter: saturate(.88) sepia(.10); }' +
  '.cov-hero-side img { height: 32mm; width: auto; filter: saturate(.88) sepia(.10); }' +
  '.cov-hero-main, .cov-hero-side { background: radial-gradient(circle at 50% 55%, rgba(255,252,240,.8), rgba(255,252,240,0) 72%); border-radius: 50%; padding: 3mm; }' +
  '.cov-hero-stage:has(img) { align-items: center; }' +
  /* back-cover staircase: the 8 levels as rising steps */
  '.back-stairs { display: flex; align-items: flex-end; justify-content: center; gap: 2mm; margin-top: 2mm; }' +
  '.lvl-pill.stair { border-radius: 2.5mm 2.5mm 0 0; width: 15.5mm; display: flex; align-items: flex-end; justify-content: center; padding: 0 0 1.2mm; font-size: 8.5pt; box-sizing: border-box; }' +
  '.back-cert-note { font-size: 11pt; margin-top: 3.5mm; color: ' + d.headerBg + '; font-weight: bold; }' +
  /* interior polish: page number in a decorative circle */
  '.pg-num { text-align: center; margin-top: 3mm; }' +
  '.pg-num span { display: inline-block; width: 8mm; height: 8mm; line-height: 8mm; text-align: center; border: 1.8px solid ' + d.accent + '; border-radius: 50%; background: ' + d.cardBg + '; color: ' + d.headerBg + '; font-size: 9.5pt; }' +
  '.ph-corner { float: right; font-size: 15pt; line-height: 1; margin-left: 3mm; }' +
  '.cov-band { height: 7mm; margin: 0 -7mm; background: ' + d.bandBg + '; }' +
  '.cov-band-top { margin-bottom: 6mm; }' +
  '.cov-band-bottom { margin-top: 6mm; }' +
  '.cov-pills { display: flex; flex-wrap: wrap; gap: 3mm; justify-content: center; }' +
  '.cov-pill { display: inline-block; background: ' + d.headerBg + '; color: ' + d.headerText + '; font-size: 9.5pt; font-weight: bold; letter-spacing: 2px; padding: 2mm 5mm; border-radius: 999px; }' +
  '.cov-pill.alt { background: ' + d.accent + '; color: #ffffff; }' +
  '.cov-pill.dec { background: ' + d.cardBg + '; color: ' + d.headerBg + '; border: 2.2px solid ' + d.headerBg + '; letter-spacing: 1.5px; }' +
  '.cov-hero { font-size: 58pt; line-height: 1.15; margin-top: 5mm; }' +
  '.cov-cluster { font-size: 23pt; letter-spacing: 7px; margin-top: 1mm; }' +
  '.cov-plate { background: ' + d.accent + '; border-radius: ' + (d.radius + 4) + 'px; padding: 2.2mm; margin-top: 6mm; }' +
  '.cov-plate-in { background: ' + d.cardBg + '; border-radius: ' + d.radius + 'px; padding: 7mm 6mm 6mm; }' +
  '.bk-cover h1 { font-family: ' + d.headerFont + '; font-size: 31pt; margin: 0 0 3mm; color: ' + d.headerBg + '; line-height: 1.15; }' +
  '.cov-level { font-family: ' + d.headerFont + '; font-size: 14pt; color: ' + d.cellText + '; }' +
  '.cov-for { font-size: 13.5pt; margin-top: 3.5mm; color: ' + d.cellText + '; }' +
  '.cov-dec-row { margin-top: 6mm; }' +
  '.cov-inside { background: ' + d.cardBg + '; border: 2.2px solid ' + d.cellBorder + '; border-radius: ' + d.radius + 'px; padding: 4mm 5mm 3mm; margin-top: 5mm; text-align: left; }' +
  '.cov-inside h3 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 13pt; text-align: center; margin: 0 0 2.5mm; }' +
  '.cov-inside ul { list-style: none; margin: 0; padding: 0; columns: 2; column-gap: 8mm; }' +
  '.cov-inside li { font-size: 10.5pt; line-height: 1.4; margin-bottom: 1.6mm; break-inside: avoid; color: ' + d.cellText + '; }' +
  '.cov-tiles { display: flex; gap: 3mm; justify-content: center; margin-top: 4.5mm; }' +
  '.cov-tile { background: ' + d.cardBg + '; border: 2px solid ' + d.cellBorder + '; border-radius: ' + d.radius + 'px; width: 14.5mm; height: 14.5mm; font-size: 17pt; line-height: 14.5mm; text-align: center; }' +
  '.cov-footband { margin-top: 4.5mm; background: ' + d.headerBg + '; color: ' + d.headerText + '; font-size: 11pt; padding: 3.4mm 5mm; border-radius: ' + d.radius + 'px; line-height: 1.5; }' +
  '.cov-footband .cov-bizline { font-size: 9.5pt; letter-spacing: 2px; opacity: .9; }' +
  '.cov-frame { border: 3px ' + d.borderStyle + ' ' + d.accent + '; border-radius: ' + d.radius + 'px; padding: 10mm 8mm; background: ' + d.cardBg + '; }' +
  '.cov-motif { font-size: 44pt; margin-bottom: 3mm; }' +
  '.cov-biz { margin-top: 7mm; font-size: 10pt; letter-spacing: 1px; }' +
  /* front matter */
  '.bk-front { text-align: center; padding: 12mm 8mm; background: ' + d.pageBg + '; }' +
  '.bk-front .cov-frame { padding: 14mm 10mm; }' +
  '.bk-front h2 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 22pt; margin: 0 0 5mm; }' +
  '.bk-front p { font-size: 12.5pt; line-height: 1.7; }' +
  '.belong-name { border-bottom: 2px solid ' + d.cellText + '; height: 13mm; margin: 6mm 14mm 2mm; font-size: 16pt; }' +
  '.front-small { font-size: 9pt; opacity: .65; margin-top: 10mm; line-height: 1.5; }' +
  '.bk-howto h2, .bk-focus h2 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 19pt; margin: 0 0 4mm; }' +
  '.bk-howto p, .bk-howto li { font-size: 11.5pt; line-height: 1.6; }' +
  '.bk-howto ul { margin: 0 0 0 6mm; padding: 0; }' +
  '.bk-howto li { margin-bottom: 2.2mm; }' +
  '.focus-grid { display: flex; flex-wrap: wrap; gap: 3.5mm; margin-top: 4mm; }' +
  '.focus-word { border: 2px solid ' + d.cellBorder + '; background: ' + d.cellBg + '; border-radius: ' + d.radius + 'px; font-size: 17pt; padding: 2.5mm 6mm; min-width: 24mm; text-align: center; }' +
  '.focus-note { font-size: 11pt; line-height: 1.6; margin-top: 5mm; }' +
  /* strips: read & circle / builder */
  '.strip { border: 2.2px solid ' + d.cellBorder + '; border-radius: ' + d.radius + 'px; background: ' + d.cardBg + '; padding: 3.5mm 4mm; margin-bottom: 4.5mm; }' +
  '.st-top { display: flex; align-items: baseline; gap: 3mm; }' +
  '.st-n { font-weight: bold; color: ' + d.accent + '; font-size: 13pt; }' +
  '.st-sentence { font-size: 20pt; line-height: 1.3; }' +
  '.st-pics { display: flex; gap: 4mm; margin-top: 3mm; }' +
  '.pic-box { flex: 1; border: none; border-radius: 26px; background: radial-gradient(ellipse 62% 13% at 50% 87%, rgba(96,64,32,.17), rgba(96,64,32,0) 70%), ' + d.cellAlt + '; text-align: center; padding: 2mm 1mm 1.5mm; height: 31mm; display: flex; align-items: center; justify-content: center; }' +
  '.st-pics { justify-content: center; }' +
  '.st-pics .pic-box { flex: 0 1 37mm; }' +
  '.pic-box .pic { font-size: 34pt; line-height: 1.25; }' +
  /* the buyer's own uploaded pictures: same box as the
     emoji, fitted whole on white, never cropped */
  '.pic-img { object-fit: contain; vertical-align: middle; }' +
  '.pic img.pic-img { height: 23mm; max-width: 95%; filter: saturate(.88) sepia(.10); }' +
  '.builder-pic .pic img.pic-img { height: 22mm; }' +
  '.seq-pic .pic img.pic-img { height: 22mm; }' +
  '.comp-scene img.pic-img { height: 18mm; }' +
  '.cov-tile img.pic-img { height: 9.5mm; }' +
  '.cov-cluster img.pic-img { height: 9mm; }' +
  '.st-choices { display: flex; gap: 4mm; margin-top: 3mm; }' +
  '.st-choice { flex: 1; border: 1.8px solid ' + d.cellBorder + '; border-radius: 999px; background: ' + d.cellAlt + '; text-align: center; font-size: 17pt; padding: 1.6mm 2mm; }' +
  '.st-write { border-bottom: 1.4px dotted ' + d.cellBorder + '; height: 8mm; margin-top: 3mm; }' +
  '.builder-flex { display: flex; gap: 4mm; align-items: center; }' +
  '.builder-pic { width: 30mm; flex: none; }' +
  '.builder-pic .pic-box { height: 30mm; }' +
  '.builder-pic .pic { font-size: 32pt; }' +
  '.builder-main { flex: 1; }' +
  /* read & draw */
  '.draw-frame { border: 2.2px solid ' + d.cellBorder + '; border-radius: ' + d.radius + 'px; background: #ffffff; height: 76mm; margin-top: 3mm; }' +
  '.draw-item { margin-bottom: 5mm; }' +
  /* trace — the traced sentence sits on an opaque strip:
     the ruled line's dashed midline used to show through
     every word space (and before the first letter), so
     "Nan can tap the cap." read as "Nan-can-tap-the-cap."
     with a leading dash. The mask makes the spaces real
     spaces; the midline still guides the empty write line
     below and the line after the sentence ends. */
  '.tr-item { margin-bottom: 6mm; }' +
  '.tr-ruled { position: relative; height: 15mm; border-top: 1.4px solid #8bb8d8; border-bottom: 1.4px solid #d88a8a; margin-top: 2.5mm; }' +
  '.tr-ruled::after { content: ""; position: absolute; left: 0; right: 0; top: 50%; border-top: 1.4px dashed #b9c8d4; }' +
  '.tr-text { position: relative; z-index: 1; display: inline-block; font-family: "Andika", "Comic Neue", "Comic Sans MS", "Chalkboard SE", ' + d.cellFont + '; font-size: 20pt; line-height: 15mm; color: #b9b9b9; letter-spacing: .5px; padding-left: 2mm; padding-right: 2mm; white-space: nowrap; overflow: hidden; }' +
  '.tr-label { font-size: 10pt; opacity: .7; }' +
  /* comprehension */
  '.comp-scene { text-align: center; font-size: 40pt; letter-spacing: 6px; margin: 2mm 0 4mm; }' +
  '.comp-passage { font-size: 16.5pt; line-height: 1.6; border: 2.2px solid ' + d.cellBorder + '; border-radius: ' + d.radius + 'px; background: ' + d.cellAlt + '; padding: 4mm 5mm; }' +
  '.comp-q { margin-top: 5mm; }' +
  '.comp-q .q-text { font-size: 15pt; font-weight: bold; }' +
  '.comp-q .q-label { color: ' + d.accent + '; }' +
  /* sequencing */
  '.seq-pics { display: flex; gap: 4mm; margin-top: 3mm; }' +
  '.seq-pic { flex: 1; text-align: center; }' +
  '.seq-pic .pic-box { height: 34mm; }' +
  '.seq-pic .pic { font-size: 30pt; line-height: 1.6; }' +
  '.seq-num { width: 11mm; height: 11mm; border: 2px solid ' + d.cellText + '; border-radius: 50%; margin: 2.5mm auto 0; font-size: 13pt; line-height: 11mm; background: #ffffff; }' +
  '.seq-sent { display: flex; align-items: center; gap: 3mm; margin-top: 4mm; font-size: 16pt; }' +
  '.seq-sent .seq-num { margin: 0; flex: none; text-align: center; }' +
  /* tracker — "Phonics Adventure" star path: numbered
     stars winding across the page (alternating stars dip
     up/down), one per activity page, grouped by section
     stops; the child colours each star as they finish. */
  '.bk-track h2 { font-family: ' + dispFont + '; font-weight: 600; color: ' + d.headerBg + '; font-size: 21pt; margin: 0 0 2mm; }' +
  '.track-sub { font-size: 11.5pt; margin-bottom: 5mm; }' +
  '.track-stop { font-family: ' + d.headerFont + '; font-size: 13pt; font-weight: bold; color: ' + d.headerBg + '; margin: 5mm 0 1mm; }' +
  '.track-path { display: flex; flex-wrap: wrap; gap: 1.5mm 2.5mm; padding: 2mm 1mm 3.5mm; border-bottom: 1.6px dashed ' + d.cellBorder + '; }' +
  '.tstar { position: relative; width: 12.5mm; height: 12.5mm; flex: none; }' +
  '.tstar.dip { transform: translateY(2.2mm); }' +
  '.tstar .ts-star { position: absolute; inset: 0; font-size: 30pt; line-height: 12.5mm; text-align: center; color: ' + d.accent + '; }' +
  '.tstar .ts-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 8.5pt; font-weight: bold; color: ' + d.cellText + '; padding-top: 1.2mm; }' +
  /* certificate — ornate double border, ribbon banner,
     round seal, name/date/signature lines */
  '.bk-cert { background: ' + d.pageBg + '; padding: 8mm 4mm; }' +
  '.cert-frame { border: 4.5px solid ' + d.accent + '; border-radius: ' + d.radius + 'px; background: ' + d.cardBg + '; padding: 3mm; }' +
  '.cert-frame-in { border: 1.8px solid ' + d.accent + '; border-radius: ' + (d.radius - 3) + 'px; text-align: center; padding: 13mm 10mm 11mm; }' +
  '.cert-ribbon { display: inline-block; background: ' + d.headerBg + '; color: ' + d.headerText + '; font-family: ' + dispFont + '; font-weight: 600; font-size: 15pt; letter-spacing: 2.5px; padding: 3mm 10mm; border-radius: 2mm; box-shadow: 1.2mm 1.2mm 0 ' + d.accent + '; }' +
  '.cert-frame h2 { font-family: ' + dispFont + '; font-weight: 700; color: ' + d.headerBg + '; font-size: 30pt; margin: 6mm 0 2mm; }' +
  '.cert-sub { font-size: 13pt; margin-bottom: 5mm; }' +
  '.cert-name { border-bottom: 1.8px solid ' + d.cellText + '; height: 13mm; margin: 0 16mm; font-size: 17pt; }' +
  '.cert-namelabel { font-size: 9.5pt; opacity: .7; margin-top: 1.5mm; letter-spacing: 2px; }' +
  '.cert-seal { width: 30mm; height: 30mm; margin: 8mm auto 0; border: 3.5px solid ' + d.accent + '; border-radius: 50%; background: ' + d.freeBg + '; display: flex; flex-direction: column; align-items: center; justify-content: center; color: ' + d.headerBg + '; }' +
  '.cert-seal .seal-star { font-size: 15pt; line-height: 1; color: ' + d.accent + '; }' +
  '.cert-seal .seal-l1 { font-family: ' + dispFont + '; font-weight: 700; font-size: 9.5pt; letter-spacing: 1px; margin-top: 1mm; }' +
  '.cert-seal .seal-l2 { font-size: 8pt; letter-spacing: 1.6px; margin-top: .6mm; }' +
  '.cert-cols { display: flex; gap: 14mm; margin: 9mm 10mm 0; }' +
  '.cert-col { flex: 1; border-top: 1.4px solid ' + d.cellText + '; padding-top: 1.5mm; font-size: 9.5pt; opacity: .8; }' +
  /* answer keys */
  '.bk-keys h2 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 17pt; margin: 0 0 4mm; }' +
  '.bk-keys ol { margin: 0 0 0 6mm; padding: 0; columns: 2; column-gap: 10mm; }' +
  '.bk-keys li { font-size: 11pt; line-height: 1.5; margin-bottom: 1.8mm; break-inside: avoid; }' +
  /* back cover — same design language as the front */
  '.bk-back { display: flex; flex-direction: column; text-align: center; height: ' + coverH + '; box-sizing: border-box; overflow: hidden; padding: 0 7mm; background: ' + d.coverBg + '; color: ' + d.coverText + '; }' +
  '.bk-back .cov-band-bottom { margin-top: auto; }' +
  '.back-card { background: ' + d.cardBg + '; border: 3px solid ' + d.accent + '; border-radius: ' + d.radius + 'px; padding: 5mm 6mm 4.5mm; color: ' + d.cellText + '; }' +
  '.bk-back h2 { font-family: ' + dispFont + '; font-weight: 600; color: ' + d.headerBg + '; font-size: 20pt; margin: 0 0 4mm; }' +
  '.bk-back h3 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 13pt; margin: 3.2mm 0 2.2mm; }' +
  '.back-list { display: block; text-align: left; font-size: 11pt; line-height: 1.45; margin: 0; padding: 0; list-style: none; columns: 2; column-gap: 8mm; }' +
  '.back-list li { break-inside: avoid; margin-bottom: 1.4mm; }' +
  '.who-list { list-style: none; margin: 0; padding: 0; columns: 2; column-gap: 8mm; text-align: left; font-size: 11pt; line-height: 1.5; }' +
  '.who-list li { break-inside: avoid; margin-bottom: 1.4mm; }' +
  /* back-cover mini previews: tiny renders of the book's
     OWN first activity pages, tilted like publisher
     "look inside" snapshots */
  '.back-previews { display: flex; gap: 4mm; justify-content: center; margin-top: 2.5mm; }' +
  '.back-prev { width: 31%; background: #ffffff; border: 1.6px solid ' + d.cellBorder + '; border-radius: 2mm; padding: 2.5mm; text-align: left; box-sizing: border-box; }' +
  '.back-prev.tilt-l { transform: rotate(-2deg); }' +
  '.back-prev.tilt-r { transform: rotate(1.8deg); }' +
  '.bp-name { font-size: 7.5pt; font-weight: bold; letter-spacing: 1px; color: ' + d.headerBg + '; text-transform: uppercase; margin-bottom: 1.5mm; }' +
  '.bp-sent { font-size: 9.5pt; line-height: 1.35; }' +
  '.bp-pics { display: flex; gap: 1.5mm; margin-top: 1.5mm; }' +
  '.bp-pics .pic-box { flex: 1; height: 11.5mm; padding: 0; border-radius: 8px; }' +
  '.bp-pics .pic { font-size: 13pt; line-height: 1.2; }' +
  '.bp-pics img.pic-img { height: 10mm; }' +
  '.bp-frame { border: 1.4px dashed ' + d.cellBorder + '; height: 13mm; margin-top: 1.5mm; border-radius: 1.5mm; }' +
  '.bp-trace { font-size: 11pt; color: #b9b9b9; border-top: 1.2px solid #8bb8d8; border-bottom: 1.2px solid #d88a8a; margin-top: 1.5mm; padding: .5mm 1mm; white-space: nowrap; overflow: hidden; }' +
  /* back-cover bottom row: imprint left, KDP barcode
     keep-clear zone (2.25 × 1.45 in of pure white)
     lower-right — nothing may print inside it */
  '.back-bottom { display: flex; gap: 5mm; align-items: flex-end; margin-top: 3.5mm; text-align: left; }' +
  '.back-bottom .bb-left { flex: 1; }' +
  '.bk-barcode-zone { flex: none; width: 2.25in; height: 1.45in; background: #ffffff; border: 1px solid #e2e2e2; display: flex; align-items: center; justify-content: center; }' +
  '.bk-barcode-zone span { font-size: 7.5pt; color: #b5b5b5; letter-spacing: 1.5px; }' +
  /* "Great Job!" pad page (odd page-count filler) */
  '.bk-pad { text-align: center; padding-top: 26mm; }' +
  '.bk-pad .pad-star { font-size: 58pt; color: ' + d.accent + '; line-height: 1.1; }' +
  '.bk-pad h2 { font-family: ' + dispFont + '; font-weight: 700; color: ' + d.headerBg + '; font-size: 27pt; margin: 3mm 0 2mm; }' +
  '.bk-pad p { font-size: 12.5pt; line-height: 1.6; margin: 0 10mm; }' +
  '.bk-pad .pad-lines { margin: 10mm 6mm 0; height: 92mm; background: repeating-linear-gradient(to bottom, transparent 0, transparent 11.6mm, ' + d.cellBorder + ' 11.6mm, ' + d.cellBorder + ' 12mm); }' +
  '.back-how { font-size: 11.5pt; line-height: 1.5; margin: 0; }' +
  '.back-series { display: flex; flex-wrap: wrap; gap: 2.2mm; justify-content: center; margin-top: 1mm; }' +
  '.lvl-pill { border: 2px solid ' + d.headerBg + '; color: ' + d.headerBg + '; background: ' + d.cellBg + '; border-radius: 999px; padding: 1.2mm 3.5mm; font-size: 9pt; }' +
  '.lvl-pill.cur { background: ' + d.headerBg + '; color: ' + d.headerText + '; font-weight: bold; }' +
  '.back-thanks { margin-top: 5mm; font-size: 14.5pt; font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; }' +
  '.back-biz { margin-top: 1.5mm; font-size: 10pt; letter-spacing: 1px; }' +
  '.back-copy { margin-top: 3mm; font-size: 8pt; line-height: 1.45; opacity: .75; }' +
  '.bk-barcode { margin-top: 4.5mm; }' +
  '.bk-barcode .bars { display: flex; justify-content: center; align-items: stretch; height: 12mm; }' +
  '.bk-barcode .bar { background: #1a1a1a; margin-right: 0.55mm; }' +
  '.bk-barcode .bc-label { font-size: 8.5pt; letter-spacing: 2.5px; margin-top: 1.6mm; }' +
  /* series contents page (Series Builder combined books) */
  '.bk-contents h2 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 21pt; margin: 0 0 3mm; text-align: center; }' +
  '.bk-contents .contents-sub { text-align: center; font-size: 12pt; margin-bottom: 6mm; }' +
  '.contents-row { display: flex; justify-content: space-between; align-items: baseline; gap: 5mm; border-bottom: 1.6px dotted ' + d.cellBorder + '; padding: 3mm 1mm; font-size: 12.5pt; }' +
  '.contents-row .c-book { font-weight: bold; color: ' + d.accent + '; }' +
  '.contents-row .c-meta { font-size: 10.5pt; opacity: .75; }' +
  /* answer-mark style: fill-the-bubble (opt-in variant) */
  '.st-bubble { width: 6mm; height: 6mm; border: 1.8px solid ' + d.cellBorder + '; border-radius: 50%; margin: 1.6mm auto 0.6mm; background: #ffffff; }' +
  '.st-choice .st-bubble-sm { display: inline-block; width: 4.4mm; height: 4.4mm; border: 1.6px solid ' + d.cellBorder + '; border-radius: 50%; vertical-align: -0.9mm; margin-right: 2mm; background: #ffffff; }' +
  densityCss(opts, d) + rowStyleCss(opts, d) +
  SM_COVER_CSS +
  '';
}

/* Strip density variant (opts.density === 'compact'):
   tighter strips so the extra item per page still fits. */
function densityCss(opts, d) {
  if (!opts || opts.density !== 'compact') return '';
  return '' +
  '.strip { padding: 2.6mm 3.2mm; margin-bottom: 3.2mm; }' +
  '.strip .pic { font-size: 29pt; }' +
  '.pic img.pic-img { height: 17.5mm; }' +
  '.st-pics { margin-top: 2.2mm; }' +
  '.tr-item { margin-bottom: 4mm; }' +
  '.draw-frame { height: 66mm; }' +
  '.st-sentence { font-size: 16.5pt; }' +
  '';
}

/* Row-style variants (opts.rowStyle): 'lines' drops the
   card chrome for ruled rows; 'cut' makes every strip a
   dashed cut-apart card with a scissors mark. */
function rowStyleCss(opts, d) {
  if (!opts || !opts.rowStyle || opts.rowStyle === 'cards') return '';
  if (opts.rowStyle === 'lines') {
    return '' +
    '.strip { border: none; border-bottom: 1.8px solid ' + d.cellBorder + '; border-radius: 0; background: transparent; padding-left: 0.5mm; padding-right: 0.5mm; }' +
    '.pic-box { border-color: transparent; background: transparent; }' +
    '.st-choice { background: transparent; }' +
    '';
  }
  if (opts.rowStyle === 'cut') {
    return '' +
    '.strip { border-style: dashed; position: relative; }' +
    '.strip::before { content: "✂"; position: absolute; top: 1mm; right: 2.5mm; font-size: 10pt; color: ' + d.accent + '; }' +
    '';
  }
  return '';
}

/* ---------- item renderers ---------- */

/* Short, friendly one-line directives for the page
   header (the fuller "how" text still prints on the
   How-to page). */
var ACT_DIRECTIVES = {
  circle: 'Read the words. Circle the match!',
  draw: 'Read the sentence. Draw what it says!',
  comp: 'Look at the picture. Read, then answer!',
  trace: 'Trace the sentence. Then write it yourself!',
  seq: 'Put the story in order — write 1, 2, 3!',
  builder: 'Pick the missing word. Then write the sentence!',
  custom: 'Read, think, and have a go!'
};

function footHtml(data, opts) {
  return '<div class="pg-foot"><span class="pf-stars">How did you do? ☆ ☆ ☆</span><span>' +
    esc(opts.business || 'Songlap Deals') + ' · ' + esc(data.levelName || '') + '</span></div>';
}
function headHtml(section, data, opts) {
  var corner = (opts && opts.design && opts.design.corner)
    ? '<span class="ph-corner">' + esc(opts.design.corner) + '</span>' : '';
  var pill = (data && data.level)
    ? '<span class="ph-pill">LEVEL ' + data.level + ' • ' +
      esc((LEVELS_SHORT[data.level - 1] || '').toUpperCase()) + '</span>' : '';
  var directive = ACT_DIRECTIVES[section.activity.id] || section.activity.how || '';
  return '<div class="pg-head">' + corner + '<div class="ph-row">' + pill +
    '<div class="ph-title">' + esc(section.activity.name) + '</div></div>' +
    '<div class="ph-how">' + esc(directive) + '</div></div>';
}

function circleItemHtml(it, n, opts) {
  var bubble = opts && opts.markStyle === 'bubble' ? '<div class="st-bubble"></div>' : '';
  var pics = it.options.map(function (o) {
    return '<div class="pic-box"><div class="pic">' + picHtml(o.e) + '</div>' + bubble + '</div>';
  }).join('');
  return '<div class="strip"><div class="st-top"><span class="st-n">' + n + '.</span>' +
    '<span class="st-sentence">' + esc(it.sentence) + '</span></div>' +
    '<div class="st-pics">' + pics + '</div></div>';
}

function builderItemHtml(it, n, opts) {
  var bubble = opts && opts.markStyle === 'bubble' ? '<span class="st-bubble-sm"></span>' : '';
  var choices = it.choices.map(function (c) {
    return '<span class="st-choice">' + bubble + esc(c) + '</span>';
  }).join('');
  return '<div class="strip"><div class="builder-flex">' +
    '<div class="builder-pic"><div class="pic-box"><div class="pic">' + picHtml(it.pic.e) + '</div></div></div>' +
    '<div class="builder-main"><div class="st-top"><span class="st-n">' + n + '.</span>' +
    '<span class="st-sentence">' + esc(it.blanked) + '</span></div>' +
    '<div class="st-choices">' + choices + '</div>' +
    '<div class="st-write"></div></div></div></div>';
}

function drawItemHtml(it, n) {
  return '<div class="draw-item"><div class="st-top"><span class="st-n">' + n + '.</span>' +
    '<span class="st-sentence">' + esc(it.sentence) + '</span></div>' +
    '<div class="draw-frame"></div></div>';
}

function traceItemHtml(it, n) {
  return '<div class="tr-item"><div class="st-top"><span class="st-n">' + n + '.</span>' +
    '<span class="tr-label">Trace it, then write it:</span></div>' +
    '<div class="tr-ruled"><div class="tr-text">' + esc(it.sentence) + '</div></div>' +
    '<div class="tr-ruled"></div></div>';
}

function compItemHtml(it) {
  var qs = it.questions.map(function (q) {
    var choices = q.choices.map(function (c) {
      return '<span class="st-choice">' + esc(c) + '</span>';
    }).join('');
    return '<div class="comp-q"><span class="q-label">' + esc(q.label) + ':</span> ' +
      '<span class="q-text">' + esc(q.q) + '</span><div class="st-choices">' + choices + '</div></div>';
  }).join('');
  return '<div class="comp-scene">' + String(it.scene || '').split(/\s+/)
    .filter(function (t) { return t.length > 0; }).map(picHtml).join(' ') + '</div>' +
    '<div class="comp-passage">' + esc(it.passage) + '</div>' + qs;
}

function seqItemHtml(it) {
  var pics = it.printed.map(function (st) {
    return '<div class="seq-pic"><div class="pic-box"><div class="pic">' + picHtml(st.pic) + '</div></div>' +
      '<div class="seq-num"></div></div>';
  }).join('');
  var sents = it.printed.map(function (st) {
    return '<div class="seq-sent"><span class="seq-num"></span><span>' + esc(st.s) + '</span></div>';
  }).join('');
  return '<h3 style="font-size:15pt;margin:0 0 1mm">' + esc(it.title) + '</h3>' +
    '<div class="seq-pics">' + pics + '</div>' + sents;
}

function itemHtml(it, n, opts) {
  switch (it.type) {
    case 'circle': return circleItemHtml(it, n, opts);
    case 'builder': return builderItemHtml(it, n, opts);
    case 'draw': return drawItemHtml(it, n);
    case 'trace': return traceItemHtml(it, n);
    case 'comp': return compItemHtml(it);
    case 'seq': return seqItemHtml(it);
    default: return '';
  }
}

/* ---------- section pages ---------- */

/* Paginate one section: returns { pages: [html], printed:
   [items in printed order] }. Own-sentences sections mix
   circle + draw items; each kind paginates with its own
   capacity. Pagination is sequential (paginateItems): no
   picture ever repeats on a printed page, and the printed
   numbers run in reading order. */
function paginateSection(section, data, opts) {
  opts = opts || {};
  var isCustom = section.activity.id === 'custom';
  var capFor = function (it) {
    return isCustom ? (it.type === 'draw' ? 2 : capacityFor('custom', opts.density))
      : capacityFor(section.activity.id, opts.density);
  };
  var kindOf = function (it) { return isCustom ? it.type : section.activity.id; };
  var entryPages = paginateItems(section.items, capFor, kindOf);
  var printed = [];
  var pages = entryPages.map(function (entries) {
    entries.forEach(function (x) { printed.push(x.it); });
    return '<div class="bk-page">' + headHtml(section, data, opts) +
      entries.map(function (x) { return itemHtml(x.it, x.n, opts); }).join('') +
      footHtml(data, opts) + '</div>';
  });
  return { pages: pages, printed: printed };
}

function sectionPages(section, data, opts) {
  return paginateSection(section, data, opts).pages;
}

/* The section's items in the order they will print. */
function sectionPrintedItems(section, opts) {
  return paginateSection(section, {}, opts).printed;
}

/* One answer-key entry for one printed item (same shapes
   the engine's deriveAnswerKeys produces). */
function keyEntryForItem(it) {
  if (it.type === 'circle') return it.correct.w;
  if (it.type === 'builder') return it.answer;
  if (it.type === 'comp') return it.questions.map(function (q) { return q.answer; }).join(' · ');
  if (it.type === 'seq') return it.correctOrder.map(function (st) { return st.s; }).join(' → ');
  return null;
}

/* Answer keys derived from the PRINTED items in PRINTED
   order — the exact rows a reader meets, in the order they
   meet them. This is what the built book prints. */
function keysFromPrinted(sectionsPrinted) {
  var keys = [];
  sectionsPrinted.forEach(function (sp) {
    var entries = [];
    sp.printed.forEach(function (it) {
      var e = keyEntryForItem(it);
      if (e != null) entries.push(e);
    });
    if (entries.length) keys.push({ activity: sp.section.activity, entries: entries });
  });
  return keys;
}

/* ---------- front matter ---------- */

function insideListItems(data) {
  return data.sections.map(function (s) {
    var icon = ACT_ICONS[s.activity.id] || '•';
    return '<li>' + icon + ' <b>' + s.items.length + '</b> ' + esc(s.activity.name) + '</li>';
  }).join('');
}

/* Level accents for this book (designs.js); ink-saver
   books print monochrome, so their accents neutralise. */
function accentFor(data, opts) {
  if (opts && opts.inkSaver) return { band: '#111111', main: '#111111', pop: '#bbbbbb', cream: '#ffffff' };
  if (typeof phsLevelAccent === 'function') return phsLevelAccent(data && data.level);
  return { band: '#1D3557', main: '#EF476F', pop: '#FFD166', cream: '#FFFDF7' };
}
function accentVars(acc) {
  return '--acc-band:' + acc.band + ';--acc-main:' + acc.main + ';--acc-pop:' + acc.pop + ';--acc-cream:' + acc.cream;
}

/* ============================================================
   COVER SYSTEM v4 (COVER-BRIEF2) — ONE structure for every
   design × every level: full-width credential band · giant
   borderless sticker title · ONE hero scene (the LEVEL's
   mascot + its anchor-word letter tiles, the vowel/digraph
   tile in coral) · ONE starburst badge · benefit line +
   author on the ground band. Each design keeps its own
   identity through its `scene` palette (designs.js): sky,
   hill, band, title and badge colours change; the layout,
   mascot and anchor word never do. No boxes, no pill rows,
   no dead space.
   ============================================================ */
var SM_INK = '#162B4D';
var SM_HI_TILE = '#FF5A5F';
/* single quotes inside: this string is embedded in SVG
   font-family ATTRIBUTES, where a raw double quote would
   break the attribute (and, in an <img> data URL, the
   whole XML — the hero scene would silently not load) */
var SM_SVG_FONT = "'Fredoka', 'Baloo 2', 'Trebuchet MS', sans-serif";
var SM_TXT_FONT = '"Nunito", "Andika", "Comic Neue", "Segoe Print", sans-serif';

/* The level's anchor word + mascot (series system from the
   brief: L1 cat/CAT, L2 hen/HEN, L3 pig/PIG, then fish,
   frog, snake, goat, bird). `hi` = tile indexes printed
   coral — the sound this level teaches. */
var PHS_ANCHORS = [
  { word: 'cat', mascot: 'cat', hi: [1] },
  { word: 'hen', mascot: 'hen', hi: [1] },
  { word: 'pig', mascot: 'pig', hi: [1] },
  { word: 'fish', mascot: 'fish', hi: [2, 3] },
  { word: 'frog', mascot: 'frog', hi: [0, 1] },
  { word: 'snake', mascot: 'snake', hi: [4] },
  { word: 'goat', mascot: 'goat', hi: [1, 2] },
  { word: 'bird', mascot: 'bird', hi: [1, 2] }
];
function phsAnchor(level) {
  return PHS_ANCHORS[Math.max(1, Math.min(8, level || 1)) - 1];
}

/* Sound labels per level: band form SHORT "A" SOUNDS and
   the dashed form Short-A used in prose. */
function smSoundFor(level) {
  var label = LEVELS_SHORT[Math.max(1, Math.min(8, level || 1)) - 1] || 'Short A';
  var m = /^Short ([A-Za-z])/.exec(label);
  return {
    band: m ? 'SHORT "' + m[1].toUpperCase() + '" SOUNDS' : label.toUpperCase() + ' SOUNDS',
    dash: label.replace(/\s+/g, '-'),
    plain: label
  };
}

/* The design's scene palette with safe fallbacks; ink-saver
   books neutralise to greys. */
function sceneFor(design, opts) {
  if (opts && opts.inkSaver) {
    return { hill: '#d9d9d9', hillEdge: '#c2c2c2', band: '#333333', bandText: '#ffffff', bandHi: '#ffffff',
      titleA: '#111111', titleB: '#111111', badge: '#e8e8e8', badgeText: '#111111',
      badgeNum: '#111111', benefitInk: '#111111' };
  }
  var s = (design && design.scene) || {};
  return {
    hill: s.hill || '#5AC463',
    hillEdge: s.hillEdge || s.hill || '#4cb457',
    band: s.band || (design && (design.bandBg || design.headerBg)) || SM_INK,
    bandText: s.bandText || (design && design.headerText) || '#FFFFFF',
    bandHi: s.bandHi || '#FFD23F',
    titleA: s.titleA || (design && design.coverText) || SM_INK,
    titleB: s.titleB || (design && design.accent) || SM_HI_TILE,
    titleShadow: s.titleShadow || SM_INK,
    badge: s.badge || '#FFD23F',
    badgeText: s.badgeText || SM_INK,
    badgeNum: s.badgeNum || SM_HI_TILE,
    benefitInk: s.benefitInk || '#ffffff',
    benefitBg: s.benefitBg || null,
    benefitStripInk: s.benefitStripInk || s.benefitInk || '#ffffff'
  };
}

/* One glossy cartoon eye, shared by every mascot so the
   series' characters feel like one family. */
function smEye(cx, cy, r) {
  return '<ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (r * 0.95).toFixed(1) + '" ry="' + (r * 1.15).toFixed(1) +
    '" fill="#ffffff" stroke="' + SM_INK + '" stroke-width="4"/>' +
    '<ellipse cx="' + cx + '" cy="' + (cy + r * 0.18).toFixed(1) + '" rx="' + (r * 0.48).toFixed(1) + '" ry="' + (r * 0.68).toFixed(1) + '" fill="' + SM_INK + '"/>' +
    '<circle cx="' + (cx + r * 0.24).toFixed(1) + '" cy="' + (cy - r * 0.3).toFixed(1) + '" r="' + (r * 0.2).toFixed(1) + '" fill="#ffffff"/>';
}

/* Mascot artwork (inner SVG markup, 300×300 box, ground
   ≈ y 285). Clean shapes, consistent 4px navy outlines.
   The cat is the Level 1 hero and gets the full detail;
   the others are simpler cousins in the same style. */
function smMascotInner(mascot) {
  switch (mascot) {
    case 'cat': return '' +
      '<path d="M232,258 C284,252 294,204 262,186" fill="none" stroke="#FF9F45" stroke-width="24" stroke-linecap="round"/>' +
      '<path d="M274,230 l15,-9 M270,204 l16,-7" stroke="#DE7A1E" stroke-width="6" stroke-linecap="round"/>' +
      '<ellipse cx="150" cy="228" rx="88" ry="56" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="244" rx="50" ry="38" fill="#FFE7C7"/>' +
      '<path d="M74,214 q10,9 22,9 M226,214 q-10,9 -22,9" fill="none" stroke="#DE7A1E" stroke-width="6" stroke-linecap="round"/>' +
      '<ellipse cx="84" cy="278" rx="30" ry="12" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="216" cy="278" rx="30" ry="12" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<polygon points="84,96 70,26 138,62" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<polygon points="216,96 230,26 162,62" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<polygon points="88,82 82,48 118,66" fill="#FFB3C1"/>' +
      '<polygon points="212,82 218,48 182,66" fill="#FFB3C1"/>' +
      '<circle cx="150" cy="138" r="80" fill="#FF9F45" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M132,64 v18 M150,58 v20 M168,64 v18" stroke="#DE7A1E" stroke-width="7" stroke-linecap="round"/>' +
      '<path d="M82,150 h20 M86,168 h18 M218,150 h-20 M214,168 h-18" stroke="#DE7A1E" stroke-width="6" stroke-linecap="round"/>' +
      smEye(118, 132, 17) + smEye(182, 132, 17) +
      '<path d="M138,158 L162,158 L150,172 Z" fill="#FF8FA3" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<path d="M150,172 q-2,10 -14,12 M150,172 q2,10 14,12" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<path d="M96,166 L46,157 M96,180 L48,182 M98,193 L54,203 M204,166 L254,157 M204,180 L252,182 M202,193 L246,203" stroke="' + SM_INK + '" stroke-width="3" stroke-linecap="round"/>';
    case 'hen': return '' +
      '<path d="M128,272 v16 M176,272 v16 M116,288 h24 M164,288 h24" stroke="#F2A03D" stroke-width="6" stroke-linecap="round"/>' +
      '<ellipse cx="150" cy="216" rx="88" ry="62" fill="#ffffff" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M66,182 q-24,-16 -18,-44 M80,196 q-28,-8 -30,-36" fill="none" stroke="' + SM_INK + '" stroke-width="4" stroke-linecap="round"/>' +
      '<path d="M102,198 q46,-22 88,4 q-42,32 -88,12 Z" fill="#F1F5F9" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="196" cy="118" r="45" fill="#ffffff" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="176" cy="70" r="13" fill="#FF5A5F" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="196" cy="62" r="15" fill="#FF5A5F" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="216" cy="70" r="13" fill="#FF5A5F" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<polygon points="234,110 266,121 234,134" fill="#FFB703" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<ellipse cx="226" cy="148" rx="9" ry="14" fill="#FF5A5F" stroke="' + SM_INK + '" stroke-width="3"/>' +
      smEye(192, 114, 11);
    case 'pig': return '' +
      '<path d="M238,212 q28,-6 21,-24 q-5,-14 -17,-8" fill="none" stroke="#FF9FBF" stroke-width="6" stroke-linecap="round"/>' +
      '<ellipse cx="150" cy="226" rx="90" ry="56" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="98" cy="278" rx="24" ry="10" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="202" cy="278" rx="24" ry="10" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<polygon points="96,86 84,36 130,58" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<polygon points="204,86 216,36 170,58" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<polygon points="97,74 92,50 116,62" fill="#FF9FBF"/>' +
      '<polygon points="203,74 208,50 184,62" fill="#FF9FBF"/>' +
      '<circle cx="150" cy="134" r="72" fill="#FFC2D4" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      smEye(118, 118, 13) + smEye(182, 118, 13) +
      '<ellipse cx="150" cy="152" rx="30" ry="22" fill="#FF9FBF" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<circle cx="140" cy="152" r="4.5" fill="' + SM_INK + '"/><circle cx="160" cy="152" r="4.5" fill="' + SM_INK + '"/>' +
      '<path d="M128,186 q22,14 44,0" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>';
    case 'fish': return '' +
      '<circle cx="66" cy="82" r="10" fill="rgba(255,255,255,.55)" stroke="#4AA3C7" stroke-width="3.5"/>' +
      '<circle cx="94" cy="54" r="7" fill="rgba(255,255,255,.55)" stroke="#4AA3C7" stroke-width="3.5"/>' +
      '<circle cx="44" cy="48" r="6" fill="rgba(255,255,255,.55)" stroke="#4AA3C7" stroke-width="3.5"/>' +
      '<polygon points="226,160 284,106 284,214" fill="#F2A03D" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<ellipse cx="140" cy="160" rx="96" ry="63" fill="#FFB703" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M118,102 q16,58 0,116 M158,99 q16,61 0,122" fill="none" stroke="#F28C13" stroke-width="10" stroke-linecap="round"/>' +
      '<path d="M118,216 q22,20 46,4 q-22,-14 -46,-4 Z" fill="#F2A03D" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      smEye(94, 148, 14) +
      '<path d="M50,178 q13,9 26,2" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>';
    case 'frog': return '' +
      '<ellipse cx="150" cy="234" rx="86" ry="48" fill="#7ED491" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="246" rx="48" ry="30" fill="#EAF9EE"/>' +
      '<ellipse cx="150" cy="162" rx="89" ry="58" fill="#7ED491" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="102" cy="106" r="25" fill="#7ED491" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="198" cy="106" r="25" fill="#7ED491" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      smEye(102, 104, 15) + smEye(198, 104, 15) +
      '<path d="M96,170 q54,38 108,0" fill="none" stroke="' + SM_INK + '" stroke-width="4" stroke-linecap="round"/>' +
      '<circle cx="82" cy="170" r="10" fill="#FFB3C1" opacity=".85"/>' +
      '<circle cx="218" cy="170" r="10" fill="#FFB3C1" opacity=".85"/>';
    case 'snake': return '' +
      '<path d="M46,258 C100,284 206,284 252,246" fill="none" stroke="#5AC463" stroke-width="36" stroke-linecap="round"/>' +
      '<path d="M60,238 C58,196 128,214 150,188 C172,162 108,148 126,114 C138,90 192,84 218,106" fill="none" stroke="#5AC463" stroke-width="34" stroke-linecap="round"/>' +
      '<path d="M96,246 q10,10 22,10 M150,268 q10,8 22,6 M104,206 q12,4 22,-2" fill="none" stroke="#3E9B4A" stroke-width="6" stroke-linecap="round"/>' +
      '<circle cx="150" cy="120" r="9" fill="#FFD23F"/><circle cx="88" cy="238" r="8" fill="#FFD23F"/><circle cx="196" cy="262" r="8" fill="#FFD23F"/>' +
      '<circle cx="222" cy="108" r="31" fill="#5AC463" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M248,116 l24,5 M272,121 l11,-7 M272,121 l12,5" fill="none" stroke="#FF5A5F" stroke-width="4" stroke-linecap="round"/>' +
      smEye(214, 100, 10);
    case 'goat': return '' +
      '<path d="M104,90 C72,68 68,34 92,20 M196,90 C228,68 232,34 208,20" fill="none" stroke="#D9C7A7" stroke-width="13" stroke-linecap="round"/>' +
      '<ellipse cx="82" cy="122" rx="25" ry="12" transform="rotate(-24 82 122)" fill="#F4F1EA" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="218" cy="122" rx="25" ry="12" transform="rotate(24 218 122)" fill="#F4F1EA" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="150" cy="152" rx="63" ry="78" fill="#F4F1EA" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M128,80 q22,-18 44,0" fill="none" stroke="#D9C7A7" stroke-width="9" stroke-linecap="round"/>' +
      smEye(124, 140, 12) + smEye(176, 140, 12) +
      '<ellipse cx="150" cy="198" rx="36" ry="26" fill="#EFE6D8" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="139" cy="196" r="3.6" fill="' + SM_INK + '"/><circle cx="161" cy="196" r="3.6" fill="' + SM_INK + '"/>' +
      '<path d="M138,214 q12,8 24,0" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<polygon points="136,228 150,264 164,228" fill="#E8DFCE" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>';
    case 'bird': return '' +
      '<path d="M116,258 L150,290 L184,258 L168,252 L150,268 L132,252 Z" fill="#4AA3C7" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<path d="M128,282 v12 M172,282 v12 M118,294 h20 M162,294 h20" stroke="#F2A03D" stroke-width="5" stroke-linecap="round"/>' +
      '<ellipse cx="150" cy="188" rx="77" ry="86" fill="#6EC1E4" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="216" rx="46" ry="52" fill="#EAF6FF"/>' +
      '<path d="M198,148 q38,46 6,88 q-32,-32 -22,-88 Z" fill="#4AA3C7" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<path d="M130,104 q-8,-26 10,-36 M152,100 q0,-28 16,-34" fill="none" stroke="#4AA3C7" stroke-width="8" stroke-linecap="round"/>' +
      smEye(122, 138, 12) + smEye(178, 138, 12) +
      '<polygon points="135,158 165,158 150,179" fill="#FFB703" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<circle cx="100" cy="168" r="9" fill="#FFB3C1" opacity=".85"/>' +
      '<circle cx="200" cy="168" r="9" fill="#FFB3C1" opacity=".85"/>';
    case 'fox': return '' +
      '<path d="M216,196 C286,180 300,238 252,266 C224,282 196,268 200,240 C203,218 200,204 216,196 Z" fill="#E8890C" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<path d="M252,266 C224,282 196,268 200,240 C202,228 202,218 208,208 C224,226 240,240 262,246 C262,254 258,261 252,266 Z" fill="#FFF4DC"/>' +
      '<ellipse cx="140" cy="230" rx="84" ry="54" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="140" cy="246" rx="46" ry="36" fill="#FFF4DC"/>' +
      '<ellipse cx="92" cy="278" rx="26" ry="11" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="188" cy="278" rx="26" ry="11" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<polygon points="82,92 66,22 134,58" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<polygon points="198,92 214,22 146,58" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<polygon points="80,44 74,28 94,38" fill="#49372F"/><polygon points="200,44 206,28 186,38" fill="#49372F"/>' +
      '<circle cx="140" cy="136" r="78" fill="#F58D42" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M92,168 C110,140 170,140 188,168 C176,196 104,196 92,168 Z" fill="#FFF4DC"/>' +
      smEye(112, 126, 15) + smEye(168, 126, 15) +
      '<ellipse cx="140" cy="164" rx="13" ry="9" fill="' + SM_INK + '"/>' +
      '<path d="M140,173 q0,10 -12,12 M140,173 q0,10 12,12" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<circle cx="88" cy="158" r="9" fill="#F4A259" opacity=".8"/><circle cx="192" cy="158" r="9" fill="#F4A259" opacity=".8"/>';
    case 'triceratops': return '' +
      '<path d="M52,232 q-26,6 -30,26 q26,6 40,-8 Z" fill="#2BB3A3" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<ellipse cx="158" cy="232" rx="90" ry="52" fill="#2BB3A3" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="158" cy="246" rx="50" ry="34" fill="#D9F5EE"/>' +
      '<ellipse cx="104" cy="280" rx="24" ry="10" fill="#2BB3A3" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="212" cy="280" rx="24" ry="10" fill="#2BB3A3" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<circle cx="196" cy="118" r="66" fill="#8FE3D0" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="162" cy="76" r="7" fill="#2BB3A3"/><circle cx="228" cy="84" r="7" fill="#2BB3A3"/><circle cx="238" cy="140" r="7" fill="#2BB3A3"/><circle cx="158" cy="140" r="6" fill="#2BB3A3"/>' +
      '<circle cx="168" cy="150" r="52" fill="#2BB3A3" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<polygon points="160,66 150,28 176,56" fill="#FFF6E4" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<polygon points="120,108 92,88 128,84" fill="#FFF6E4" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<polygon points="216,108 244,88 208,84" fill="#FFF6E4" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      smEye(146, 140, 13) + smEye(192, 140, 13) +
      '<ellipse cx="169" cy="172" rx="16" ry="10" fill="#239E8E"/>' +
      '<circle cx="163" cy="172" r="3.4" fill="' + SM_INK + '"/><circle cx="175" cy="172" r="3.4" fill="' + SM_INK + '"/>' +
      '<path d="M148,190 q21,13 42,0" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>';
    case 'astronaut': return '' +
      '<rect x="196" y="120" width="42" height="104" rx="14" fill="#FF786B" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="96" y="196" width="30" height="66" rx="13" transform="rotate(14 111 229)" fill="#F4F7FB" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="174" y="196" width="30" height="66" rx="13" transform="rotate(-14 189 229)" fill="#F4F7FB" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="112" y="252" width="30" height="34" rx="9" fill="#F4F7FB" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="158" y="252" width="30" height="34" rx="9" fill="#F4F7FB" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="102" y="168" width="96" height="92" rx="24" fill="#F4F7FB" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="124" y="188" width="52" height="36" rx="8" fill="#DBEAFE" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="138" cy="206" r="6" fill="#FF786B"/><circle cx="152" cy="206" r="6" fill="#FFD166"/><circle cx="166" cy="206" r="6" fill="#46BFC0"/>' +
      '<rect x="102" y="238" width="96" height="10" fill="#FFD166" stroke="' + SM_INK + '" stroke-width="3"/>' +
      '<circle cx="150" cy="106" r="86" fill="rgba(190,225,250,.35)" stroke="' + SM_INK + '" stroke-width="5"/>' +
      '<circle cx="150" cy="112" r="58" fill="#FFCF9F" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<path d="M94,102 a58,58 0 0 1 112,0 l0,-14 a58,44 0 0 0 -112,0 Z" fill="#7C4A21"/>' +
      smEye(128, 116, 12) + smEye(172, 116, 12) +
      '<path d="M134,142 q16,12 32,0" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<path d="M84,62 a86,86 0 0 1 34,-30" fill="none" stroke="#ffffff" stroke-width="7" stroke-linecap="round" opacity=".8"/>';
    case 'turtle': return '' +
      '<ellipse cx="66" cy="238" rx="34" ry="16" transform="rotate(-24 66 238)" fill="#57B368" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="196" cy="252" rx="36" ry="15" transform="rotate(18 196 252)" fill="#57B368" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<path d="M52,218 a104,74 0 0 1 208,0 Z" fill="#3E9B4A" stroke="' + SM_INK + '" stroke-width="4.5" stroke-linejoin="round"/>' +
      '<path d="M84,206 a72,50 0 0 1 144,0 Z" fill="#57B368"/>' +
      '<circle cx="128" cy="168" r="13" fill="#2F7A38"/><circle cx="182" cy="158" r="10" fill="#2F7A38"/><circle cx="158" cy="188" r="9" fill="#2F7A38"/><circle cx="104" cy="192" r="8" fill="#2F7A38"/><circle cx="206" cy="186" r="8" fill="#2F7A38"/>' +
      '<rect x="46" y="212" width="220" height="14" rx="7" fill="#2F7A38" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="252" cy="168" r="34" fill="#7ED491" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      smEye(246, 160, 11) +
      '<path d="M238,186 q12,9 26,3" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<circle cx="268" cy="182" r="7" fill="#FFB3C1" opacity=".85"/>';
    case 'bear': return '' +
      '<ellipse cx="66" cy="216" rx="20" ry="38" transform="rotate(24 66 216)" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="234" cy="216" rx="20" ry="38" transform="rotate(-24 234 216)" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="234" rx="76" ry="52" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="244" rx="42" ry="34" fill="#F7E3C2"/>' +
      '<ellipse cx="106" cy="282" rx="26" ry="11" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="194" cy="282" rx="26" ry="11" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<circle cx="84" cy="66" r="26" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="216" cy="66" r="26" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="84" cy="66" r="12" fill="#F7E3C2"/><circle cx="216" cy="66" r="12" fill="#F7E3C2"/>' +
      '<circle cx="150" cy="128" r="72" fill="#C68B4E" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="152" rx="34" ry="24" fill="#F7E3C2"/>' +
      smEye(120, 116, 13) + smEye(180, 116, 13) +
      '<ellipse cx="150" cy="144" rx="12" ry="8" fill="' + SM_INK + '"/>' +
      '<path d="M150,152 q0,10 -11,12 M150,152 q0,10 11,12" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>';
    case 'dog': return '' +
      '<rect x="52" y="150" width="56" height="96" rx="14" fill="#EF4444" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="52" y="150" width="56" height="26" rx="12" fill="#B91C1C"/>' +
      '<path d="M232,238 q34,-4 30,-30" fill="none" stroke="#F2B950" stroke-width="17" stroke-linecap="round"/>' +
      '<ellipse cx="152" cy="234" rx="82" ry="52" fill="#F2B950" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="152" cy="248" rx="44" ry="34" fill="#FFF3D6"/>' +
      '<ellipse cx="102" cy="280" rx="26" ry="11" fill="#F2B950" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="202" cy="280" rx="26" ry="11" fill="#F2B950" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="80" cy="118" rx="21" ry="46" transform="rotate(10 80 118)" fill="#D9932C" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="224" cy="118" rx="21" ry="46" transform="rotate(-10 224 118)" fill="#D9932C" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="152" cy="128" r="74" fill="#F2B950" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="152" cy="156" rx="36" ry="25" fill="#FFF3D6"/>' +
      smEye(124, 118, 13) + smEye(180, 118, 13) +
      '<ellipse cx="152" cy="148" rx="13" ry="9" fill="' + SM_INK + '"/>' +
      '<path d="M152,157 q0,8 -10,10 M152,157 q0,8 10,10" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<path d="M140,172 q12,10 24,0 l0,10 q-12,8 -24,0 Z" fill="#FF8FA3" stroke="' + SM_INK + '" stroke-width="3" stroke-linejoin="round"/>';
    case 'chick': return '' +
      '<path d="M232,190 q30,-16 40,6 q-24,16 -40,6 Z" fill="#F5C93F" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<path d="M126,268 v14 M174,268 v14 M114,286 h22 M164,286 h22" stroke="#F28C13" stroke-width="6" stroke-linecap="round"/>' +
      '<circle cx="150" cy="196" r="82" fill="#FFD93B" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="88" cy="212" rx="17" ry="30" transform="rotate(18 88 212)" fill="#F5C93F" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<ellipse cx="150" cy="226" rx="44" ry="36" fill="#FFF3B0"/>' +
      '<circle cx="150" cy="104" r="56" fill="#FFD93B" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M128,52 q4,-16 14,-20 M150,48 q2,-18 12,-24 M170,54 q8,-14 18,-16" fill="none" stroke="#F28C13" stroke-width="7" stroke-linecap="round"/>' +
      smEye(128, 100, 12) + smEye(172, 100, 12) +
      '<polygon points="136,120 164,120 150,140" fill="#F28C13" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<circle cx="106" cy="126" r="9" fill="#FFB3C1" opacity=".9"/><circle cx="194" cy="126" r="9" fill="#FFB3C1" opacity=".9"/>';
    case 'dragon': return '' +
      '<path d="M84,150 C30,120 22,58 58,44 C66,84 92,104 116,118 Z" fill="#BDA9DC" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<path d="M216,150 C270,120 278,58 242,44 C234,84 208,104 184,118 Z" fill="#BDA9DC" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<path d="M226,252 C272,258 282,224 258,206" fill="none" stroke="#9B8BD4" stroke-width="20" stroke-linecap="round"/>' +
      '<polygon points="262,196 282,182 280,208" fill="#F4C76A" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<ellipse cx="150" cy="228" rx="80" ry="56" fill="#9B8BD4" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="150" cy="240" rx="42" ry="38" fill="#E6DFF7"/>' +
      '<path d="M122,222 q28,10 56,0 M124,244 q26,10 52,0" fill="none" stroke="#BDA9DC" stroke-width="5" stroke-linecap="round"/>' +
      '<ellipse cx="98" cy="280" rx="25" ry="11" fill="#9B8BD4" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="202" cy="280" rx="25" ry="11" fill="#9B8BD4" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<polygon points="118,74 108,44 136,58" fill="#F4C76A" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<polygon points="182,74 192,44 164,58" fill="#F4C76A" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<circle cx="150" cy="134" r="74" fill="#9B8BD4" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<polygon points="132,66 150,44 168,66" fill="#F4C76A" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<ellipse cx="150" cy="160" rx="38" ry="26" fill="#C9BCE8"/>' +
      smEye(120, 122, 13) + smEye(180, 122, 13) +
      '<circle cx="138" cy="158" r="3.6" fill="' + SM_INK + '"/><circle cx="162" cy="158" r="3.6" fill="' + SM_INK + '"/>' +
      '<path d="M132,172 q18,12 36,0" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<circle cx="98" cy="152" r="9" fill="#F5C2C4" opacity=".9"/><circle cx="202" cy="152" r="9" fill="#F5C2C4" opacity=".9"/>';
    case 'panda': return '' +
      '<ellipse cx="70" cy="222" rx="19" ry="40" transform="rotate(22 70 222)" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="230" cy="222" rx="19" ry="40" transform="rotate(-22 230 222)" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="150" cy="238" rx="78" ry="50" fill="#FFFFFF" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="104" cy="282" rx="26" ry="11" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<ellipse cx="196" cy="282" rx="26" ry="11" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="82" cy="76" r="27" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<circle cx="218" cy="76" r="27" fill="#2B2B2B" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<path d="M102,44 a56,30 0 0 1 96,0 l0,16 a56,20 0 0 1 -96,0 Z" fill="#FFFFFF" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<rect x="100" y="52" width="100" height="13" rx="6" fill="#E11D48"/>' +
      '<circle cx="150" cy="140" r="72" fill="#FFFFFF" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="118" cy="130" rx="17" ry="22" transform="rotate(-18 118 130)" fill="#2B2B2B"/>' +
      '<ellipse cx="182" cy="130" rx="17" ry="22" transform="rotate(18 182 130)" fill="#2B2B2B"/>' +
      '<circle cx="120" cy="128" r="7.5" fill="#ffffff"/><circle cx="180" cy="128" r="7.5" fill="#ffffff"/>' +
      '<circle cx="121" cy="129" r="4" fill="' + SM_INK + '"/><circle cx="179" cy="129" r="4" fill="' + SM_INK + '"/>' +
      '<ellipse cx="150" cy="156" rx="10" ry="7" fill="' + SM_INK + '"/>' +
      '<path d="M150,163 q0,9 -11,11 M150,163 q0,9 11,11" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>' +
      '<circle cx="94" cy="164" r="9" fill="#FFB3C1" opacity=".9"/><circle cx="206" cy="164" r="9" fill="#FFB3C1" opacity=".9"/>';
    case 'elephant': return '' +
      '<path d="M246,220 q26,10 20,34" fill="none" stroke="#A8C8E8" stroke-width="10" stroke-linecap="round"/>' +
      '<rect x="96" y="238" width="26" height="42" rx="8" fill="#A8C8E8" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<rect x="188" y="238" width="26" height="42" rx="8" fill="#A8C8E8" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="158" cy="216" rx="92" ry="58" fill="#A8C8E8" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<circle cx="112" cy="140" r="64" fill="#A8C8E8" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<ellipse cx="66" cy="146" rx="27" ry="38" transform="rotate(12 66 146)" fill="#8FB4DC" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<ellipse cx="66" cy="146" rx="15" ry="24" transform="rotate(12 66 146)" fill="#C9DDF2"/>' +
      '<path d="M96,182 C84,222 88,252 108,266 C120,274 134,268 132,254 C130,240 118,244 114,228 C110,210 114,196 122,184 Z" fill="#A8C8E8" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<polygon points="128,190 142,190 134,208" fill="#FFF6E4" stroke="' + SM_INK + '" stroke-width="3" stroke-linejoin="round"/>' +
      '<polygon points="98,52 122,52 110,18" fill="#F59E0B" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linejoin="round"/>' +
      '<circle cx="110" cy="14" r="8" fill="#DC2626" stroke="' + SM_INK + '" stroke-width="3"/>' +
      smEye(106, 128, 12) +
      '<path d="M76,168 q10,8 22,6" fill="none" stroke="' + SM_INK + '" stroke-width="3.5" stroke-linecap="round"/>';
    case 'robot': return '' +
      '<rect x="52" y="176" width="26" height="62" rx="11" transform="rotate(12 65 207)" fill="#94A3B8" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="222" y="176" width="26" height="62" rx="11" transform="rotate(-12 235 207)" fill="#94A3B8" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="104" y="256" width="34" height="28" rx="8" fill="#64748B" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="162" y="256" width="34" height="28" rx="8" fill="#64748B" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="88" y="160" width="124" height="102" rx="20" fill="#94A3B8" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<rect x="114" y="182" width="72" height="44" rx="9" fill="#DBEAFE" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<circle cx="132" cy="204" r="7" fill="#EA580C"/><circle cx="150" cy="204" r="7" fill="#FACC15"/><circle cx="168" cy="204" r="7" fill="#34D399"/>' +
      '<rect x="70" y="96" width="18" height="34" rx="8" fill="#FACC15" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<rect x="212" y="96" width="18" height="34" rx="8" fill="#FACC15" stroke="' + SM_INK + '" stroke-width="4"/>' +
      '<rect x="84" y="66" width="132" height="86" rx="22" fill="#CBD5E1" stroke="' + SM_INK + '" stroke-width="4.5"/>' +
      '<path d="M88,72 a62,40 0 0 1 124,0 Z" fill="#FACC15" stroke="' + SM_INK + '" stroke-width="4" stroke-linejoin="round"/>' +
      '<rect x="80" y="66" width="140" height="13" rx="6.5" fill="#FACC15" stroke="' + SM_INK + '" stroke-width="3.5"/>' +
      '<rect x="102" y="92" width="96" height="48" rx="14" fill="#334155"/>' +
      '<circle cx="128" cy="112" r="9" fill="#7FE7DC"/><circle cx="172" cy="112" r="9" fill="#7FE7DC"/>' +
      '<path d="M134,128 q16,10 32,0" fill="none" stroke="#7FE7DC" stroke-width="4" stroke-linecap="round"/>' +
      '<path d="M150,66 v-22" stroke="' + SM_INK + '" stroke-width="5" stroke-linecap="round"/>' +
      '<circle cx="150" cy="36" r="10" fill="#EA580C" stroke="' + SM_INK + '" stroke-width="3.5"/>';
  }
}
/* A design may re-skin mascot artwork with a {from: to}
   hex map (design.recolor) — e.g. the same cat drawn in
   Boho terracotta or Retro mustard tones. Applied to the
   mascot SVG strings only, never to tiles or text. */
function smRecolor(svg, design) {
  var map = design && design.recolor;
  if (!map) return svg;
  Object.keys(map).forEach(function (from) {
    svg = svg.split(from).join(map[from]);
  });
  return svg;
}

/* The mascot a cover shows: on Level 1 the DESIGN's
   showcase hero (design.hero1 — fox, panda, robot…);
   on Levels 2–8 the level's own anchor animal. */
function smHeroMascot(level, design) {
  if ((level || 1) === 1 && design && design.hero1) return design.hero1;
  return phsAnchor(level).mascot;
}

function smMascotSvg(level, design) {
  return '<svg viewBox="0 0 300 300" xmlns="http://www.w3.org/2000/svg">' +
    smRecolor(smMascotInner(smHeroMascot(level, design)), design) + '</svg>';
}

/* The hero scene: mascot at left, the anchor word as
   oversized letter tiles at right, taught-sound tiles in
   coral. Mascot and tiles are ONE unit — the mascot's
   ground shadow and the tiles' shadow sit on the same
   ground line, and the first tile starts right beside
   the mascot. One scene, nothing else competes with it. */
function smHeroSvg(level, design) {
  var a = phsAnchor(level);
  var word = a.word.split('');
  var s = word.length <= 3 ? 106 : word.length === 4 ? 96 : 84;
  var gap = 13;
  var totalW = word.length * s + (word.length - 1) * gap;
  var x0 = 656 - totalW;
  var rots = [-3, 2, -2, 3, -3];
  var tiles = word.map(function (ch, i) {
    var x = x0 + i * (s + gap);
    var y = 352 - s;
    var hi = a.hi.indexOf(i) !== -1;
    return '<g transform="rotate(' + rots[i % rots.length] + ' ' + (x + s / 2) + ' ' + (y + s / 2) + ')">' +
      '<rect x="' + x + '" y="' + y + '" width="' + s + '" height="' + s + '" rx="' + Math.round(s * 0.2) +
      '" fill="' + (hi ? SM_HI_TILE : '#FFFFFF') + '" stroke="' + SM_INK + '" stroke-width="5"/>' +
      '<text x="' + (x + s / 2) + '" y="' + (y + s * 0.71) + '" text-anchor="middle" font-family="' + SM_SVG_FONT +
      '" font-weight="700" font-size="' + Math.round(s * 0.6) + '" fill="' + (hi ? '#FFFFFF' : SM_INK) + '">' + ch + '</text></g>';
  }).join('');
  return '<svg viewBox="0 0 660 400" class="sm-hero-svg" xmlns="http://www.w3.org/2000/svg">' +
    '<ellipse cx="154" cy="370" rx="126" ry="14" fill="rgba(22,43,77,.10)"/>' +
    '<ellipse cx="' + Math.round(x0 + totalW / 2) + '" cy="364" rx="' + Math.round(totalW / 2 + 12) + '" ry="11" fill="rgba(22,43,77,.10)"/>' +
    '<g transform="translate(6,58)">' + smRecolor(smMascotInner(smHeroMascot(level, design)), design) + '</g>' + tiles + '</svg>';
}

/* The title as SVG text — COVER-BRIEF3: SOLID fill, NO
   thick white sticker outline. Depth comes from one hard
   offset shadow copy in the design's ink colour (never a
   blur). The only stroke allowed is a hairline ink edge
   on near-white fills, so pale letters keep a clean edge
   on dark scenes (and can never fuse into a blob the way
   the old white outline did). The word PHONICS gets the
   giant treatment in the design's pop colour; the words
   around it sit smaller above/below. */
function smLum(hex) {
  var n = parseInt(String(hex || '#000000').replace('#', ''), 16);
  if (isNaN(n)) return 0;
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

/* ---------- title fitting (fix 2026-12-01) ----------
   ONE code path for every cover title, replacing the old
   "phonics" special case that drew any other title on one
   line at a fixed size and clipped it ("My First Reading
   Book" printed as "IRST READING E"). The title is
   wrapped into 1–3 balanced lines and each line is shrunk
   by MEASUREMENT until it fits the safe width: canvas
   measureText when a DOM is available (the browser, after
   fonts load), otherwise a per-glyph width model of
   Fredoka Bold calibrated against the real font in
   tests/title-test.js. When both exist the LARGER width
   wins, so a not-yet-loaded webfont can never make the
   fit optimistic. textLength survives only as a last-
   resort overflow clamp (fit.overflow) paired with the
   app's "title is long" warning. */
var TITLE_SAFE_W = 600; /* of the 640-wide viewBox */
var _titleCanvas = null;
function titleMeasureCanvas(txt, size) {
  if (typeof document === 'undefined' || !document.createElement) return null;
  try {
    if (!_titleCanvas) _titleCanvas = document.createElement('canvas');
    var ctx = _titleCanvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = '700 ' + size + 'px ' + SM_SVG_FONT;
    return ctx.measureText(txt).width;
  } catch (e) { return null; }
}
/* Fredoka Bold glyph widths, as fractions of the font
   size (calibrated in tests/title-test.js; the model adds
   a 3% safety margin on top). */
var TITLE_GLYPH_W = {
  ' ': 0.30, 'I': 0.36, 'J': 0.47, 'M': 0.89, 'W': 1.00, 'O': 0.76, 'Q': 0.78,
  'A': 0.69, 'B': 0.68, 'C': 0.70, 'D': 0.72, 'E': 0.60, 'F': 0.56, 'G': 0.74,
  'H': 0.74, 'K': 0.69, 'L': 0.57, 'N': 0.76, 'P': 0.65, 'R': 0.67, 'S': 0.62,
  'T': 0.64, 'U': 0.73, 'V': 0.69, 'X': 0.66, 'Y': 0.66, 'Z': 0.64,
  'i': 0.30, 'l': 0.30, 'f': 0.35, 't': 0.39, 'r': 0.41, 'j': 0.32,
  'm': 0.86, 'w': 0.84, '.': 0.30, ',': 0.30, "'": 0.26, '-': 0.40, '!': 0.34, '&': 0.72
};
function titleMeasureModel(txt, size) {
  var w = 0;
  String(txt).split('').forEach(function (ch) {
    var f = TITLE_GLYPH_W[ch];
    if (f == null) f = /[A-Z]/.test(ch) ? 0.70 : (/[a-z]/.test(ch) ? 0.57 : 0.58);
    w += f;
  });
  /* letter-spacing="1" in the SVG adds 1 unit per glyph */
  return (w * size + String(txt).length * (size / 80)) * 1.03;
}
function measureTitleText(txt, size) {
  var model = titleMeasureModel(txt, size);
  var c = titleMeasureCanvas(txt, size);
  return c == null ? model : Math.max(c, model);
}

/* fitTitle(title, opts) -> { lines: [{ text, size, emph }],
   height, overflow, minSize, hasEmph }
   opts: { maxWidth, maxLines, baseMax, emphMax, sideMax,
           floor, softFloor } — sizes in viewBox units. */
function fitTitle(title, opts) {
  opts = opts || {};
  var maxW = opts.maxWidth || TITLE_SAFE_W;
  var maxLines = opts.maxLines || 3;
  var baseMax = opts.baseMax || 88;
  var emphMax = opts.emphMax || 104;
  var sideMax = opts.sideMax || 64;
  var floor = opts.floor || 36;
  var softFloor = opts.softFloor || 48;
  var words = String(title == null || title === '' ? 'My First Phonics Workbook' : title)
    .trim().split(/\s+/).filter(Boolean);
  if (!words.length) words = ['My', 'First', 'Phonics', 'Workbook'];
  var pi = -1;
  words.forEach(function (w, i) {
    if (pi < 0 && w.toLowerCase().replace(/[^a-z]/g, '') === 'phonics') pi = i;
  });
  var hasEmph = pi >= 0;
  /* candidate line splits: contiguous groups of word
     INDICES, so the emphasis word is found exactly */
  function splitsIdx(idxs, L) {
    if (L === 1) return [[idxs]];
    var out = [];
    for (var cut = 1; cut <= idxs.length - L + 1; cut++) {
      splitsIdx(idxs.slice(cut), L - 1).forEach(function (rest) {
        out.push([idxs.slice(0, cut)].concat(rest));
      });
    }
    return out;
  }
  var allIdx = words.map(function (_, i) { return i; });
  var candidates = [];
  for (var L = 1; L <= Math.min(maxLines, words.length); L++) {
    splitsIdx(allIdx, L).forEach(function (groups) {
      var lines = groups.map(function (g) {
        var lineHasEmph = hasEmph && g.indexOf(pi) !== -1;
        /* display text: the emphasis word is shouted and
           side lines keep their case; with no emphasis
           word the whole title is shouted (the old
           single-line look) */
        var text = g.map(function (wi) {
          if (hasEmph) return wi === pi ? words[wi].toUpperCase() : words[wi];
          return words[wi].toUpperCase();
        }).join(' ');
        var cap = lineHasEmph ? emphMax : (hasEmph ? sideMax : baseMax);
        var w100 = measureTitleText(text, 100);
        var fit = w100 > 0 ? Math.min(cap, Math.floor(maxW / w100 * 100)) : cap;
        return { text: text, size: fit, emph: !!lineHasEmph, widthAtFit: w100 * fit / 100 };
      });
      var minSize = Math.min.apply(null, lines.map(function (l) { return l.size; }));
      var ragged = 0;
      lines.forEach(function (l) { ragged += Math.abs(1 - l.widthAtFit / maxW); });
      candidates.push({ lines: lines, minSize: minSize, ragged: ragged, nLines: L });
    });
  }
  candidates.sort(function (a, b) {
    var aOk = a.minSize >= softFloor ? 1 : 0, bOk = b.minSize >= softFloor ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    if (a.minSize !== b.minSize) return b.minSize - a.minSize;
    if (a.nLines !== b.nLines) return a.nLines - b.nLines;
    return a.ragged - b.ragged;
  });
  var best = candidates[0];
  var overflow = false;
  best.lines.forEach(function (l) {
    if (l.size < floor) { l.size = floor; overflow = true; }
    l.clamp = overflow && measureTitleText(l.text, l.size) > maxW;
  });
  var height = 14;
  best.lines.forEach(function (l) { height += l.size * 1.12; });
  return {
    lines: best.lines, height: Math.ceil(height), overflow: overflow,
    minSize: Math.min.apply(null, best.lines.map(function (l) { return l.size; })),
    hasEmph: hasEmph
  };
}

function smTitleSvg(title, scene, shadow) {
  var fit = fitTitle(title, {});
  var ink = scene.titleShadow || SM_INK;
  function line(txt, size, fill, y, op, clamp) {
    var light = smLum(fill) > 0.8;
    var edge = light ? ' stroke="' + ink + '" stroke-width="2.5" paint-order="stroke" stroke-linejoin="round"' : '';
    var tl = clamp ? ' textLength="' + TITLE_SAFE_W + '" lengthAdjust="spacingAndGlyphs"' : '';
    return '<text x="326" y="' + (y + 6) + '" text-anchor="middle" font-family="' + SM_SVG_FONT + '" font-weight="700" font-size="' +
      size + '" letter-spacing="1" fill="' + ink + '" opacity="' + op + '"' + tl + '>' + esc(txt) + '</text>' +
      '<text x="320" y="' + y + '" text-anchor="middle" font-family="' + SM_SVG_FONT + '" font-weight="700" font-size="' +
      size + '" letter-spacing="1" fill="' + fill + '"' + edge + tl + '>' + esc(txt) + '</text>';
  }
  var parts = [];
  var cursor = 8;
  fit.lines.forEach(function (ln) {
    var fill = ln.emph ? scene.titleB : (fit.hasEmph ? scene.titleA : scene.titleB);
    var op = ln.emph || !fit.hasEmph ? '.9' : '.3';
    parts.push(line(ln.text, ln.size, fill, cursor + ln.size * 0.84, op, ln.clamp));
    cursor += ln.size * 1.12;
  });
  return '<svg viewBox="0 0 640 ' + fit.height + '" class="sm-title-svg" xmlns="http://www.w3.org/2000/svg">' +
    parts.join('') + '</svg>';
}

function smStarPoints(cx, cy, spikes, rO, rI) {
  var pts = [];
  for (var i = 0; i < spikes * 2; i++) {
    var r = i % 2 ? rI : rO;
    var a = Math.PI * i / spikes - Math.PI / 2;
    pts.push((cx + r * Math.cos(a)).toFixed(1) + ',' + (cy + r * Math.sin(a)).toFixed(1));
  }
  return pts.join(' ');
}

/* The ONE badge: a rounded SCALLOPED seal (12 shallow
   points, fat round-joined stroke so the edge reads as
   scallops, on a slightly larger ink scallop), tilted,
   tucked at the hero's top-right. Text is horizontal:
   a GIANT count, FUN ACTIVITIES, and "+ Answer Key" as
   a clean sub-pill in the badge's ink colour. */
function smBadgeHtml(totalItems, scene) {
  return '<div class="sm-badge"><svg viewBox="0 0 200 200" class="sm-badge-star" xmlns="http://www.w3.org/2000/svg">' +
    '<polygon points="' + smStarPoints(100, 100, 12, 99, 89) + '" fill="' + SM_INK + '"/>' +
    '<polygon points="' + smStarPoints(100, 100, 12, 92, 82) + '" fill="' + scene.badge + '" stroke="' + scene.badge +
    '" stroke-width="8" stroke-linejoin="round"/></svg>' +
    '<div class="sm-badge-txt"><div class="sm-badge-num" style="color:' + scene.badgeNum + '">' + totalItems + '</div>' +
    '<div class="sm-badge-l1" style="color:' + scene.badgeText + '">FUN ACTIVITIES</div>' +
    '<div class="sm-badge-l2" style="background:' + scene.badgeText + ';color:' + scene.badge + '">+ Answer Key</div></div></div>';
}

/* The curved ground band the hero stands on (two rolling
   ridges in the design's hill colours). */
function smHillSvg(scene) {
  return '<div class="sm-hill"><svg viewBox="0 0 720 220" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">' +
    '<path d="M0,74 C150,26 300,96 470,64 C580,44 660,60 720,44 L720,220 L0,220 Z" fill="' + scene.hillEdge + '" opacity=".55"/>' +
    '<path d="M0,104 C170,54 330,124 500,92 C600,74 670,88 720,76 L720,220 L0,220 Z" fill="' + scene.hill + '"/></svg></div>';
}

/* ---------- flat scene art (COVER-BRIEF3) ----------
   Each design's background interest is an intentional
   FLAT illustration (rainbow arch, oak, volcano, planet,
   barn…) drawn BEHIND the ground hill and the hero.
   No dot grids, no bokeh blobs — the old samples failed
   on exactly those. viewBox 800×1000, sliced to fill. */
function smSparkle(cx, cy, r, fill, op) {
  return '<path d="M' + cx + ',' + (cy - r) + ' Q' + (cx + r * 0.16) + ',' + (cy - r * 0.16) + ' ' + (cx + r) + ',' + cy +
    ' Q' + (cx + r * 0.16) + ',' + (cy + r * 0.16) + ' ' + cx + ',' + (cy + r) +
    ' Q' + (cx - r * 0.16) + ',' + (cy + r * 0.16) + ' ' + (cx - r) + ',' + cy +
    ' Q' + (cx - r * 0.16) + ',' + (cy - r * 0.16) + ' ' + cx + ',' + (cy - r) + ' Z" fill="' + fill + '" opacity="' + (op || 1) + '"/>';
}
function smCloud(cx, cy, s, fill, op) {
  return '<g fill="' + fill + '" opacity="' + (op || 1) + '"><ellipse cx="' + cx + '" cy="' + cy + '" rx="' + (62 * s) + '" ry="' + (24 * s) + '"/>' +
    '<ellipse cx="' + (cx - 34 * s) + '" cy="' + (cy + 6 * s) + '" rx="' + (36 * s) + '" ry="' + (17 * s) + '"/>' +
    '<ellipse cx="' + (cx + 36 * s) + '" cy="' + (cy + 5 * s) + '" rx="' + (40 * s) + '" ry="' + (19 * s) + '"/></g>';
}
function smBunting(y, cols) {
  var out = '';
  [0, 1].forEach(function (row) {
    var yy = y + row * 40;
    var sag = 22 - row * 6;
    out += '<path d="M-10,' + yy + ' Q400,' + (yy + sag * 2) + ' 810,' + yy + '" fill="none" stroke="rgba(22,43,77,.35)" stroke-width="4"/>';
    for (var i = 0; i < 9; i++) {
      var t = (i + 0.5) / 9;
      var x = -10 + 820 * t;
      /* point on the quadratic swag at t */
      var py = (1 - t) * (1 - t) * yy + 2 * (1 - t) * t * (yy + sag * 2) + t * t * yy;
      out += '<polygon points="' + (x - 24) + ',' + py + ' ' + (x + 24) + ',' + py + ' ' + x + ',' + (py + 30) + '" fill="' + cols[i % cols.length] + '"/>';
    }
  });
  return out;
}
function smSceneSvg(design) {
  var art = (design && design.art) || 'meadow';
  var inner = '';
  switch (art) {
    case 'night': inner =
      '<path d="M15,1010 C15,730 80,560 215,560 C350,560 415,730 415,1010 Z" fill="#FFF0C9" opacity=".15"/>' +
      '<path d="M55,1010 C55,760 105,615 215,615 C325,615 375,760 375,1010 Z" fill="#FFF0C9" opacity=".11"/>' +
      '<path d="M150,96 a64,64 0 1 0 44,110 a52,52 0 1 1 -44,-110 Z" fill="#FFF0C9"/>' +
      smSparkle(640, 150, 30, '#FFD166', .95) + smSparkle(700, 300, 20, '#FFF0C9', .9) +
      smSparkle(96, 330, 22, '#FFD166', .9) + smSparkle(560, 90, 18, '#FFFFFF', .85) +
      '<circle cx="716" cy="430" r="10" fill="#FFF0C9" opacity=".8"/><circle cx="70" cy="480" r="8" fill="#FFFFFF" opacity=".7"/>'; break;
    case 'rainbow': inner =
      '<g fill="none" stroke-linecap="round">' +
      '<path d="M-60,1010 A560,560 0 0 1 860,1010" stroke="#C96F2E" stroke-width="76"/>' +
      '<path d="M22,1010 A478,478 0 0 1 778,1010" stroke="#E9B44C" stroke-width="76"/>' +
      '<path d="M104,1010 A396,396 0 0 1 696,1010" stroke="#7D8B5E" stroke-width="76"/>' +
      '<path d="M186,1010 A314,314 0 0 1 614,1010" stroke="#E8A0A0" stroke-width="76"/></g>' +
      smCloud(120, 180, 1, '#FFFFFF', .55) + smCloud(676, 120, .8, '#FFFFFF', .45); break;
    case 'playrainbow': inner =
      '<g fill="none" stroke-linecap="round">' +
      '<path d="M-60,1010 A560,560 0 0 1 860,1010" stroke="#F4C6C5" stroke-width="76"/>' +
      '<path d="M22,1010 A478,478 0 0 1 778,1010" stroke="#FFE29A" stroke-width="76"/>' +
      '<path d="M104,1010 A396,396 0 0 1 696,1010" stroke="#B8DDC7" stroke-width="76"/>' +
      '<path d="M186,1010 A314,314 0 0 1 614,1010" stroke="#C8B9E8" stroke-width="76"/></g>' +
      smCloud(104, 950, 1.1, '#FFFFFF', .9) + smCloud(700, 950, 1.1, '#FFFFFF', .9) +
      smSparkle(120, 200, 20, '#ED785D', .7) + smSparkle(690, 260, 16, '#51436C', .45); break;
    case 'oak': inner =
      '<path d="M636,1010 C640,820 646,640 640,470 L700,470 C694,640 700,820 706,1010 Z" fill="#79543B"/>' +
      '<path d="M646,560 C600,520 566,510 528,512 C566,486 612,492 650,524 Z" fill="#79543B"/>' +
      '<circle cx="640" cy="520" r="50" fill="#285B45"/><circle cx="600" cy="542" r="34" fill="#2F6B4E"/>' +
      '<circle cx="682" cy="544" r="32" fill="#3E7A52"/>' +
      '<rect x="616" y="548" width="48" height="36" rx="5" fill="#79543B"/>' +
      '<polygon points="608,550 640,528 672,550" fill="#C95748"/>' +
      '<rect x="632" y="564" width="16" height="20" rx="3" fill="#FFF4DC"/>' +
      '<circle cx="120" cy="220" r="70" fill="#A8C8A1" opacity=".8"/><circle cx="66" cy="300" r="46" fill="#A8C8A1" opacity=".65"/>' +
      '<circle cx="180" cy="300" r="40" fill="#8FBF8F" opacity=".6"/>' +
      '<circle cx="300" cy="120" r="9" fill="#F3A344"/><circle cx="470" cy="90" r="7" fill="#F3A344"/><circle cx="90" cy="110" r="7" fill="#E8890C"/>'; break;
    case 'volcano': inner =
      '<circle cx="118" cy="140" r="58" fill="#FFD166"/>' +
      '<polygon points="30,1010 268,520 506,1010" fill="#8A5A3B"/>' +
      '<polygon points="206,634 268,520 330,634 296,606 268,646 240,606" fill="#F6E3C2"/>' +
      '<path d="M240,606 C252,680 244,730 258,790 C264,824 258,880 268,940" fill="none" stroke="#F97316" stroke-width="17" stroke-linecap="round"/>' +
      '<circle cx="252" cy="470" r="17" fill="#D8CFC0" opacity=".8"/><circle cx="282" cy="428" r="23" fill="#D8CFC0" opacity=".65"/><circle cx="322" cy="392" r="28" fill="#D8CFC0" opacity=".5"/>' +
      '<path d="M690,1010 C686,880 684,780 692,690" fill="none" stroke="#79543B" stroke-width="17" stroke-linecap="round"/>' +
      '<g fill="none" stroke="#276B4B" stroke-width="16" stroke-linecap="round">' +
      '<path d="M692,692 C640,640 590,632 548,650"/><path d="M692,692 C700,628 736,592 782,580"/>' +
      '<path d="M692,692 C660,616 610,586 556,592"/><path d="M692,692 C736,640 786,634 824,656"/></g>' +
      '<path d="M96,1010 C100,930 104,880 100,830" fill="none" stroke="#276B4B" stroke-width="13" stroke-linecap="round"/>' +
      '<g fill="none" stroke="#3E9B4A" stroke-width="12" stroke-linecap="round"><path d="M100,832 C66,796 34,788 6,800"/><path d="M100,832 C128,792 164,782 196,796"/></g>'; break;
    case 'planet': inner =
      '<circle cx="612" cy="238" r="118" fill="#6455A5"/>' +
      '<path d="M530,180 a118,118 0 0 1 130,36 a88,88 0 0 0 -130,-36 Z" fill="#7A6BB5"/>' +
      '<ellipse cx="612" cy="252" rx="196" ry="42" transform="rotate(-16 612 252)" fill="none" stroke="#A9C7F5" stroke-width="17"/>' +
      '<circle cx="566" cy="206" r="17" fill="#55478F"/><circle cx="648" cy="272" r="12" fill="#55478F"/>' +
      '<g transform="translate(472,182) rotate(24 150 350)"><ellipse cx="150" cy="338" rx="21" ry="40" fill="#F4F7FB"/>' +
      '<circle cx="150" cy="322" r="10" fill="#46BFC0"/><polygon points="129,362 108,398 132,388" fill="#FF786B"/>' +
      '<polygon points="171,362 192,398 168,388" fill="#FF786B"/><path d="M138,378 q12,26 24,0 q-6,34 -12,44 q-6,-10 -12,-44 Z" fill="#FFD166"/></g>' +
      smSparkle(120, 130, 24, '#FFD166', .95) + smSparkle(300, 90, 16, '#FFFFFF', .85) +
      smSparkle(726, 470, 18, '#FFD166', .8) + smSparkle(80, 520, 15, '#FFFFFF', .7) +
      '<circle cx="420" cy="300" r="6" fill="#FFFFFF" opacity=".8"/><circle cx="180" cy="640" r="7" fill="#FFD166" opacity=".6"/>'; break;
    case 'reef': inner =
      '<g fill="none" stroke-linecap="round">' +
      '<path d="M58,1010 C40,900 78,830 54,724 C38,652 66,600 54,540" stroke="#0F766E" stroke-width="17"/>' +
      '<path d="M116,1010 C104,930 128,880 112,806" stroke="#46BFC0" stroke-width="13"/>' +
      '<path d="M742,1010 C758,906 724,836 748,736 C762,676 740,624 752,566" stroke="#0F766E" stroke-width="17"/>' +
      '<path d="M688,1010 C698,936 676,884 690,814" stroke="#46BFC0" stroke-width="13"/></g>' +
      '<g fill="none" stroke="#FF806C" stroke-width="13" stroke-linecap="round">' +
      '<path d="M180,1010 C176,950 168,920 150,884"/><path d="M180,960 C206,936 224,928 246,930"/><path d="M178,920 C160,896 146,888 124,890"/></g>' +
      '<g fill="none" stroke="#FFFFFF" stroke-width="4" opacity=".55">' +
      '<circle cx="238" cy="300" r="15"/><circle cx="286" cy="226" r="10"/><circle cx="540" cy="180" r="19"/>' +
      '<circle cx="592" cy="286" r="11"/><circle cx="470" cy="330" r="8"/><circle cx="330" cy="130" r="9"/></g>' +
      '<path d="M620,420 q14,-12 28,0 q-14,12 -28,0 Z" fill="#F2A03D"/><polygon points="648,420 664,410 664,430" fill="#F2A03D"/>'; break;
    case 'retro': inner =
      '<circle cx="150" cy="168" r="82" fill="#E6B94F"/>' +
      '<g fill="#D96D42"><polygon points="150,52 162,82 138,82"/><polygon points="150,284 162,254 138,254"/>' +
      '<polygon points="34,168 64,156 64,180"/><polygon points="266,168 236,156 236,180"/>' +
      '<polygon points="68,86 90,102 76,116"/><polygon points="232,86 210,102 224,116"/>' +
      '<polygon points="68,250 90,234 76,220"/><polygon points="232,250 210,234 224,220"/></g>' +
      '<circle cx="120" cy="1010" r="230" fill="#367D7A" opacity=".5"/>' +
      '<path d="M470,1010 A330,330 0 0 1 800,700" fill="none" stroke="#D96D42" stroke-width="34"/>' +
      '<path d="M520,1010 A280,280 0 0 1 800,760" fill="none" stroke="#E6B94F" stroke-width="26"/>' +
      '<rect x="586" y="120" width="120" height="120" rx="18" transform="rotate(12 646 180)" fill="#367D7A" opacity=".55"/>' +
      '<circle cx="700" cy="330" r="34" fill="#D96D42" opacity=".6"/>'; break;
    case 'window': inner =
      '<path d="M236,1010 L236,430 A164,164 0 0 1 564,430 L564,1010 Z" fill="#FFFFFF" opacity=".38"/>' +
      '<path d="M262,1010 L262,442 A138,138 0 0 1 538,442 L538,1010 Z" fill="#B8DCEB" opacity=".55"/>' +
      '<path d="M400,304 L400,1010 M262,560 L538,560" stroke="#FFFFFF" stroke-width="13" opacity=".8"/>' +
      '<circle cx="330" cy="420" r="26" fill="#FFD36E" opacity=".9"/>' +
      smCloud(452, 452, .62, '#FFFFFF', .8) +
      '<path d="M120,120 Q400,220 680,120" fill="none" stroke="rgba(22,43,77,.3)" stroke-width="4"/>' +
      smSparkle(216, 152, 17, '#EF4444', .9) + smSparkle(328, 176, 17, '#F59E0B', .9) +
      smSparkle(442, 176, 17, '#34D399', .9) + smSparkle(556, 152, 17, '#1D4ED8', .9); break;
    case 'barn': inner =
      '<circle cx="676" cy="142" r="56" fill="#FFD36E"/>' +
      /* Barn scaled 0.904 about its base so the roof peak drops from
         y=352 to y≈415 — clear of the subtitle (bottom ≈379) with margin. */
      '<g transform="translate(150 1010) scale(0.904) translate(-150 -1010)">' +
      '<polygon points="16,470 150,352 284,470" fill="#8C3A2B"/>' +
      '<rect x="36" y="462" width="228" height="548" fill="#C95748"/>' +
      '<polygon points="16,470 150,352 284,470 248,470 150,388 52,470" fill="#A03E30"/>' +
      '<rect x="106" y="560" width="88" height="130" rx="6" fill="#8C3A2B"/>' +
      '<path d="M106,560 L194,690 M194,560 L106,690" stroke="#FFF5DE" stroke-width="9"/>' +
      '<rect x="126" y="452" width="48" height="44" rx="5" fill="#FFF5DE"/>' +
      '<path d="M150,452 L150,496 M126,474 L174,474" stroke="#8C3A2B" stroke-width="6"/>' +
      '</g>' +
      '<path d="M470,880 L800,880 M470,930 L800,930" stroke="#79543B" stroke-width="10" opacity=".55"/>' +
      '<path d="M520,850 L520,962 M620,850 L620,962 M720,850 L720,962" stroke="#79543B" stroke-width="10" opacity=".55"/>' +
      smCloud(420, 130, .9, '#FFFFFF', .85) + smCloud(120, 90, .7, '#FFFFFF', .7); break;
    case 'garden': inner =
      '<g stroke-linecap="round" fill="none"><path d="M74,1010 C66,840 84,680 70,540" stroke="#57A878" stroke-width="13"/>' +
      '<path d="M726,1010 C734,850 716,700 730,560" stroke="#57A878" stroke-width="13"/></g>' +
      '<g><circle cx="70" cy="478" r="30" fill="#F5C2C4"/><circle cx="34" cy="516" r="26" fill="#F5C2C4"/><circle cx="106" cy="516" r="26" fill="#F5C2C4"/>' +
      '<circle cx="48" cy="552" r="24" fill="#F5C2C4"/><circle cx="92" cy="552" r="24" fill="#F5C2C4"/><circle cx="70" cy="518" r="19" fill="#F4C76A"/></g>' +
      '<g><circle cx="730" cy="498" r="27" fill="#BDA9DC"/><circle cx="698" cy="532" r="23" fill="#BDA9DC"/><circle cx="762" cy="532" r="23" fill="#BDA9DC"/>' +
      '<circle cx="712" cy="564" r="21" fill="#BDA9DC"/><circle cx="748" cy="564" r="21" fill="#BDA9DC"/><circle cx="730" cy="534" r="16" fill="#F4C76A"/></g>' +
      '<path d="M120,760 C160,720 210,724 236,762 C200,782 152,788 120,760 Z" fill="#A8D5B8"/>' +
      '<path d="M680,780 C640,740 590,744 564,782 C600,802 648,808 680,780 Z" fill="#A8D5B8"/>' +
      smSparkle(400, 130, 22, '#F4C76A', .95) + smSparkle(620, 220, 15, '#C94F83', .7) + smSparkle(170, 260, 15, '#7766A8', .6) +
      '<g><ellipse cx="618" cy="330" rx="21" ry="12" transform="rotate(-24 618 330)" fill="#7766A8"/><ellipse cx="618" cy="356" rx="21" ry="12" transform="rotate(24 618 356)" fill="#7766A8"/><rect x="614" y="334" width="8" height="18" rx="4" fill="#4A3A75"/></g>'; break;
    case 'bakery': inner =
      smBunting(20, ['#E11D48', '#34D399', '#78350F', '#F4C76A']) +
      '<rect x="0" y="0" width="800" height="30" fill="#78350F" opacity=".16"/>' +
      smSparkle(110, 330, 16, '#E11D48', .55) + smSparkle(700, 360, 16, '#34D399', .6); break;
    case 'carnival': inner =
      '<polygon points="30,0 330,1010 130,1010" fill="#F59E0B" opacity=".14"/>' +
      '<polygon points="770,0 470,1010 670,1010" fill="#F59E0B" opacity=".14"/>' +
      smBunting(16, ['#DC2626', '#1D4ED8', '#F59E0B', '#FFFFFF']) +
      smSparkle(150, 300, 19, '#DC2626', .65) + smSparkle(664, 300, 19, '#1D4ED8', .6) + smSparkle(400, 210, 15, '#F59E0B', .8); break;
    case 'crane': inner =
      '<rect x="66" y="700" width="120" height="310" fill="#334155" opacity=".14"/>' +
      '<rect x="196" y="780" width="90" height="230" fill="#334155" opacity=".10"/>' +
      /* Compact tower crane, low-left only: mast + jib top at y=402 stays
         below the subtitle (bottom ≈379), everything sits left of x=260 —
         far from the badge (x≈608–754, y≈376–521) — and the hanging beam
         (bottom y=538) clears the robot hero's head (≈636). Replaces the old
         full-height crane whose beam struck through the title and whose post
         crossed the subtitle end and the badge. */
      '<rect x="44" y="402" width="18" height="378" fill="#334155"/>' +
      '<path d="M44,478 L62,524 M62,478 L44,524 M44,566 L62,612 M62,566 L44,612 M44,654 L62,700 M62,654 L44,700" stroke="#DBEAFE" stroke-width="4"/>' +
      '<rect x="16" y="402" width="240" height="17" fill="#334155"/>' +
      '<rect x="16" y="419" width="30" height="26" fill="#334155"/>' +
      '<rect x="216" y="419" width="5" height="92" fill="#334155"/>' +
      '<rect x="206" y="511" width="25" height="12" fill="#EA580C"/>' +
      '<rect x="176" y="523" width="84" height="15" fill="#FACC15" stroke="#334155" stroke-width="3"/>' +
      '<g fill="#FFFFFF" opacity=".85"><rect x="82" y="726" width="22" height="22"/><rect x="126" y="726" width="22" height="22"/><rect x="82" y="768" width="22" height="22"/><rect x="126" y="768" width="22" height="22"/></g>' +
      /* (No ground props in this scene: the hill layer paints over the
         scene below its top contour, so low props would never render.) */
      smCloud(695, 592, .55, '#FFFFFF', .7); break;
    default: /* meadow */
      inner =
      '<circle cx="664" cy="142" r="56" fill="#FFD23F"/>' +
      smCloud(140, 168, 1, '#FFFFFF', .85) + smCloud(430, 96, .7, '#FFFFFF', .65) +
      smSparkle(96, 330, 15, '#FF8A3D', .55) + smSparkle(716, 320, 14, '#0B7A43', .4); break;
  }
  return '<div class="sm-scene"><svg viewBox="0 0 800 1000" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' + inner + '</svg></div>';
}

/* The benefit + author block at the foot of the front
   cover. When the design's hill is too light for white
   text (sand, pale mint), the lines sit on a solid ink
   strip instead (scene.benefitBg). */
function smBenefitHtml(scene, level, author) {
  var ink = scene.benefitBg ? scene.benefitStripInk : scene.benefitInk;
  var lines = '<div class="sm-benefit" style="color:' + ink + '">Sentences use Level ' + level + ' sounds + Focus Words</div>' +
    '<div class="sm-author" style="color:' + ink + '">By ' + esc(author) + '</div>';
  if (scene.benefitBg) {
    return '<div class="sm-benefit-strip" style="background:' + scene.benefitBg + '">' + lines + '</div>';
  }
  return lines;
}

/* Back-cover "What's Inside" cards (brief copy, keyed by
   activity id, printed in this fixed order). */
var SM_CARD_ORDER = ['circle', 'trace', 'builder', 'draw', 'comp', 'seq'];
var SM_CARD_COPY = {
  circle: { t: 'Read & Circle', line: function (snd) { return 'Spot and match real ' + snd.dash + ' words'; } },
  trace: { t: 'Trace & Write', line: function () { return 'Neat handwriting and letter control'; } },
  builder: { t: 'Sentence Building', line: function () { return 'Arrange words into complete sentences'; } },
  draw: { t: 'Read & Draw', line: function () { return 'Show understanding by drawing'; } },
  comp: { t: 'Picture Comprehension', line: function () { return 'Connect sentences to scenes'; } },
  seq: { t: 'Story Sequencing', line: function () { return 'Beginning, middle and end in order'; } }
};
function smCardHtml(icon, title, line) {
  return '<div class="sm-card"><div class="sm-ic">' + icon + '</div><div><h4>' + esc(title) + '</h4><p>' + esc(line) + '</p></div></div>';
}

/* Shared CSS for the v4 cover system — used by the book
   covers (bookCss) AND the KDP wrap (wrapCoverCss), so the
   printed covers and the wrap can never drift apart.
   Colours arrive inline from the design's scene palette;
   this block is pure geometry/typography. */
var SM_COVER_CSS =
  '.sm-cover { position: relative; }' +
  '.sm-scene { position: absolute; inset: 0; z-index: 0; overflow: hidden; }' +
  '.sm-scene svg { width: 100%; height: 100%; display: block; }' +
  '.sm-hill { position: absolute; left: -7mm; right: -7mm; bottom: 0; height: 35%; z-index: 0; }' +
  '.sm-hill svg { width: 100%; height: 100%; display: block; }' +
  '.sm-band { position: relative; z-index: 1; margin: 0 -7mm; font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 12.5pt; letter-spacing: 1.8px; text-align: center; padding: 3.8mm 4mm; }' +
  '.sm-sep { opacity: .5; margin: 0 1mm; }' +
  '.sm-titlewrap { position: relative; z-index: 1; margin-top: 7mm; }' +
  '.sm-title-svg { width: 100%; height: auto; display: block; }' +
  '.sm-subtitle { position: relative; z-index: 1; margin-top: 3.5mm; text-align: center; font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 17pt; }' +
  '.sm-hero { position: relative; z-index: 1; flex: 1 1 auto; display: flex; align-items: flex-end; justify-content: center; min-height: 0; margin-top: 0; }' +
  '.sm-hero-svg { width: 192mm; max-width: 100%; height: auto; display: block; margin-bottom: -3mm; }' +
  '.sm-badge { position: absolute; right: 1mm; top: 1mm; width: 37mm; height: 37mm; transform: rotate(-6deg); }' +
  '.sm-badge-star { position: absolute; inset: 0; width: 100%; height: 100%; }' +
  '.sm-badge-txt { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }' +
  '.sm-badge-num { font-family: ' + SM_SVG_FONT + '; font-weight: 700; font-size: 30pt; line-height: 1; }' +
  '.sm-badge-l1 { font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 8pt; letter-spacing: .4px; margin-top: 1mm; }' +
  '.sm-badge-l2 { font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 7.4pt; padding: .7mm 2.2mm; border-radius: 999px; margin-top: 1.2mm; }' +
  '.sm-bottom { position: relative; z-index: 1; text-align: center; padding-bottom: 3mm; }' +
  '.sm-benefit-strip { display: inline-block; border-radius: 3mm; padding: 2.4mm 5mm 2.8mm; }' +
  '.sm-benefit { font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 13.5pt; }' +
  '.sm-author { font-family: ' + SM_TXT_FONT + '; font-weight: 700; font-size: 12pt; margin-top: 1.6mm; letter-spacing: .4px; }' +
  /* back cover */
  '.sm-back { position: relative; }' +
  '.bk-back h2.sm-b-head { position: relative; z-index: 1; font-family: ' + SM_SVG_FONT + '; font-weight: 700; font-size: 20.5pt; line-height: 1.22; margin: 6mm 2mm 0; }' +
  '.sm-b-strip { position: relative; z-index: 1; height: 4.5mm; margin: 0 -7mm; }' +
  '.sm-b-sub { position: relative; z-index: 1; font-family: ' + SM_TXT_FONT + '; font-size: 11.5pt; line-height: 1.45; margin: 3mm 5mm 0; }' +
  '.sm-grid { position: relative; z-index: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; margin-top: 6mm; text-align: left; }' +
  '.sm-card { background: #ffffff; border: 2.2px solid ' + SM_INK + '; border-radius: 3.5mm; box-shadow: .9mm .9mm 0 rgba(22,43,77,.16); padding: 3.2mm 3.6mm; display: flex; gap: 3mm; align-items: flex-start; }' +
  '.sm-card .sm-ic { font-size: 15pt; line-height: 1.25; }' +
  '.sm-card h4 { font-family: ' + SM_SVG_FONT + '; font-weight: 600; font-size: 12pt; margin: 0 0 .8mm; color: ' + SM_INK + '; }' +
  '.sm-card p { font-size: 9.6pt; line-height: 1.35; margin: 0; color: #3c546e; font-family: ' + SM_TXT_FONT + '; }' +
  '.sm-bonus { position: relative; z-index: 1; margin-top: 10mm; border-radius: 3mm; padding: 3.4mm 5mm; font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 10.8pt; text-align: center; }' +
  '.sm-peek { position: absolute; right: 4mm; top: -12.5mm; width: 14.5mm; }' +
  '.sm-peek svg { width: 100%; height: auto; display: block; }' +
  '.sm-b-bottom { position: relative; z-index: 1; display: flex; gap: 5mm; align-items: flex-end; margin-top: auto; text-align: left; padding-top: 5mm; }' +
  '.sm-b-left { flex: 1; }' +
  '.sm-series { font-family: ' + SM_TXT_FONT + '; font-weight: 800; font-size: 10.5pt; letter-spacing: 1.3px; }' +
  '.sm-authornote { font-family: ' + SM_TXT_FONT + '; font-size: 9.8pt; line-height: 1.5; margin: 1.8mm 0 0; }' +
  '.sm-copy { margin-top: 2.6mm; opacity: .8; }' +
  '.sm-b-band { position: relative; z-index: 1; height: 5mm; margin: 4mm -7mm 0; }' +
  /* wrap adaptations (same components, inch geometry) */
  '.kdp-wrap .sm-hill { left: 0; right: 0; }' +
  '.kdp-wrap .smw-front, .kdp-wrap .smw-back { padding: 0; position: relative; overflow: hidden; text-align: center; }' +
  '.kdp-wrap .smw-in { position: relative; z-index: 1; height: 100%; box-sizing: border-box; display: flex; flex-direction: column; padding: 0.45in 0.4in; }' +
  '.kdp-wrap .smw-front .smw-in { padding-right: 0.425in; }' +
  '.kdp-wrap .smw-back .smw-in { padding-left: 0.425in; }' +
  '.kdp-wrap .smw-front .sm-band { margin: -0.45in -0.425in 0 -0.4in; font-size: 12pt; padding: 0.14in 0.2in; }' +
  '.kdp-wrap .smw-back .sm-b-strip { margin: -0.45in -0.4in 0 -0.425in; height: 0.16in; }' +
  '.kdp-wrap .sm-titlewrap { margin-top: 0.24in; }' +
  '.kdp-wrap .sm-subtitle { font-size: 16pt; margin-top: 0.12in; }' +
  '.kdp-wrap .sm-hero-svg { width: 6.75in; margin-bottom: -0.12in; }' +
  '.kdp-wrap .sm-badge { width: 1.45in; height: 1.45in; top: 0.03in; right: 0.05in; }' +
  '.kdp-wrap .sm-badge-num { font-size: 31pt; }' +
  '.kdp-wrap .sm-badge-l1, .kdp-wrap .sm-badge-l2 { font-size: 8.2pt; }' +
  '.kdp-wrap .sm-benefit { font-size: 13pt; }' +
  '.kdp-wrap .sm-author { font-size: 11.5pt; }' +
  '.kdp-wrap .sm-b-head { font-family: ' + SM_SVG_FONT + '; font-weight: 700; font-size: 17.5pt; line-height: 1.22; margin: 0.2in 0.1in 0; }' +
  '.kdp-wrap .sm-b-sub { font-size: 10.5pt; margin: 0.1in 0.2in 0; }' +
  '.kdp-wrap .sm-grid { gap: 0.1in; margin-top: 0.2in; }' +
  '.kdp-wrap .sm-card { padding: 0.1in 0.12in; border-radius: 0.12in; }' +
  '.kdp-wrap .sm-card h4 { font-size: 11pt; }' +
  '.kdp-wrap .sm-card p { font-size: 8.8pt; }' +
  '.kdp-wrap .sm-card .sm-ic { font-size: 13pt; }' +
  '.kdp-wrap .sm-bonus { margin-top: 0.38in; font-size: 10pt; padding: 0.12in 0.16in; }' +
  '.kdp-wrap .sm-peek { width: 0.55in; top: -0.45in; right: 0.15in; }' +
  '.kdp-wrap .sm-b-bottom { padding-top: 0.18in; }' +
  '.kdp-wrap .sm-series { font-size: 9.5pt; }' +
  '.kdp-wrap .sm-authornote { font-size: 9pt; }' +
  '.kdp-wrap .barcode-box { margin: 0; flex: none; }' +
  '';

/* The retail cover template (v4) — the COVER-BRIEF2
   structure for every design: credential band · sticker
   title · subtitle · ONE hero scene · ONE badge · benefit
   + author on the ground band. */
function coverPage(data, opts, design) {
  var scene = sceneFor(design, opts);
  var snd = smSoundFor(data.level);
  var totalItems = (data.sections || []).reduce(function (a, s) { return a + s.items.length; }, 0);
  var author = (opts && opts.business) || 'Songlap Deals';
  return '<div class="bk-page bk-cover sm-cover" style="background:' + design.coverBg + '">' +
    smSceneSvg(design) +
    smHillSvg(scene) +
    '<div class="sm-band" style="background:' + scene.band + ';color:' + scene.bandText + '">LEVEL ' + data.level +
    ' <span class="sm-sep">|</span> <span style="color:' + scene.bandHi + '">' + snd.band + '</span>' +
    ' <span class="sm-sep">|</span> AGES 4–7</div>' +
    '<div class="sm-titlewrap">' + smTitleSvg(data.title, scene, design.headerBg || SM_INK) + '</div>' +
    '<div class="sm-subtitle" style="color:' + scene.titleA + '">Read, Trace &amp; Build Words — Decodable ' + snd.dash + ' Practice</div>' +
    '<div class="sm-hero">' + smHeroSvg(data.level, design) + smBadgeHtml(totalItems, scene) + '</div>' +
    '<div class="sm-bottom">' + smBenefitHtml(scene, data.level, author) + '</div>' +
    '</div>';
}

function belongsToPage(data, opts, design) {
  return '<div class="bk-page bk-front"><div class="cov-frame">' +
    '<div class="cov-motif">' + esc(design.motif || '📚') + '</div>' +
    '<h2>This book belongs to</h2>' +
    '<div class="belong-name">' + esc(data.childName || '') + '</div>' +
    '<p>My reading level: <b>' + esc(data.levelName) + '</b></p>' +
    '<p style="margin-top:4mm">When I finish this book, I will be a stronger reader — sentences use Level sounds + Focus Words!</p>' +
    '<div class="front-small">© ' + esc(opts.business || 'Songlap Deals') + '. ' +
    'The finished books made with this tool may be sold; the tool itself must never be shared or resold.</div>' +
    '</div></div>';
}

/* The level's patterns text without its "(…)" example
   list — for sentences that wrap the patterns in their
   own parentheses, so the book never prints nested
   "(Short-A CVC words (cat, jam, map…))" (audit D4). */
function patternsShort(patterns) {
  return String(patterns || '').replace(/\s*\([^)]*\)/g, '');
}

function howToPage(data, opts) {
  var lis = data.sections.map(function (s) {
    return '<li><b>' + esc(s.activity.name) + '.</b> ' + esc(s.activity.how || '') + '</li>';
  }).join('');
  return '<div class="bk-page bk-howto"><h2>How to use this book</h2>' +
    '<p><b>For parents and teachers:</b> this is a decodable reader. Sentences use Level sounds + Focus Words: the phonics patterns for ' +
    esc(data.levelName) + ' (' + esc(patternsShort(data.patterns)) + ') plus the Focus Words on the next page. The three pictures on each strip are near-misses from the same group, so the words should be read. Note: Picture Comprehension questions are read aloud by an adult.</p>' +
    '<h3 style="margin:4mm 0 2mm">The activities</h3><ul>' + lis + '</ul>' +
    '<p style="margin-top:4mm">Colour a star on the Progress Tracker for every page finished. The Super Reader Certificate at the back celebrates finishing the whole book. Answer keys for activities with set answers are at the back, in the same order as the pages.</p>' +
    '</div>';
}

function focusWordsPage(data, opts) {
  var words = data.focusWords.map(function (w) {
    return '<span class="focus-word">' + esc(w) + '</span>';
  }).join('');
  return '<div class="bk-page bk-focus"><h2>Focus Words</h2>' +
    '<p class="focus-note">These little words appear again and again in this book. Some of them cannot be sounded out yet — learn them by heart, then spot them in the sentences!</p>' +
    '<div class="focus-grid">' + words + '</div>' +
    '<p class="focus-note"><b>Sounds in this book:</b> ' + esc(data.patterns) +
    /* Level 1 has no levels before it (audit D4) */
    (data.level > 1 ? ' — plus sounds from earlier levels.' : '.') + '</p>' +
    '</div>';
}

/* ---------- tracker / certificate / keys / back ---------- */

function trackerPage(data, sectionPageCounts, opts) {
  var n = 0;
  var stops = sectionPageCounts.map(function (sp) {
    var stars = '';
    for (var i = 0; i < sp.count; i++) {
      n++;
      stars += '<span class="tstar' + (n % 2 === 0 ? ' dip' : '') + '"><span class="ts-star">☆</span>' +
        '<span class="ts-num">' + n + '</span></span>';
    }
    return '<div class="track-stop">' + esc(sp.name) + '</div>' +
      '<div class="track-path">' + stars + '</div>';
  }).join('');
  return '<div class="bk-page bk-track"><h2>My Phonics Adventure</h2>' +
    '<p class="track-sub">Follow the star path through your book! Colour one star every time you finish a page. ' +
    'Reach the last star to earn your Super Reader Certificate!</p>' +
    stops + '</div>';
}

function certificatePage(data, opts, design) {
  var sealLevel = 'LEVEL ' + data.level + ' MASTER';
  var sealSkill = (LEVELS_SHORT[data.level - 1] || '').toUpperCase();
  return '<div class="bk-page bk-cert"><div class="cert-frame"><div class="cert-frame-in">' +
    '<span class="cert-ribbon">★ SUPER READER CERTIFICATE ★</span>' +
    '<div class="cov-motif" style="font-size:32pt;margin:5mm 0 0">' + esc(design.motif || '📚') + '</div>' +
    '<h2>Super Reader!</h2>' +
    '<div class="cert-sub">This certificate is proudly presented to</div>' +
    '<div class="cert-name">' + esc(data.childName || '') + '</div>' +
    '<div class="cert-namelabel">READER’S NAME</div>' +
    '<p style="font-size:12pt;margin-top:6mm">for finishing <b>' + esc(data.title) + '</b><br>(' + esc(data.levelName) + ') and reading every word!</p>' +
    '<div class="cert-seal"><span class="seal-star">★</span>' +
    '<span class="seal-l1">' + esc(sealLevel) + '</span>' +
    '<span class="seal-l2">' + esc(sealSkill) + '</span></div>' +
    '<div class="cert-cols"><div class="cert-col">Date</div><div class="cert-col">Parent / Teacher Signature</div></div>' +
    '<div class="cov-biz" style="margin-top:8mm">' + esc(opts.business || 'Songlap Deals') + '</div>' +
    '</div></div></div>';
}

function answerKeyPages(data, opts, keys) {
  var pages = [];
  (keys || data.answerKeys).forEach(function (k) {
    for (var i = 0; i < k.entries.length; i += 36) {
      var part = k.entries.slice(i, i + 36).map(function (e, j) {
        return '<li>' + esc(e) + '</li>';
      }).join('');
      pages.push('<div class="bk-page bk-keys"><h2>Answer Key — ' + esc(k.activity.name) + '</h2>' +
        '<ol start="' + (i + 1) + '">' + part + '</ol></div>');
    }
  });
  return pages;
}

function barcodeHtml(data) {
  var seedStr = String(data.id || 'PHONICS');
  var widths = [0.5, 0.9, 1.4];
  var bars = '';
  for (var i = 0; i < 34; i++) {
    var code = seedStr.charCodeAt(i % seedStr.length) + i * 7;
    bars += '<span class="bar" style="width:' + widths[code % 3] + 'mm"></span>';
  }
  return '<div class="bk-barcode"><div class="bars">' + bars + '</div>' +
    '<div class="bc-label">' + esc(data.id) + '</div></div>';
}

/* A miniature of one section's first item, rendered from
   the book's ACTUAL generated content — the publisher
   "look inside" snapshots on the back cover. */
function backPreviewHtml(section) {
  var it = section.items && section.items[0];
  if (!it) return '';
  var inner = '';
  if (it.type === 'circle') {
    inner = '<div class="bp-sent">' + esc(it.sentence) + '</div><div class="bp-pics">' +
      it.options.map(function (o) { return '<span class="pic-box"><span class="pic">' + picHtml(o.e) + '</span></span>'; }).join('') + '</div>';
  } else if (it.type === 'builder') {
    inner = '<div class="bp-pics"><span class="pic-box"><span class="pic">' + picHtml(it.pic.e) + '</span></span></div>' +
      '<div class="bp-sent" style="margin-top:1.5mm">' + esc(it.blanked) + '</div>';
  } else if (it.type === 'draw') {
    inner = '<div class="bp-sent">' + esc(it.sentence) + '</div><div class="bp-frame"></div>';
  } else if (it.type === 'trace') {
    inner = '<div class="bp-sent">Trace it, then write it:</div><div class="bp-trace">' + esc(it.sentence) + '</div>';
  } else if (it.type === 'comp') {
    inner = '<div class="bp-pics">' + String(it.scene || '').split(/\s+/)
      .filter(function (t) { return t.length > 0; }).slice(0, 3)
      .map(function (t) { return '<span class="pic-box"><span class="pic">' + picHtml(t) + '</span></span>'; }).join('') + '</div>' +
      '<div class="bp-sent" style="margin-top:1.5mm">' + esc(String(it.passage || '').slice(0, 64)) + '…</div>';
  } else if (it.type === 'seq') {
    inner = '<div class="bp-pics">' + it.printed.map(function (st) {
      return '<span class="pic-box"><span class="pic">' + picHtml(st.pic) + '</span></span>';
    }).join('') + '</div><div class="bp-sent" style="margin-top:1.5mm">' + esc(it.title) + '</div>';
  } else {
    return '';
  }
  return '<div class="bp-name">' + esc(section.activity.name) + '</div>' + inner;
}

function backCoverPage(data, opts) {
  var design = (opts && opts.design) || {};
  var scene = sceneFor(design, opts);
  var snd = smSoundFor(data.level);
  var author = (opts && opts.business) || 'Songlap Deals';
  /* "What's Inside" — the brief's six cards in fixed
     order, built from the sections this book actually
     has; any extra (custom) section is appended with its
     own name so the cover never promises missing content
     or hides real content. */
  var byId = {};
  (data.sections || []).forEach(function (s) { byId[s.activity.id] = s; });
  var cards = '';
  SM_CARD_ORDER.forEach(function (id) {
    if (!byId[id]) return;
    var c = SM_CARD_COPY[id];
    cards += smCardHtml(ACT_ICONS[id] || '⭐', c.t, c.line(snd));
  });
  (data.sections || []).forEach(function (s) {
    if (SM_CARD_ORDER.indexOf(s.activity.id) !== -1) return;
    cards += smCardHtml(ACT_ICONS[s.activity.id] || '⭐', s.activity.name,
      s.items.length + (s.items.length === 1 ? ' activity' : ' activities') + ' in this book');
  });
  var copyLine = '© ' + author + '. ' +
    'The finished books made with this tool may be sold by the buyer; the tool itself must never be shared or resold.' +
    (data.bookCode ? ' Book code: ' + data.bookCode + '.' : '') +
    (data.pack === 'illustrated'
      ? ' Picture artwork: Noto Emoji (Apache License 2.0, Google) · Twemoji (CC BY 4.0, Twitter) · Fluent Emoji (MIT, Microsoft).'
      : '') +
    (data.pack === 'storybook'
      ? ' Storybook pictures are original illustrations created for PhonicsStrip Studio Pro; any fallback artwork: Noto Emoji (Apache License 2.0, Google) · Twemoji (CC BY 4.0, Twitter) · Fluent Emoji (MIT, Microsoft).'
      : '');
  return '<div class="bk-page bk-back sm-back" style="background:' + (design.coverBg || '#EAF6FF') + '">' +
    '<div class="sm-b-strip" style="background:' + scene.band + '"></div>' +
    '<h2 class="sm-b-head" style="color:' + scene.titleA + '">Help Your Child Master <span style="color:' + scene.titleB + '">' +
    snd.dash + '</span> Reading — Without Frustration!</h2>' +
    '<p class="sm-b-sub" style="color:' + (design.coverText || SM_INK) + '">Designed for ages 4–7, this workbook builds real reading confidence step by step — one sound at a time.</p>' +
    '<div class="sm-grid">' + cards + '</div>' +
    '<div class="sm-bonus" style="background:' + scene.badge + ';color:' + scene.badgeText + '">' +
    '<span class="sm-peek">' + smMascotSvg(data.level, design) + '</span>' +
    '★ Adventure Progress Tracker &nbsp;•&nbsp; ★ Completion Certificate &nbsp;•&nbsp; ★ Answer Key Included</div>' +
    '<div class="sm-b-bottom"><div class="sm-b-left">' +
    '<div class="sm-series" style="color:' + scene.titleA + '">LEVEL ' + data.level + ' OF THE EARLY PHONICS SERIES</div>' +
    '<p class="sm-authornote" style="color:' + (design.coverText || SM_INK) + '"><b>' + esc(author) + '</b> creates structured, kid-friendly workbooks that make early reading feel like a game — every page a small win your child can finish and feel proud of.</p>' +
    '<div class="back-copy sm-copy">' + esc(copyLine) + '</div>' +
    '</div>' +
    /* KDP stamps the real ISBN barcode in the lower-right
       of the back cover — this zone stays pure white and
       completely clear of text, previews and logos. */
    '<div class="bk-barcode-zone"><span>ISBN BARCODE AREA</span></div>' +
    '</div>' +
    '<div class="sm-b-band" style="background:' + scene.hill + '"></div>' +
    '</div>';
}

/* ---------- whole book ---------- */

/* The "Great Job!" pad page: an unnumbered filler page
   (celebration + ruled writing/drawing space) inserted
   before the back cover when the buyer enables it to
   make an odd page count even for KDP. */
function padPage(data, opts) {
  return '<div class="bk-page bk-pad"><div class="pad-star">★</div>' +
    '<h2>Great Job!</h2>' +
    '<p>You finished the activities in this book — amazing reading!<br>' +
    'Use this page for extra drawing and writing about your favourite story.</p>' +
    '<div class="pad-lines"></div></div>';
}

/*
 * buildBook(bookData, opts) -> { html, pageCount, keys,
 *   interiorHtml, interiorPageCount }
 * opts: { trim ('letter'|'a4'|'8.5x10'), design (object),
 *   cover (default on), backCover (default on), inkSaver,
 *   bw, business, padPage }
 * interiorHtml is the book WITHOUT its front/back cover
 * pages (belongs-to page onward) — the file KDP wants as
 * the interior PDF, separate from the wrap cover.
 */
function buildBook(data, opts) {
  opts = opts || {};
  opts.trim = opts.trim || 'letter';
  var design = opts.design || {};
  var pages = [];
  var numbered = [];
  var isCover = [];
  function push(html, num, cover) { pages.push(html); numbered.push(!!num); isCover.push(!!cover); }
  if (opts.cover !== false) push(coverPage(data, opts, design), false, true);
  push(belongsToPage(data, opts, design), true);
  push(howToPage(data, opts), true);
  push(focusWordsPage(data, opts), true);
  var sectionPageCounts = [];
  var sectionsPrinted = [];
  data.sections.forEach(function (s) {
    var res = paginateSection(s, data, opts);
    sectionPageCounts.push({ name: s.activity.name, count: res.pages.length });
    sectionsPrinted.push({ section: s, printed: res.printed });
    res.pages.forEach(function (p) { push(p, true); });
  });
  /* the printed keys are derived from the printed items in
     printed order — not from the section arrays — so what
     the key page says is exactly what the pages show */
  var printedKeys = keysFromPrinted(sectionsPrinted);
  push(trackerPage(data, sectionPageCounts, opts), true);
  push(certificatePage(data, opts, design), true);
  answerKeyPages(data, opts, printedKeys).forEach(function (p) { push(p, true); });
  /* pad page: only when it actually makes the count even */
  var hasBack = opts.backCover !== false;
  if (opts.padPage && (pages.length + (hasBack ? 1 : 0)) % 2 === 1) {
    push(padPage(data, opts), false);
  }
  if (hasBack) push(backCoverPage(data, opts), false, true);
  /* page numbers in a small decorative circle on every
     interior page (covers stay clean). Every page string
     ends with the page div's closing tag, so the badge is
     inserted just inside it. */
  var n = 0;
  var out = pages.map(function (html, i) {
    if (!numbered[i]) return html;
    n++;
    var badge = '<div class="pg-num"><span>' + n + '</span></div>';
    return html.slice(0, html.length - '</div>'.length) + badge + '</div>';
  });
  var interior = out.filter(function (html, i) { return !isCover[i]; });
  return {
    html: out.join('\n'), pageCount: pages.length, keys: printedKeys,
    interiorHtml: interior.join('\n'), interiorPageCount: interior.length
  };
}

/* estimatePageCount(data, opts) — the book's page count
   WITHOUT building any HTML: same pagination, same front
   and back matter, same key-page chunking as buildBook.
   Powers the studio's live Print-Check panel. */
function estimatePageCount(data, opts) {
  opts = opts || {};
  var count = 0;
  if (opts.cover !== false) count += 1;
  count += 3; // belongs-to + how-to + focus words
  var sectionsPrinted = [];
  data.sections.forEach(function (s) {
    var res = paginateSection(s, data, opts);
    count += res.pages.length;
    sectionsPrinted.push({ section: s, printed: res.printed });
  });
  count += 2; // tracker + certificate
  keysFromPrinted(sectionsPrinted).forEach(function (k) {
    count += Math.ceil(k.entries.length / 36);
  });
  if (opts.padPage && (count + (opts.backCover !== false ? 1 : 0)) % 2 === 1) count += 1;
  if (opts.backCover !== false) count += 1;
  return count;
}

/* Contents page for a combined Series Builder book.
   booksMeta: [{ n, levelName, designName, pages }] */
function seriesContentsPage(seriesTitle, booksMeta, childName, business) {
  var rows = booksMeta.map(function (b) {
    return '<div class="contents-row"><span><span class="c-book">Book ' + b.n + '</span> · ' +
      esc(b.levelName) + '</span><span class="c-meta">' + esc(b.designName) + ' · ' + b.pages + ' pages</span></div>';
  }).join('');
  return '<div class="bk-page bk-contents"><h2>' + esc(seriesTitle) + '</h2>' +
    '<div class="contents-sub">A series of ' + booksMeta.length + ' decodable reading books' +
    (childName ? ' for <b>' + esc(childName) + '</b>' : '') + ' — read them in order; every book keeps all the sounds from the books before it.</div>' +
    rows +
    '<div class="contents-sub" style="margin-top:6mm">Created with PhonicsStrip Studio Pro · ' + esc(business || 'Songlap Deals') + '</div></div>';
}

/* Prefix every selector in a book stylesheet with a scope
   class, so several differently-designed books can share
   one combined document (Series Builder). The @page rule
   is dropped — the caller supplies one for the series. */
function scopeCss(css, scope) {
  var noPage = String(css).replace(/@page\s*{[^}]*}/, '');
  return noPage.split('}').map(function (chunk) {
    var i = chunk.indexOf('{');
    if (i === -1) return chunk;
    var sel = chunk.slice(0, i).trim();
    if (!sel) return chunk;
    var scoped = sel.split(',').map(function (s) { return scope + ' ' + s.trim(); }).join(', ');
    return scoped + ' ' + chunk.slice(i);
  }).join('}');
}

/* ---------- KDP wrap cover ---------- */

var WRAP_PAPER_FACTORS = { white: 0.002252, cream: 0.0025 };
var WRAP_BLEED_IN = 0.125;
/* KDP spine text: only books of 80+ pages may carry it
   (KDP's own threshold) — and even then the rotated line
   must fit inside the spine, so the size shrinks to fit
   below. Thin books print a clean, text-free spine. */
var WRAP_SPINE_TEXT_MIN_PAGES = 80;

/* wrapCoverDims(pageCount, paper, trimId) — pure maths.
   trimId: '8.5x11' (default), '8.5x10' or 'a4' (8.27 x 11.69). */
function wrapCoverDims(pageCount, paper, trimId) {
  var factor = WRAP_PAPER_FACTORS[paper] || WRAP_PAPER_FACTORS.white;
  var trimW = trimId === 'a4' ? 8.27 : 8.5;
  var trimH = trimId === 'a4' ? 11.69 : (trimId === '8.5x10' ? 10 : 11);
  var spine = Math.round(pageCount * factor * 1000) / 1000;
  var totalWidth = Math.round((WRAP_BLEED_IN + trimW + spine + trimW + WRAP_BLEED_IN) * 1000) / 1000;
  var totalHeight = Math.round((trimH + 2 * WRAP_BLEED_IN) * 1000) / 1000;
  return {
    pageCount: pageCount, paper: paper || 'white', factor: factor,
    trimW: trimW, trimH: trimH, bleed: WRAP_BLEED_IN,
    spineIn: spine, totalWidthIn: totalWidth, totalHeightIn: totalHeight
  };
}

function wrapCoverCss(design, dims) {
  var d = design;
  return '' +
  '@page { size: ' + dims.totalWidthIn + 'in ' + dims.totalHeightIn + 'in; margin: 0; }' +
  'body { margin: 0; font-family: ' + d.cellFont + '; }' +
  '.kdp-wrap { display: flex; width: ' + dims.totalWidthIn + 'in; height: ' + dims.totalHeightIn + 'in; background: ' + d.coverBg + '; color: ' + d.coverText + '; }' +
  '.wrap-back, .wrap-front { width: ' + (dims.trimW + dims.bleed) + 'in; box-sizing: border-box; padding: 0.45in 0.4in; text-align: center; }' +
  '.wrap-back { padding-left: ' + (dims.bleed + 0.3) + 'in; }' +
  '.wrap-front { padding-right: ' + (dims.bleed + 0.3) + 'in; }' +
  '.wrap-spine { width: ' + dims.spineIn + 'in; background: ' + d.headerBg + '; color: ' + d.headerText + '; display: flex; align-items: center; justify-content: center; overflow: hidden; }' +
  '.wrap-spine span { writing-mode: vertical-rl; font-family: ' + d.headerFont + '; font-size: 10pt; letter-spacing: 1px; white-space: nowrap; }' +
  '.kdp-wrap .card { background: ' + d.cardBg + '; color: ' + d.cellText + '; border: 3px solid ' + d.accent + '; border-radius: 14px; padding: 0.3in 0.3in 0.25in; }' +
  '.kdp-wrap h1 { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 30pt; line-height: 1.15; margin: 0.1in 0; }' +
  '.kdp-wrap h2 { font-family: ' + d.headerFont + '; font-size: 14pt; font-weight: normal; margin: 0 0 0.12in; }' +
  '.kdp-wrap .motif { font-size: 46pt; line-height: 1.2; }' +
  '.kdp-wrap .cluster { font-size: 19pt; letter-spacing: 6px; margin-top: 0.05in; }' +
  '.kdp-wrap .badge { display: inline-block; background: ' + d.headerBg + '; color: ' + d.headerText + '; font-size: 9pt; font-weight: bold; letter-spacing: 2.5px; padding: 0.07in 0.25in; border-radius: 999px; margin: 0 0.035in; }' +
  '.kdp-wrap .badge.alt { background: ' + d.accent + '; color: #ffffff; }' +
  '.kdp-wrap .badge.dec { background: ' + d.cardBg + '; color: ' + d.headerBg + '; border: 2px solid ' + d.headerBg + '; }' +
  '.kdp-wrap .plate { background: ' + d.accent + '; border-radius: 16px; padding: 0.07in; margin-top: 0.18in; }' +
  '.kdp-wrap .plate-in { background: ' + d.cardBg + '; border-radius: 12px; padding: 0.22in 0.2in 0.18in; }' +
  '.kdp-wrap .tiles { margin-top: 0.22in; }' +
  '.kdp-wrap .tile { display: inline-block; background: ' + d.cardBg + '; border: 2px solid ' + d.cellBorder + '; border-radius: 10px; width: 0.62in; height: 0.62in; line-height: 0.62in; font-size: 20pt; margin: 0 0.04in; }' +
  '.kdp-wrap .inside { text-align: left; font-size: 11.5pt; line-height: 1.9; list-style: none; margin: 0.1in 0; padding: 0; }' +
  '.kdp-wrap .blurb { font-size: 11.5pt; line-height: 1.6; text-align: left; }' +
  '.kdp-wrap .thanks { font-family: ' + d.headerFont + '; color: ' + d.headerBg + '; font-size: 14pt; margin-top: 0.22in; }' +
  '.kdp-wrap .barcode-box { background: #ffffff; width: 2.25in; height: 1.45in; margin: 0.3in 0 0 auto; border: 1px solid #cccccc; display: flex; align-items: center; justify-content: center; font-size: 8.5pt; color: #666666; }' +
  '.kdp-wrap .promise { font-family: ' + d.headerFont + '; font-size: 15pt; color: ' + d.headerBg + '; margin-bottom: 0.12in; }' +
  '.kdp-wrap .benefit { font-size: 11pt; font-weight: bold; letter-spacing: 1.5px; margin-top: 0.14in; color: ' + d.headerBg + '; }' +
  '.kdp-wrap .biz { font-size: 10pt; letter-spacing: 1px; margin-top: 0.22in; }' +
  '.kdp-wrap .hero { margin-top: 0.16in; }' +
  '.kdp-wrap .stairs { display: flex; align-items: flex-end; justify-content: center; gap: 0.045in; margin-top: 0.16in; }' +
  '.kdp-wrap .wstair { flex: 0 0 0.52in; display: flex; align-items: flex-end; justify-content: center; border: 2px solid ' + d.headerBg + '; color: ' + d.headerBg + '; background: ' + d.cellBg + '; border-radius: 4px 4px 0 0; font-size: 8pt; padding-bottom: 0.03in; box-sizing: border-box; }' +
  '.kdp-wrap .wstair.cur { background: ' + d.headerBg + '; color: ' + d.headerText + '; font-weight: bold; }' +
  '.kdp-wrap .stairs-cap { font-size: 9.5pt; margin-top: 0.08in; }' +
  SM_COVER_CSS;
}

/* meta: { title, subtitle, author, levelLine, level (1-8,
   optional — draws the back-cover staircase), insideList:
   [strings], blurb }
   pack (optional): a picture-pack object — its deco set
   replaces the design's cover decorations, as in the book.
   The wrap follows the same master template as the book
   covers: series badge · level badge · motif + cluster ·
   title plate · hero row · badges · tiles · brand. */
function wrapCoverHtml(meta, design, dims, pack) {
  /* v4: the wrap uses the SAME cover system as the book —
     front panel = the front cover (band · sticker title ·
     hero scene · badge · benefit + author on the hill),
     back panel = the back cover (headline · What's Inside
     cards · bonus strip · series/author · clear barcode
     box). `pack` is accepted for signature compatibility;
     the new system needs no emoji deco. */
  var level = (meta.level >= 1 && meta.level <= 8) ? meta.level : 1;
  var scene = sceneFor(design, null);
  var snd = smSoundFor(level);
  var author = meta.author || '';
  /* What's Inside cards from the wrap maker's inside list
     ("Name (count)" strings), matched to the brief's card
     copy by activity name, in the brief's fixed order. */
  var alias = [
    ['circle', /^Read & Circle/], ['trace', /^Trace/], ['builder', /^Sentence Build/],
    ['draw', /^Read & Draw/], ['comp', /^Picture Comprehension/], ['seq', /^Story Sequencing/]
  ];
  var found = {};
  var extras = [];
  (meta.insideList || []).forEach(function (s) {
    var hit = null;
    alias.forEach(function (pair) { if (!hit && pair[1].test(s)) hit = pair[0]; });
    if (hit) found[hit] = s; else extras.push(s);
  });
  var cards = '';
  SM_CARD_ORDER.forEach(function (id) {
    if (!found[id]) return;
    var c = SM_CARD_COPY[id];
    cards += smCardHtml(ACT_ICONS[id] || '⭐', c.t, c.line(snd));
  });
  extras.forEach(function (s) {
    cards += smCardHtml('⭐', String(s).replace(/\s*\(\d+\)\s*$/, ''), 'Activities from this book');
  });
  /* spine text (KDP rule): no spine text under 80 pages.
     At 80+ pages the size is capped so the line stays
     thinner than the spine AND its run stays inside the
     wrap height, however long the title is. The outer
     geometry (wrapCoverDims) never changes. */
  var spineText = String(meta.title || '') + ' · ' + String(author);
  var spineHtml = '<div class="wrap-spine"></div>';
  if (dims.pageCount >= WRAP_SPINE_TEXT_MIN_PAGES) {
    var spinePt = Math.floor(Math.min(10,
      dims.spineIn * 72 * 0.8,
      (dims.totalHeightIn - 0.6) * 72 / (0.55 * Math.max(spineText.length, 1))) * 2) / 2;
    if (spinePt >= 5) {
      spineHtml = '<div class="wrap-spine"><span style="font-size:' + spinePt + 'pt">' + esc(spineText) + '</span></div>';
    }
  }
  var backHtml = '<div class="wrap-back smw-back" style="background:' + design.coverBg + '">' +
    smHillSvg(scene) +
    '<div class="smw-in">' +
    '<div class="sm-b-strip" style="background:' + scene.band + '"></div>' +
    '<div class="sm-b-head" style="color:' + scene.titleA + '">Help Your Child Master <span style="color:' + scene.titleB + '">' +
    snd.dash + '</span> Reading — Without Frustration!</div>' +
    '<p class="sm-b-sub" style="color:' + design.coverText + '">Designed for ages 4–7, this workbook builds real reading confidence step by step — one sound at a time.</p>' +
    '<div class="sm-grid">' + cards + '</div>' +
    '<div class="sm-bonus" style="background:' + scene.badge + ';color:' + scene.badgeText + '">' +
    '<span class="sm-peek">' + smMascotSvg(level, design) + '</span>' +
    '★ Adventure Progress Tracker &nbsp;•&nbsp; ★ Completion Certificate &nbsp;•&nbsp; ★ Answer Key Included</div>' +
    '<div class="sm-b-bottom"><div class="sm-b-left">' +
    '<div class="sm-series" style="color:' + scene.titleA + '">LEVEL ' + level + ' OF THE EARLY PHONICS SERIES</div>' +
    '<p class="sm-authornote" style="color:' + design.coverText + '"><b>' + esc(author) + '</b> creates structured, kid-friendly workbooks that make early reading feel like a game — every page a small win your child can finish and feel proud of.</p>' +
    (meta.bookCode ? '<p class="sm-authornote" style="color:' + design.coverText + '">Book code: ' + esc(meta.bookCode) + '</p>' : '') +
    '</div>' +
    /* the barcode box stays completely clear: KDP prints
       the real ISBN barcode over this white zone */
    '<div class="barcode-box"></div>' +
    '</div>' +
    '</div></div>';
  var frontHtml = '<div class="wrap-front smw-front" style="background:' + design.coverBg + '">' +
    smSceneSvg(design) +
    smHillSvg(scene) +
    '<div class="smw-in">' +
    '<div class="sm-band" style="background:' + scene.band + ';color:' + scene.bandText + '">LEVEL ' + level +
    ' <span class="sm-sep">|</span> <span style="color:' + scene.bandHi + '">' + snd.band + '</span>' +
    ' <span class="sm-sep">|</span> AGES 4–7</div>' +
    '<div class="sm-titlewrap">' + smTitleSvg(meta.title, scene, design.headerBg || SM_INK) + '</div>' +
    '<div class="sm-subtitle" style="color:' + scene.titleA + '">Read, Trace &amp; Build Words — Decodable ' + snd.dash + ' Practice</div>' +
    '<div class="sm-hero">' + smHeroSvg(level, design) + smBadgeHtml(meta.totalItems || 0, scene) + '</div>' +
    '<div class="sm-bottom">' + smBenefitHtml(scene, level, author) + '</div>' +
    '</div></div>';
  return '<div class="kdp-wrap smw">' + backHtml + spineHtml + frontHtml + '</div>';
}

/*
 * listingKitFor(data, facts) — Listing Kit (lite): KDP and
 * Etsy/TpT listing copy generated from the BUILT BOOK's
 * real facts only (level, patterns, page count, activities,
 * focus words, trim). No income claims, no invented
 * numbers. facts: { pageCount, trimLabel, business }
 */
function listingKitFor(data, facts) {
  facts = facts || {};
  var pageCount = facts.pageCount || 0;
  var trimLabel = facts.trimLabel || '8.5×11 in';
  var actNames = data.sections.map(function (s) { return s.activity.name; });
  var totalItems = data.sections.reduce(function (a, s) { return a + s.items.length; }, 0);
  var actList = data.sections.map(function (s) {
    return s.activity.name + ' (' + s.items.length + ')';
  }).join(' · ');
  var levelShort = (LEVELS_SHORT[data.level - 1] || data.patterns);
  var kdpTitle = data.title + ' — ' + data.levelName + ' Decodable Reader: ' +
    totalItems + ' Phonics Reading Strips with Answer keys for activities with set answers (Ages 4–7)';
  var kdpSubtitle = data.patterns + ' · decodable sentences written with only this level’s sounds, near-miss picture choices, ' +
    'progress tracker and Super Reader certificate · ' + pageCount + ' pages · ' + trimLabel;
  var blurbHead = (data.blurb && data.blurb.head) || 'A gentle first step into reading';
  var kdpDescription =
    blurbHead + '. Every sentence in ' + data.title + ' is written with only the sounds of ' +
    data.levelName + ' (' + data.patterns + '), using only this level’s sounds plus its Focus Words — so a child ' +
    'can practise sounding out words. Sentences use Level sounds + Focus Words.\n\n' +
    'What’s inside (' + pageCount + ' pages):\n' + actList + '\n' +
    'Plus a “This book belongs to” page, a how-to page for parents and teachers, the Focus Words page, ' +
    'a Progress Tracker, a Super Reader Certificate, Answer keys for activities with set answers and a designed back cover.\n\n' +
    'The three pictures on each strip are near-misses from the same group, so children must read the words — ' +
    'not guess from the picture type. Levels are cumulative: this book keeps every sound from the levels before it.\n\n' +
    'For ages 4–7 · Kindergarten and Grade 1 · classroom, homeschool and reading intervention.';
  var keywords = [
    'decodable readers ' + levelShort.toLowerCase(),
    'phonics workbook kindergarten',
    'learn to read phonics strips',
    'decodable reading books level ' + data.level,
    'science of reading decodable text',
    'phonics worksheets with answer keys',
    'early reader workbook ages 4-7'
  ];
  var etsyTitle = data.title + ' | ' + data.levelName + ' Decodable Reading Strips | Printable Phonics Workbook | ' +
    totalItems + ' Activities with Answer keys for activities with set answers | Ages 4–7';
  var bullets = [
    pageCount + ' print-ready pages (' + trimLabel + '), designed front and back covers included',
    totalItems + ' activities: ' + actNames.join(', '),
    'Written only with the sounds of ' + data.levelName + ' — ' + data.patterns,
    data.focusWords.length + ' Focus Words (sight words) practised in context',
    'Answer keys for activities with set answers, Progress Tracker and Super Reader Certificate included',
    'Near-miss picture choices on every strip — children read the words, not guess',
    'Print at 100% scale; the matching KDP wrap cover can be made in the same studio'
  ];
  var etsyDescription = kdpDescription + '\n\nThis is a printable digital download of the finished book. ' +
    'Print as many copies as your licence allows for your own classroom, homeschool or products.';
  return {
    kdpTitle: kdpTitle, kdpSubtitle: kdpSubtitle, kdpDescription: kdpDescription,
    keywords: keywords, etsyTitle: etsyTitle, etsyDescription: etsyDescription,
    bullets: bullets, totalItems: totalItems, pageCount: pageCount
  };
}

var PhonicsBook = {
  esc: esc, TRIMS: TRIMS, bookCss: bookCss, buildBook: buildBook,
  capacityFor: capacityFor, sectionPages: sectionPages, paginateSection: paginateSection,
  sectionPrintedItems: sectionPrintedItems, keyEntryForItem: keyEntryForItem,
  keysFromPrinted: keysFromPrinted, estimatePageCount: estimatePageCount,
  seriesContentsPage: seriesContentsPage, scopeCss: scopeCss, listingKitFor: listingKitFor,
  patternsShort: patternsShort,
  itemPics: itemPics, paginateItems: paginateItems, decoFor: decoFor,
  isPicDataUrl: isPicDataUrl, isPicAsset: isPicAsset, picHtml: picHtml,
  WRAP_PAPER_FACTORS: WRAP_PAPER_FACTORS, WRAP_BLEED_IN: WRAP_BLEED_IN, WRAP_SPINE_TEXT_MIN_PAGES: WRAP_SPINE_TEXT_MIN_PAGES,
  PAGE_MARGIN: PAGE_MARGIN, contentWidthMm: contentWidthMm, contentHeightMm: contentHeightMm,
  wrapCoverDims: wrapCoverDims, wrapCoverCss: wrapCoverCss, wrapCoverHtml: wrapCoverHtml,
  phsAnchor: phsAnchor, smHeroSvg: smHeroSvg, smMascotSvg: smMascotSvg, smTitleSvg: smTitleSvg, smSceneSvg: smSceneSvg,
  smBadgeHtml: smBadgeHtml, sceneFor: sceneFor, smSoundFor: smSoundFor, SM_INK: SM_INK,
  fitTitle: fitTitle, measureTitleText: measureTitleText,
  SM_CARD_ORDER: SM_CARD_ORDER, SM_CARD_COPY: SM_CARD_COPY, ACT_ICONS: ACT_ICONS
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PhonicsBook;
}
