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
  var coverH = (T.hmm - PAGE_MARGIN.top - PAGE_MARGIN.bottom - 1.5).toFixed(1) + 'mm';
  var bw = opts.bw ? '.bk-page .pic { filter: grayscale(1); }' : '';
  var dispFont = (typeof PHS_DISPLAY_FONT !== 'undefined') ? PHS_DISPLAY_FONT : d.headerFont;
  return '' +
  '@page { size: ' + T.w + ' ' + T.h + '; margin: ' + PAGE_MARGIN.top + 'mm ' + PAGE_MARGIN.outside + 'mm ' + PAGE_MARGIN.bottom + 'mm ' + PAGE_MARGIN.gutter + 'mm; }' +
  '@page :left { margin: ' + PAGE_MARGIN.top + 'mm ' + PAGE_MARGIN.gutter + 'mm ' + PAGE_MARGIN.bottom + 'mm ' + PAGE_MARGIN.outside + 'mm; }' +
  '.bk-page { page-break-after: always; break-after: page; font-family: ' + d.cellFont + '; color: ' + d.cellText + '; }' +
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

/* The retail cover template (v3) — ONE skeleton for all
   6 designs × 8 levels: patterned band · LEVEL credential
   band (coloured by level) · sticker title card · benefit
   line · ONE hero stage with the book's own word pictures
   · ONE callout badge · brand footband. Only palette,
   pattern and hero art change per design. */
function coverPage(data, opts, design) {
  var acc = accentFor(data, opts);
  /* Hero art = the book's OWN first Read & Circle target
     pictures (real words from this level, same art style as
     inside the book) — not random design emojis that may
     have nothing to do with the level's words. Falls back
     to the design's hero row when the book has none. */
  var hero = (design.hero && design.hero.length ? design.hero : [design.motif || '📚']);
  var heroHtml = hero.map(function (e, i) {
    return '<span class="' + (i === 0 ? 'cov-hero-main' : 'cov-hero-side') + '">' + esc(e) + '</span>';
  }).join('');
  var heroPics = [];
  (data.sections || []).forEach(function (s) {
    if (s.activity && s.activity.id === 'circle') {
      s.items.forEach(function (it) { if (it.correct && it.correct.e) heroPics.push(it.correct.e); });
    }
  });
  if (heroPics.length >= 3) {
    heroHtml = heroPics.slice(0, 4).map(function (e, i) {
      return '<span class="' + (i === 0 ? 'cov-hero-main' : 'cov-hero-side') + '">' + picHtml(e) + '</span>';
    }).join('');
  }
  var totalItems = (data.sections || []).reduce(function (a, s) { return a + s.items.length; }, 0);
  var seriesPill = (opts && opts.seriesIndex && opts.seriesTotal)
    ? '<div class="cov-seriesrow"><span class="cov-pill alt">BOOK ' + opts.seriesIndex + ' OF ' + opts.seriesTotal + ' IN THE SERIES</span></div>' : '';
  var benefit = ['Read', 'Trace', 'Build', 'Draw', 'Understand']
    .join(' <span class="ben-dot">•</span> ');
  return '<div class="bk-page bk-cover" style="' + accentVars(acc) + '">' +
    '<div class="cov-band cov-band-top"></div>' +
    '<div class="cov-cred">LEVEL ' + data.level + ' <span class="cred-dot">•</span> ' +
    esc((LEVELS_SHORT[data.level - 1] || '').toUpperCase()) + ' <span class="cred-dot">•</span> AGES 4–7</div>' +
    seriesPill +
    '<div class="cov-title-card"><h1 class="cov-title">' + esc(data.title) + '</h1></div>' +
    '<div class="cov-benefit">' + benefit + '</div>' +
    '<div class="cov-hero-stage">' + heroHtml + '</div>' +
    '<div><span class="cov-callout">★ ' + totalItems + ' Activities • Answer Key Included</span></div>' +
    '<div class="cov-footband">' + esc(design.tagline || 'Read · Circle · Grow') +
    ' — every sentence uses only this level’s sounds and focus words' +
    '<div class="cov-bizline">' + esc(opts.business || 'Songlap Deals') + '</div>' +
    '</div>' +
    '<div class="cov-band cov-band-bottom"></div>' +
    '</div>';
}

function belongsToPage(data, opts, design) {
  return '<div class="bk-page bk-front"><div class="cov-frame">' +
    '<div class="cov-motif">' + esc(design.motif || '📚') + '</div>' +
    '<h2>This book belongs to</h2>' +
    '<div class="belong-name">' + esc(data.childName || '') + '</div>' +
    '<p>My reading level: <b>' + esc(data.levelName) + '</b></p>' +
    '<p style="margin-top:4mm">When I finish this book, I can read every word in it — because every sentence uses only the sounds I have learned!</p>' +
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
    '<p><b>For parents and teachers:</b> this is a decodable reader. Every sentence in the activity pages uses <b>only</b> the phonics patterns for ' +
    esc(data.levelName) + ' (' + esc(patternsShort(data.patterns)) + ') plus the Focus Words on the next page. If a child can sound out the patterns, they can read every sentence — no guessing from the pictures: the three pictures on each strip are near-misses from the same group, so the words must be read.</p>' +
    '<h3 style="margin:4mm 0 2mm">The activities</h3><ul>' + lis + '</ul>' +
    '<p style="margin-top:4mm">Colour a star on the Progress Tracker for every page finished. The Super Reader Certificate at the back celebrates finishing the whole book. Answer keys for every activity are at the back, in the same order as the pages.</p>' +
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
    (data.level > 1 ? ' — plus every sound from the levels before.' : '.') + '</p>' +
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
  var list = data.sections.map(function (s) {
    var icon = ACT_ICONS[s.activity.id] || '✓';
    return '<li>✓ ' + icon + ' ' + esc(s.activity.name) + ' — ' + s.items.length + (s.items.length === 1 ? ' activity' : ' activities') + '</li>';
  }).join('');
  /* the 8 levels as a rising staircase, current step lit */
  var stairs = LEVELS_SHORT.map(function (label, i) {
    var cur = (i + 1) === data.level;
    var h = (5 + i * 0.95).toFixed(1);
    return '<span class="lvl-pill' + (cur ? ' cur' : '') + ' stair" style="height:' + h + 'mm" ' +
      'title="Level ' + (i + 1) + ' · ' + esc(label) + '">L' + (i + 1) + '</span>';
  }).join('');
  /* up to 3 mini previews from the book's own pages */
  var previews = '';
  var shown = 0;
  data.sections.forEach(function (s) {
    if (shown >= 3) return;
    var p = backPreviewHtml(s);
    if (!p) return;
    previews += '<div class="back-prev ' + (shown === 0 ? 'tilt-l' : shown === 2 ? 'tilt-r' : '') + '">' + p + '</div>';
    shown++;
  });
  var who = ['Beginning readers, ages 4–7', 'Kindergarten & Grade 1',
    'Homeschool, classroom & reading support',
    'Children learning ' + patternsShort(data.patterns).toLowerCase()]
    .map(function (w) { return '<li>✓ ' + esc(w) + '</li>'; }).join('');
  /* per-level paragraph (content.js blurbs): the words
     match the skill this level teaches. The blurb body is
     trusted series copy (it carries <b> markup), so it is
     inserted unescaped. */
  var blurb = data.blurb || {
    head: 'A gentle first step into reading',
    body: 'this book was written to be read <b>by</b> your child. Every sentence uses only the sounds taught up to this level, so a beginner can sound out every word.'
  };
  return '<div class="bk-page bk-back">' +
    '<div class="cov-band cov-band-top"></div>' +
    '<div class="back-card">' +
    '<h2>Make learning to read fun, one sound at a time!</h2>' +
    '<p class="back-how"><b>For parents and teachers:</b> ' + blurb.body + '</p>' +
    '<h3>What’s inside this book</h3>' +
    '<ul class="back-list">' + list + '</ul>' +
    '<h3>Who this book is for</h3>' +
    '<ul class="who-list">' + who + '</ul>' +
    (previews ? '<div class="back-previews">' + previews + '</div>' : '') +
    '<h3>Collect all 8 levels</h3>' +
    '<div class="back-stairs">' + stairs + '</div>' +
    '<div class="back-cert-note">★ Finish this book to earn the Super Reader Certificate inside!</div>' +
    '</div>' +
    '<div class="back-bottom"><div class="bb-left">' +
    '<div class="back-thanks">Happy reading!</div>' +
    '<div class="back-biz">' + esc(opts.business || 'Songlap Deals') + '</div>' +
    '<div class="back-copy">© ' + esc(opts.business || 'Songlap Deals') + '. ' +
    'The finished books made with this tool may be sold by the buyer; the tool itself must never be shared or resold.' +
    (data.pack === 'illustrated'
      ? ' Picture artwork: Noto Emoji (Apache License 2.0, Google) · Twemoji (CC BY 4.0, Twitter) · Fluent Emoji (MIT, Microsoft).'
      : '') +
    (data.pack === 'storybook'
      ? ' Storybook pictures are original illustrations created for PhonicsStrip Studio Pro; any fallback artwork: Noto Emoji (Apache License 2.0, Google) · Twemoji (CC BY 4.0, Twitter) · Fluent Emoji (MIT, Microsoft).'
      : '') + '</div>' +
    '</div>' +
    /* KDP stamps the real ISBN barcode in the lower-right
       of the back cover — this zone stays pure white and
       completely clear of text, previews and logos. */
    '<div class="bk-barcode-zone"><span>ISBN BARCODE AREA</span></div>' +
    '</div>' +
    '<div class="cov-band cov-band-bottom"></div>' +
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
   trimId: '8.5x11' (default) or '8.5x10'. */
function wrapCoverDims(pageCount, paper, trimId) {
  var factor = WRAP_PAPER_FACTORS[paper] || WRAP_PAPER_FACTORS.white;
  var trimW = 8.5;
  var trimH = trimId === '8.5x10' ? 10 : 11;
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
  '';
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
  var deco = {
    cluster: (pack && pack.deco && pack.deco.cluster) || design.cluster || [],
    tiles: (pack && pack.deco && pack.deco.tiles) || design.tiles || []
  };
  var inside = (meta.insideList || []).map(function (s) { return '<li>✓ ' + esc(s) + '</li>'; }).join('');
  var cluster = deco.cluster.map(function (e) { return esc(e); }).join(' ');
  var tiles = deco.tiles.map(function (e) { return '<span class="tile">' + esc(e) + '</span>'; }).join('');
  var hero = (design.hero && design.hero.length ? design.hero : []);
  var heroHtml = hero.map(function (e, i) {
    return '<span style="font-size:' + (i === 0 ? '40pt' : '27pt') + '">' + esc(e) + '</span>';
  }).join(' ');
  var stairs = '';
  if (meta.level >= 1 && meta.level <= 8) {
    stairs = '<div class="stairs">' + LEVELS_SHORT.map(function (label, i) {
      var h = (0.2 + i * 0.05).toFixed(2);
      return '<span class="wstair' + ((i + 1) === meta.level ? ' cur' : '') + '" style="height:' + h + 'in">L' + (i + 1) + '</span>';
    }).join('') + '</div><div class="stairs-cap">Collect all 8 levels — this is Level ' + meta.level + '</div>';
  }
  /* spine text (KDP rule): no spine text under 80 pages.
     At 80+ pages the size is capped so the line stays
     thinner than the spine AND its run stays inside the
     wrap height, however long the title is. The outer
     geometry (wrapCoverDims) never changes. */
  var spineText = String(meta.title || '') + ' · ' + String(meta.author || '');
  var spineHtml = '<div class="wrap-spine"></div>';
  if (dims.pageCount >= WRAP_SPINE_TEXT_MIN_PAGES) {
    var spinePt = Math.floor(Math.min(10,
      dims.spineIn * 72 * 0.8,
      (dims.totalHeightIn - 0.6) * 72 / (0.55 * Math.max(spineText.length, 1))) * 2) / 2;
    if (spinePt >= 5) {
      spineHtml = '<div class="wrap-spine"><span style="font-size:' + spinePt + 'pt">' + esc(spineText) + '</span></div>';
    }
  }
  return '<div class="kdp-wrap">' +
    '<div class="wrap-back"><div class="card"><div class="promise">Make learning to read fun, one sound at a time!</div>' +
    '<h2 style="font-size:17pt">What’s inside this book</h2>' +
    '<ul class="inside">' + inside + '</ul>' +
    '<p class="blurb"><b>Who it’s for:</b> beginning readers ages 4–7 · kindergarten &amp; grade 1 · homeschool, classroom &amp; reading support.</p>' +
    '<p class="blurb">' + esc(meta.blurb || '') + '</p>' +
    stairs +
    '<div class="thanks">Happy reading!</div></div>' +
    '<div class="barcode-box">ISBN barcode area</div>' +
    '<div class="biz">' + esc(meta.author || '') + '</div></div>' +
    spineHtml +
    '<div class="wrap-front"><span class="badge">EARLY READER SERIES</span>' +
    '<span class="badge alt">' + esc(meta.levelLine || '') + '</span>' +
    '<div class="motif">' + esc(design.motif || '📚') + '</div>' +
    (cluster ? '<div class="cluster">' + cluster + '</div>' : '') +
    '<div class="plate"><div class="plate-in">' +
    '<h1>' + esc(meta.title) + '</h1>' +
    '<h2>' + esc(meta.subtitle || 'Phonics • Sounds • First Words') + '</h2>' +
    '<div class="benefit">Read • Trace • Build • Draw • Understand</div>' +
    '</div></div>' +
    (heroHtml ? '<div class="hero">' + heroHtml + '</div>' : '') +
    '<div style="margin-top:0.18in"><span class="badge dec">★ ' +
    (meta.totalItems ? meta.totalItems + ' Activities • ' : '') + 'Answer Key Included</span></div>' +
    (tiles ? '<div class="tiles">' + tiles + '</div>' : '') +
    '<div class="biz">' + esc(meta.author || '') + '</div></div>' +
    '</div>';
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
    totalItems + ' Phonics Reading Strips with Answer Keys (Ages 4–7)';
  var kdpSubtitle = data.patterns + ' · 100% decodable sentences, near-miss picture choices, ' +
    'progress tracker and Super Reader certificate · ' + pageCount + ' pages · ' + trimLabel;
  var blurbHead = (data.blurb && data.blurb.head) || 'A gentle first step into reading';
  var kdpDescription =
    blurbHead + '. Every sentence in ' + data.title + ' is 100% decodable at ' +
    data.levelName + ' (' + data.patterns + '), using only this level’s sounds plus its Focus Words — so a child ' +
    'can sound out every word, with no guessing and no memorised word lists.\n\n' +
    'What’s inside (' + pageCount + ' pages):\n' + actList + '\n' +
    'Plus a “This book belongs to” page, a how-to page for parents and teachers, the Focus Words page, ' +
    'a Progress Tracker, a Super Reader Certificate, full answer keys and a designed back cover.\n\n' +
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
    totalItems + ' Activities with Answer Keys | Ages 4–7';
  var bullets = [
    pageCount + ' print-ready pages (' + trimLabel + '), designed front and back covers included',
    totalItems + ' activities: ' + actNames.join(', '),
    '100% decodable at ' + data.levelName + ' — ' + data.patterns,
    data.focusWords.length + ' Focus Words (sight words) practised in context',
    'Full answer keys, Progress Tracker and Super Reader Certificate included',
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
  wrapCoverDims: wrapCoverDims, wrapCoverCss: wrapCoverCss, wrapCoverHtml: wrapCoverHtml
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PhonicsBook;
}
