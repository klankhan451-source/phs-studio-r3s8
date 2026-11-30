/*
 * ============================================================
 *  PhonicsStrip Studio Pro — design presets
 * ============================================================
 *  Fifteen coordinated looks. One preset restyles the whole
 *  book — covers, page headers, activity pages, certificate
 *  and the KDP wrap cover. Book body text always uses the
 *  early-literacy letterform stack (single-story a/g)
 *  regardless of design.
 *
 *  Cover system (COVER-BRIEF3 master layout, applied by the
 *  renderer in book.js to EVERY design):
 *    - flat scene art (design.art) behind the ground hill —
 *      NO dot grids, NO bokeh blobs anywhere
 *    - hero (design.hero1 on Level 1; the level's anchor
 *      animal on Levels 2–8, optionally recoloured through
 *      design.recolor) scaled into the middle third, drawn
 *      as ONE unit with the anchor-word letter tiles
 *    - solid top band, solid-fill title with a hard offset
 *      shadow (no thick white sticker outline), ONE
 *      scalloped badge tucked at the hero's top-right
 *
 *  Cover-art fields (used by the front/back covers and the
 *  KDP wrap cover):
 *    coverBg   — flat sky/ground gradient in the design's
 *                palette (scene interest comes from `art`)
 *    coverText — text colour that reads on coverBg
 *    bandBg    — SOLID band colour (never a pattern)
 *    scene     — the cover palette: band / bandText /
 *                bandHi / titleA / titleB / badge /
 *                badgeText / badgeNum / hill / hillEdge /
 *                benefitInk (+ optional benefitBg strip,
 *                titleShadow)
 *    art       — key for the flat scene illustration drawn
 *                behind the hero (smSceneSvg in book.js)
 *    hero1     — the design's Level-1 showcase mascot
 *    recolor   — optional {fromHex: toHex} map applied to
 *                mascot artwork (e.g. the cat re-skinned
 *                per design)
 *    cluster   — 4 decorative emojis (picker cards, canvas
 *                PNG export)
 *    tiles     — 5 emojis for the decorative tile row
 *    hero      — emoji hero cluster for picker cards
 *    corner    — tiny motif at the edges of activity pages
 *  A picture pack's `deco` (content.js) can override
 *  cluster / tiles per book.
 * ============================================================
 */
'use strict';

/* Learning text everywhere in the printed book uses a
   single-storey letterform stack: Andika (designed for
   beginning readers — true single-story a and g, distinct
   I / l / 1) first, Comic Neue as the fallback. */
var PHS_LETTER_FONT = '"Andika", "Comic Neue", "Comic Sans MS", "Chalkboard SE", "Segoe Print", sans-serif';

/* Display font for cover titles, the certificate and the
   tracker heading — a thick rounded face. Cover titles are
   solid fill with a hard offset shadow (COVER-BRIEF3). */
var PHS_DISPLAY_FONT = '"Fredoka", "Baloo 2", "Trebuchet MS", sans-serif';

/* Per-level cover accents (Gemini colour-coding): kept for
   the app's level UI; the printed covers take their colours
   from each design's `scene` palette. */
var PHS_LEVEL_ACCENTS = [
  { band: '#1D3557', main: '#EF476F', pop: '#FFD166', cream: '#FFFDF7' },  /* L1 Short A — navy / coral / gold */
  { band: '#0B3C5D', main: '#118AB2', pop: '#F77F00', cream: '#FFFDF7' },  /* L2 Short I & O — navy / ocean teal / tangerine */
  { band: '#5F0F40', main: '#06D6A0', pop: '#FFD166', cream: '#FFFDF7' },  /* L3 Short E & U — plum / leaf green / gold */
  { band: '#3A0CA3', main: '#7209B7', pop: '#4CC9F0', cream: '#FFFDF7' },  /* L4 Digraphs — indigo / purple / sky */
  { band: '#7C2D12', main: '#E4572E', pop: '#F2CC8F', cream: '#FFFDF7' },  /* L5 Blends — rust / burnt orange / sand */
  { band: '#641220', main: '#C9184A', pop: '#FFB703', cream: '#FFFDF7' },  /* L6 Silent E — wine / rose / amber */
  { band: '#073B4C', main: '#0B7285', pop: '#95D5B2', cream: '#FFFDF7' },  /* L7 Vowel Teams — deep teal / teal / mint */
  { band: '#432818', main: '#9C6644', pop: '#EDE0D4', cream: '#FFFDF7' }   /* L8 R-Controlled — bark / tan / cream */
];

function phsLevelAccent(level) {
  return PHS_LEVEL_ACCENTS[(Math.max(1, Math.min(8, level || 1)) - 1)];
}

var PHS_DESIGNS = [
  {
    /* Meadow Cat — sample A fixed per COVER-BRIEF3: mint
       meadow, SOLID emerald band, hard-shadow title, flat
       sun + clouds scene. FIRST in the list and the app's
       default, so new books get it automatically. */
    id: 'meadowcat', name: 'Meadow Cat',
    blurb: 'Mint meadow & emerald with the orange cat — the retail KDP look',
    motif: '🐱', tagline: 'Read · Trace · Build',
    pageBg: '#eef7ff', cardBg: '#ffffff', headerBg: '#0B7A43', headerText: '#FFD23F',
    cellBg: '#ffffff', cellAlt: '#e9f9ee', cellText: '#14532D', cellBorder: '#9cc8a8',
    accent: '#FF8A3D', freeBg: '#fff3c4', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #EAF9EE 0%, #DFF5E4 72%, #CDEED3 100%)',
    coverText: '#14532D',
    bandBg: '#0B7A43',
    art: 'meadow', hero1: 'cat',
    scene: { hill: '#43B34D', hillEdge: '#2F9E44', band: '#0B7A43', bandText: '#FFFFFF', bandHi: '#FFD23F', titleA: '#14532D', titleB: '#FF8A3D', badge: '#FFD23F', badgeText: '#14532D', badgeNum: '#E4572E', benefitInk: '#ffffff' },
    cluster: ['☁️', '🌈', '⭐', '🦋'],
    tiles: ['🐱', '🍎', '⭐', '🌻', '🦋'],
    hero: ['🐱'],
    heroBg: 'transparent',
    corner: '🐱'
  },
  {
    /* Boho Rainbow — warm cream/blush/terracotta, a flat
       rainbow arch behind the hero, the cat re-skinned in
       soft terracotta tones. */
    id: 'bohorainbow', name: 'Boho Rainbow',
    blurb: 'Terracotta, sage, mustard & blush — the Etsy/TpT bestseller look',
    motif: '🌈', tagline: 'Read · Circle · Grow',
    pageBg: '#f7efe4', cardBg: '#fffaf1', headerBg: '#b4622d', headerText: '#fdf3e3',
    cellBg: '#ffffff', cellAlt: '#f5ead8', cellText: '#5a4030', cellBorder: '#d3ab84',
    accent: '#7d8b5e', freeBg: '#f0dfc2', borderStyle: 'double', radius: 14,
    headerFont: '"Palatino Linotype", "Book Antiqua", Georgia, serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FBF0DC 0%, #F6E3C2 78%, #EFDBB4 100%)',
    coverText: '#5a4030',
    bandBg: '#b4622d',
    art: 'rainbow', hero1: 'cat',
    recolor: { '#FF9F45': '#E59A5F', '#DE7A1E': '#C97A41', '#FFE7C7': '#FBEEDC', '#FFB3C1': '#E8A0A0' },
    scene: { hill: '#7d8b5e', hillEdge: '#6d7c50', band: '#b4622d', bandText: '#FFF6E8', bandHi: '#FFD166', titleA: '#5a4030', titleB: '#C96F2E', badge: '#E9B44C', badgeText: '#5a4030', badgeNum: '#B4622D', benefitInk: '#ffffff' },
    cluster: ['🌸', '🦋', '🌵', '🍄'],
    tiles: ['☀️', '🌷', '⭐', '🍓', '🌼'],
    hero: ['🐱', '🌈'],
    heroBg: 'transparent',
    corner: '🌈'
  },
  {
    /* Woodland Friends — fox under a big oak (ChatGPT's #1
       pick of the new concepts). Forest / sage / cream /
       golden palette. */
    id: 'woodland', name: 'Woodland Friends',
    blurb: 'Forest green & cream with a fox under the oak — calm classrooms',
    motif: '🦊', tagline: 'Little steps, big reading',
    pageBg: '#f2f0e6', cardBg: '#fffef8', headerBg: '#285B45', headerText: '#f7efdc',
    cellBg: '#ffffff', cellAlt: '#eef0e2', cellText: '#2e4634', cellBorder: '#b3bfa5',
    accent: '#c08552', freeBg: '#efe6cd', borderStyle: 'double', radius: 12,
    headerFont: '"Palatino Linotype", "Book Antiqua", Georgia, serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FFF4DC 0%, #F6ECD2 70%, #EFE0BC 100%)',
    coverText: '#2e4634',
    bandBg: '#285B45',
    art: 'oak', hero1: 'fox',
    scene: { hill: '#3E7A52', hillEdge: '#285B45', band: '#285B45', bandText: '#FFF4DC', bandHi: '#F3A344', titleA: '#285B45', titleB: '#E8890C', badge: '#F3A344', badgeText: '#285B45', badgeNum: '#285B45', benefitInk: '#ffffff' },
    cluster: ['🦉', '🍄', '🌲', '🐿️'],
    tiles: ['🍂', '🌰', '🐰', '🍁', '🦔'],
    hero: ['🦊', '🌲'],
    heroBg: 'transparent',
    corner: '🍂'
  },
  {
    /* Dino Adventure — baby triceratops in a jungle valley
       with volcano + palms. */
    id: 'dino', name: 'Dino Adventure',
    blurb: 'Jungle green, lime & orange with a baby triceratops',
    motif: '🦕', tagline: 'Stomp into reading',
    pageBg: '#e8f6ee', cardBg: '#fbfffc', headerBg: '#276B4B', headerText: '#eafff3',
    cellBg: '#ffffff', cellAlt: '#e2f4e6', cellText: '#1f4d3a', cellBorder: '#9fd3ae',
    accent: '#f58d42', freeBg: '#ffedb8', borderStyle: 'solid', radius: 14,
    headerFont: '"Trebuchet MS", "Segoe UI", sans-serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #DFF5EC 0%, #CDEEDD 75%, #BDE6CF 100%)',
    coverText: '#1f4d3a',
    bandBg: '#276B4B',
    art: 'volcano', hero1: 'triceratops',
    scene: { hill: '#57A773', hillEdge: '#276B4B', band: '#276B4B', bandText: '#F2FFF7', bandHi: '#FFD166', titleA: '#276B4B', titleB: '#F07300', badge: '#A8C957', badgeText: '#1F4D3A', badgeNum: '#E4572E', benefitInk: '#ffffff' },
    cluster: ['🦖', '🌋', '🌴', '🥚'],
    tiles: ['🦕', '🦴', '☀️', '🌿', '🍃'],
    hero: ['🦖', '🦕'],
    heroBg: 'transparent',
    corner: '🦕'
  },
  {
    /* Space Explorers — astronaut before ONE big ringed
       planet on a midnight sky; a few big stars only. */
    id: 'space', name: 'Space Explorers',
    blurb: 'Midnight, sunshine & coral — blast off into books',
    motif: '🚀', tagline: 'Blast off into reading',
    pageBg: '#e9ebf7', cardBg: '#ffffff', headerBg: '#20264E', headerText: '#ffe9a8',
    cellBg: '#ffffff', cellAlt: '#eceefb', cellText: '#232a4a', cellBorder: '#9aa5d9',
    accent: '#ff786b', freeBg: '#ffe3d9', borderStyle: 'solid', radius: 12,
    headerFont: '"Trebuchet MS", "Segoe UI", sans-serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #20264E 0%, #1B1745 70%, #18143D 100%)',
    coverText: '#E8EAF6',
    bandBg: '#141033',
    art: 'planet', hero1: 'astronaut',
    scene: { hill: '#2E3566', hillEdge: '#232950', band: '#141033', bandText: '#FFF0C9', bandHi: '#FFD166', titleA: '#FFFFFF', titleB: '#FFD166', badge: '#FFD166', badgeText: '#20264E', badgeNum: '#E4572E', benefitInk: '#FFF0C9' },
    cluster: ['🪐', '⭐', '🌙', '👽'],
    tiles: ['🚀', '🛸', '☄️', '🔭', '🌟'],
    hero: ['🧑‍🚀', '🪐'],
    heroBg: 'transparent',
    corner: '⭐'
  },
  {
    /* Ocean Discovery — baby sea turtle over a sandy
       bottom, seaweed + coral + a few big bubbles. */
    id: 'ocean', name: 'Ocean Discovery',
    blurb: 'Deep sea, turquoise & coral — dive into reading',
    motif: '🐠', tagline: 'Dive into reading',
    pageBg: '#e6f7f7', cardBg: '#ffffff', headerBg: '#0C4A6E', headerText: '#eafffb',
    cellBg: '#ffffff', cellAlt: '#e2f4f2', cellText: '#0C4A6E', cellBorder: '#8fd0d0',
    accent: '#ff806c', freeBg: '#ffe3d3', borderStyle: 'double', radius: 14,
    headerFont: '"Trebuchet MS", "Segoe UI", sans-serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #CDEFF2 0%, #A5DCE8 70%, #8FD0DC 100%)',
    coverText: '#0C4A6E',
    bandBg: '#0C4A6E',
    art: 'reef', hero1: 'turtle',
    scene: { hill: '#E8CF8F', hillEdge: '#D9BC6A', band: '#0C4A6E', bandText: '#FFFFFF', bandHi: '#7FE7DC', titleA: '#0C4A6E', titleB: '#F2604D', badge: '#FF806C', badgeText: '#FFFFFF', badgeNum: '#FFFFFF', benefitInk: '#0C4A6E', benefitBg: '#0C4A6E', benefitStripInk: '#FFFFFF' },
    cluster: ['🐙', '🐢', '🐚', '🌊'],
    tiles: ['🐠', '🦀', '🐳', '🦑', '🐡'],
    hero: ['🐢', '🐙'],
    heroBg: 'transparent',
    corner: '🌊'
  },
  {
    /* Retro Learning Club (was Retro Groovy) — stylized
       retro cat, big geometric shapes, 70s palette. The id
       stays 'retrogroovy' so saved books keep their design. */
    id: 'retrogroovy', name: 'Retro Learning Club',
    blurb: 'Mustard, burnt orange & teal with a retro cat — groovy readers',
    motif: '🌞', tagline: 'Groovy little readers',
    pageBg: '#faf0e0', cardBg: '#fffaf0', headerBg: '#49372F', headerText: '#fff3d6',
    cellBg: '#ffffff', cellAlt: '#fbeed3', cellText: '#49372F', cellBorder: '#d9a05b',
    accent: '#d96d42', freeBg: '#ffe98a', borderStyle: 'double', radius: 12,
    headerFont: 'Georgia, "Times New Roman", serif',
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FFF1D7 0%, #F9E3C2 75%, #F5D9AE 100%)',
    coverText: '#49372F',
    bandBg: '#49372F',
    art: 'retro', hero1: 'cat',
    recolor: { '#FF9F45': '#E8A33D', '#DE7A1E': '#C2571F', '#FFE7C7': '#FFF3D6', '#FFB3C1': '#F4A259' },
    scene: { hill: '#367D7A', hillEdge: '#2A6360', band: '#49372F', bandText: '#FFF1D7', bandHi: '#E6B94F', titleA: '#49372F', titleB: '#D96D42', badge: '#E6B94F', badgeText: '#49372F', badgeNum: '#C2571F', benefitInk: '#FFF1D7' },
    cluster: ['🌼', '✌️', '🎵', '🕶️'],
    tiles: ['😊', '🌈', '🎶', '🍒', '⭐'],
    hero: ['🐱', '🌞'],
    heroBg: 'transparent',
    corner: '🌼'
  },
  {
    /* Rainbow Playroom — teddy bear, pastel rainbow arch
       behind the hero, plum ink. */
    id: 'rainbowplayroom', name: 'Rainbow Playroom',
    blurb: 'Blush, lavender & mint pastels with a teddy bear',
    motif: '🧸', tagline: 'Cuddly first reading',
    pageBg: '#fdf3f1', cardBg: '#fffdf9', headerBg: '#51436C', headerText: '#ffe29a',
    cellBg: '#ffffff', cellAlt: '#fdeee9', cellText: '#51436C', cellBorder: '#d9c6e8',
    accent: '#ed785d', freeBg: '#ffefc2', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FFF9EF 0%, #FDEEE6 75%, #FBE3DC 100%)',
    coverText: '#51436C',
    bandBg: '#51436C',
    art: 'playrainbow', hero1: 'bear',
    scene: { hill: '#7FBF9B', hillEdge: '#5FA87F', band: '#51436C', bandText: '#FFF6EC', bandHi: '#FFE29A', titleA: '#51436C', titleB: '#ED785D', badge: '#FFE29A', badgeText: '#51436C', badgeNum: '#ED785D', benefitInk: '#ffffff' },
    cluster: ['🌈', '☁️', '⭐', '🎈'],
    tiles: ['🧸', '🔤', '⭐', '🍓', '🌼'],
    hero: ['🧸', '🌈'],
    heroBg: 'transparent',
    corner: '🧸'
  },
  {
    /* Montessori Playroom — golden puppy with a backpack
       before an arched classroom window. */
    id: 'montessori', name: 'Montessori Playroom',
    blurb: 'Cream & royal blue with a puppy off to school',
    motif: '🐶', tagline: 'Ready for school reading',
    pageBg: '#fdf8ec', cardBg: '#fffdf6', headerBg: '#1D4ED8', headerText: '#ffe29a',
    cellBg: '#ffffff', cellAlt: '#fdf3dd', cellText: '#1E293B', cellBorder: '#b9c8e8',
    accent: '#ef4444', freeBg: '#ffedb8', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FFF8EB 0%, #FDEFD8 75%, #FAE7C6 100%)',
    coverText: '#1E293B',
    bandBg: '#1D4ED8',
    art: 'window', hero1: 'dog',
    scene: { hill: '#2F6DB3', hillEdge: '#1D4ED8', band: '#1D4ED8', bandText: '#FFFFFF', bandHi: '#FFE29A', titleA: '#1E293B', titleB: '#EF4444', badge: '#FFD23F', badgeText: '#1E293B', badgeNum: '#EF4444', benefitInk: '#ffffff' },
    cluster: ['🎒', '📚', '⭐', '✏️'],
    tiles: ['🐶', '🎒', '📏', '⭐', '🍎'],
    hero: ['🐶', '🎒'],
    heroBg: 'transparent',
    corner: '🎒'
  },
  {
    /* Farmyard Friends — baby chick on the meadow, red
       barn behind. */
    id: 'farmyard', name: 'Farmyard Friends',
    blurb: 'Barn red, meadow green & sunshine with a baby chick',
    motif: '🐥', tagline: 'Down on the farm reading',
    pageBg: '#eef7ec', cardBg: '#fffef8', headerBg: '#C95748', headerText: '#fff5de',
    cellBg: '#ffffff', cellAlt: '#eaf4e2', cellText: '#2f5d3a', cellBorder: '#b3cfa5',
    accent: '#e8930c', freeBg: '#ffedb8', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #B8DCEB 0%, #D8EEF7 70%, #EAF6E9 100%)',
    coverText: '#2f5d3a',
    bandBg: '#C95748',
    art: 'barn', hero1: 'chick',
    scene: { hill: '#76A96A', hillEdge: '#5C8A52', band: '#C95748', bandText: '#FFF5DE', bandHi: '#FFD36E', titleA: '#2F5D3A', titleB: '#C93A2E', badge: '#FFD36E', badgeText: '#7A2E22', badgeNum: '#C93A2E', benefitInk: '#ffffff' },
    cluster: ['🐷', '🐮', '🌻', '🚜'],
    tiles: ['🐥', '🌽', '⭐', '🍓', '🐴'],
    hero: ['🐥', '🏠'],
    heroBg: 'transparent',
    corner: '🌻'
  },
  {
    /* Magical Storybook Garden — tiny lavender dragon
       among oversized flowers. */
    id: 'magicalgarden', name: 'Magical Storybook Garden',
    blurb: 'Lavender, lilac & mint with a tiny baby dragon',
    motif: '🐉', tagline: 'A little magic in reading',
    pageBg: '#f4f0fb', cardBg: '#fffdfd', headerBg: '#7766A8', headerText: '#f4c76a',
    cellBg: '#ffffff', cellAlt: '#efe9fa', cellText: '#4a3a75', cellBorder: '#c9bce4',
    accent: '#d1608f', freeBg: '#fdeef4', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #F3EEFB 0%, #E9DEF7 75%, #DFCFF3 100%)',
    coverText: '#4a3a75',
    bandBg: '#7766A8',
    art: 'garden', hero1: 'dragon',
    scene: { hill: '#6FBF8F', hillEdge: '#57A878', band: '#7766A8', bandText: '#FBF7FF', bandHi: '#F4C76A', titleA: '#4A3A75', titleB: '#C94F83', badge: '#F4C76A', badgeText: '#4A3A75', badgeNum: '#C94F83', benefitInk: '#ffffff' },
    cluster: ['🌸', '🦋', '⭐', '🍄'],
    tiles: ['🐉', '🌷', '⭐', '🦄', '🌼'],
    hero: ['🐉', '🌸'],
    heroBg: 'transparent',
    corner: '🌸'
  },
  {
    /* Panda Bakery — panda chef, bunting over the scene,
       cocoa + berry + mint. */
    id: 'pandabakery', name: 'Panda Bakery',
    blurb: 'Cream, cocoa & berry with a panda chef',
    motif: '🐼', tagline: 'Fresh-baked reading fun',
    pageBg: '#fdf1f2', cardBg: '#fffcf7', headerBg: '#78350F', headerText: '#ffd9a0',
    cellBg: '#ffffff', cellAlt: '#fdeef0', cellText: '#5b2a0c', cellBorder: '#e8c39a',
    accent: '#e11d48', freeBg: '#ffe9c9', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #FFF1F2 0%, #FFE4E6 75%, #FFD9DE 100%)',
    coverText: '#5b2a0c',
    bandBg: '#78350F',
    art: 'bakery', hero1: 'panda',
    scene: { hill: '#8FDDBB', hillEdge: '#5FC79B', band: '#78350F', bandText: '#FFF6EC', bandHi: '#FFD9A0', titleA: '#78350F', titleB: '#E11D48', badge: '#34D399', badgeText: '#3D2408', badgeNum: '#E11D48', benefitInk: '#5B2A0C', benefitBg: '#78350F', benefitStripInk: '#FFF6EC' },
    cluster: ['🧁', '🍪', '🎀', '⭐'],
    tiles: ['🐼', '🧁', '🍓', '⭐', '🥛'],
    hero: ['🐼', '🧁'],
    heroBg: 'transparent',
    corner: '🧁'
  },
  {
    /* Big Top Carnival — baby elephant, bunting +
       spotlight rays on ice blue. */
    id: 'carnival', name: 'Big Top Carnival',
    blurb: 'Ice blue, red & marigold with a baby elephant',
    motif: '🎪', tagline: 'The greatest reading show',
    pageBg: '#eef4fd', cardBg: '#fffef9', headerBg: '#DC2626', headerText: '#ffe29a',
    cellBg: '#ffffff', cellAlt: '#e8f0fd', cellText: '#7c2d12', cellBorder: '#b3c8ee',
    accent: '#1d4ed8', freeBg: '#ffedb8', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #EFF6FF 0%, #DCEBFD 75%, #CBDEF9 100%)',
    coverText: '#7c2d12',
    bandBg: '#DC2626',
    art: 'carnival', hero1: 'elephant',
    scene: { hill: '#2E6BE6', hillEdge: '#1D4ED8', band: '#DC2626', bandText: '#FFFFFF', bandHi: '#FFE29A', titleA: '#1D4ED8', titleB: '#DC2626', badge: '#F59E0B', badgeText: '#7C2D12', badgeNum: '#B91C1C', benefitInk: '#ffffff' },
    cluster: ['🎈', '🍿', '⭐', '🎠'],
    tiles: ['🐘', '🎪', '🎈', '⭐', '🍿'],
    hero: ['🐘', '🎪'],
    heroBg: 'transparent',
    corner: '🎪'
  },
  {
    /* Construction Crew — friendly robot with a hard hat;
       a crane lifts the vowel tile overhead. */
    id: 'construction', name: 'Construction Crew',
    blurb: 'Sky blue, steel & safety yellow with a builder robot',
    motif: '🚧', tagline: 'Building strong readers',
    pageBg: '#eef4fd', cardBg: '#fffdf8', headerBg: '#334155', headerText: '#facc15',
    cellBg: '#ffffff', cellAlt: '#e8effa', cellText: '#334155', cellBorder: '#b6c4d6',
    accent: '#ea580c', freeBg: '#fef3c7', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #DBEAFE 0%, #EAF4FF 70%, #FDF3E0 100%)',
    coverText: '#334155',
    bandBg: '#334155',
    art: 'crane', hero1: 'robot',
    scene: { hill: '#C08552', hillEdge: '#9C6644', band: '#334155', bandText: '#FFFFFF', bandHi: '#FACC15', titleA: '#334155', titleB: '#EA580C', badge: '#FACC15', badgeText: '#334155', badgeNum: '#EA580C', benefitInk: '#ffffff' },
    cluster: ['🚜', '🏗️', '⭐', '🔧'],
    tiles: ['🤖', '🚧', '⭐', '🦺', '🔨'],
    hero: ['🤖', '🏗️'],
    heroBg: 'transparent',
    corner: '🚧'
  },
  {
    /* Midnight Cat — sample B fixed per COVER-BRIEF3:
       warm navy, crescent moon + a few big stars, and a
       light arch behind the cat so the whiskers stay
       crisp. Coral + cream accents. */
    id: 'midnightcat', name: 'Midnight Cat',
    blurb: 'Warm navy & coral with the cat under the moon',
    motif: '🐱', tagline: 'Read · Trace · Build',
    pageBg: '#eceef7', cardBg: '#ffffff', headerBg: '#26345A', headerText: '#FFD166',
    cellBg: '#ffffff', cellAlt: '#e9edf7', cellText: '#26345A', cellBorder: '#9aa5c9',
    accent: '#FF765E', freeBg: '#fff0c9', borderStyle: 'solid', radius: 14,
    headerFont: PHS_DISPLAY_FONT,
    cellFont: PHS_LETTER_FONT,
    coverBg: 'linear-gradient(180deg, #26345A 0%, #22304F 70%, #1D2A4A 100%)',
    coverText: '#E9EDF7',
    bandBg: '#141F3C',
    art: 'night', hero1: 'cat',
    scene: { hill: '#31456F', hillEdge: '#26345A', band: '#141F3C', bandText: '#FFF0C9', bandHi: '#FFD166', titleA: '#FFF0C9', titleB: '#FF765E', badge: '#FFD23F', badgeText: '#26345A', badgeNum: '#E4572E', benefitInk: '#FFF0C9' },
    cluster: ['🌙', '⭐', '☁️', '🦉'],
    tiles: ['🐱', '🌙', '⭐', '🌻', '🦋'],
    hero: ['🐱', '🌙'],
    heroBg: 'transparent',
    corner: '🌙'
  }
];

function phsDesignById(id) {
  for (var i = 0; i < PHS_DESIGNS.length; i++) {
    if (PHS_DESIGNS[i].id === id) return PHS_DESIGNS[i];
  }
  return PHS_DESIGNS[0];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { PHS_DESIGNS: PHS_DESIGNS, phsDesignById: phsDesignById, PHS_LETTER_FONT: PHS_LETTER_FONT, PHS_DISPLAY_FONT: PHS_DISPLAY_FONT, PHS_LEVEL_ACCENTS: PHS_LEVEL_ACCENTS, phsLevelAccent: phsLevelAccent };
}
