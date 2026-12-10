/*
 * ============================================================
 *  PhonicsStrip Studio Pro — content engine
 * ============================================================
 *  Pure logic (browser + Node):
 *   - seeded RNG (same mulberry32 family as our other tools)
 *   - sentence validation: a sentence is decodable at a level
 *     when EVERY word is in the level's cumulative bank or
 *     sight list (the banks are the source of truth)
 *   - sentence generation from the level's templates + banks,
 *     with per-book uniqueness tracking
 *   - strip generation with SAME-CATEGORY near-miss
 *     distractors and an exactly-one-match guarantee: the
 *     correct picture's word is in the sentence, and neither
 *     distractor's word appears anywhere in the sentence
 *   - book-data assembly: sections of items in the buyer's
 *     chosen order, and answer keys derived from the SAME
 *     item objects that print — a key can never drift
 * ============================================================
 */
'use strict';

/* ---------- seeded RNG ---------- */

function hashSeedString(str) {
  var h = 2166136261 >>> 0;
  str = String(str == null ? '' : str);
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seedString) { return mulberry32(hashSeedString(seedString)); }

function shuffle(arr, rng) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

/* ---------- word / sentence validation ---------- */

/* All single words allowed at a level (lowercase set). */
function allowedWordSet(C, levelId) {
  var cum = C.phsCumulative(levelId);
  var set = {};
  cum.nouns.forEach(function (n) { set[n.w] = true; });
  ['verbs', 'adjectives', 'places', 'extras', 'sight'].forEach(function (k) {
    cum[k].forEach(function (w) { set[String(w).toLowerCase()] = true; });
  });
  cum.names.forEach(function (n) { set[n.toLowerCase()] = true; });
  return set;
}

function sentenceWords(sentence) {
  return String(sentence == null ? '' : sentence)
    .replace(/[.!?,;:'"“”]/g, ' ')
    .split(/\s+/)
    .filter(function (w) { return w.length > 0; });
}

/* Uniqueness key for a sentence: lowercased, punctuation
   stripped, and the articles a / an / the removed — so
   "I see the rat." and "I see a rat." count as the SAME
   strip when a book is assembled (the owner's complaint). */
function normalizeSentenceKey(sentence) {
  return sentenceWords(sentence)
    .map(function (w) { return w.toLowerCase(); })
    .filter(function (w) { return w !== 'a' && w !== 'an' && w !== 'the'; })
    .join(' ');
}

/* The picture for a noun under a picture pack: the buyer's
   own uploaded picture for the word when one is set
   (customPics: { word: dataURL } — a custom picture always
   wins, packs never override it); under the Illustrated
   pack, the word's illustrated artwork (PHS_PIC_LIB),
   choosing the variant named by variantSel ({ word: index },
   the rotation state) when given; else the pack's emoji
   variant when it has one for this word; else the bank
   emoji. Word-based rules (validation, exactly-one-match)
   never see pictures, so pictures cannot break them. The
   picture VALUE (emoji, asset path or data URL) is the
   token the no-repeat-on-a-page rule compares, so any
   picture kind behaves exactly like the emoji it replaces. */
/* The ordered picture candidates for a word under an
   artwork pack: under the Storybook pack, our own storybook
   illustration (assets/storybook/<word>.png, when the word
   has one) comes first, then the Illustrated library
   variants as fallbacks; under the Illustrated pack, just
   the library variants. Rotation (variantSel) indexes into
   this list when the selection carries no book-level art
   source (see picFor). */
function picCandidates(C, pack, noun) {
  var out = [];
  if (!noun || !pack) return out;
  if (pack.storybook && C.PHS_STORYBOOK && C.PHS_STORYBOOK[noun.w]) {
    out.push('assets/storybook/' + noun.w + '.png');
  }
  if ((pack.illustrated || pack.storybook) && C.PHS_PIC_LIB && C.PHS_PIC_LIB[noun.w]) {
    var ex = PHS_PIC_EXCEPTION[noun.w]; var lib = C.PHS_PIC_LIB[noun.w].slice(); if (ex) lib.sort(function (a, b) { return (b.src.indexOf(ex) !== -1) - (a.src.indexOf(ex) !== -1); }); lib.forEach(function (v) { out.push(v.src); });
  }
  return out;
}

/* Canonical picture for a word: ONE illustration family
   for the whole book — Twemoji first (the flattest, most
   consistent of the three open sets), then Noto, then
   Fluent — with hand-picked exceptions where another set's
   picture is unmistakably clearer for a young child (jam:
   the Fluent jar reads as a jam jar, not an empty glass;
   bug: the Noto caterpillar is naturally green, while
   Twemoji's is purple). No rotation across sets between
   books: mixing Noto/Twemoji/Fluent in one book is the
   single biggest "looks generated" tell (Gemini, ChatGPT
   and KDP-seller research all agree). */
var PHS_PIC_EXCEPTION = { jam: 'jam_3.svg', bug: 'bug_1.svg', ham: 'ham_3.svg' };
function canonicalLibPic(C, noun) {
  var lib = (C.PHS_PIC_LIB && C.PHS_PIC_LIB[noun.w]) || [];
  if (!lib.length) return null;
  var ex = PHS_PIC_EXCEPTION[noun.w];
  if (ex) {
    for (var i = 0; i < lib.length; i++) {
      if (lib[i].src.indexOf(ex) !== -1) return lib[i].src;
    }
  }
  var order = ['twemoji', 'noto', 'fluent'];
  for (var o = 0; o < order.length; o++) {
    for (var j = 0; j < lib.length; j++) {
      if (lib[j].via === order[o]) return lib[j].src;
    }
  }
  return lib[0].src;
}

/* The book's resolved art style for an artwork pack
   (fix 2026-12-01 step 4): the style is chosen ONCE per
   book, never per word. 'storybook' = the tool's own
   watercolour PNGs; 'svg' = the illustrated SVG library.
   A style is only eligible when it covers EVERY noun of
   the book's level bank (checked by the caller when the
   book is built); a word missing from the resolved style
   is a recorded fallback (bookData.artFallbacks), never
   a silent style swap. Emoji packs resolve to null —
   their per-word emoji variants are already one style. */
function resolveArtStyle(C, packId, levelId, requested) {
  var pack = (C && C.phsPicturePackById && packId) ? C.phsPicturePackById(packId) : null;
  if (!pack || !(pack.illustrated || pack.storybook)) return null;
  var nouns = C.phsCumulative(levelId).nouns;
  function covers(style) {
    return nouns.every(function (n) {
      if (style === 'storybook') return !!(C.PHS_STORYBOOK && C.PHS_STORYBOOK[n.w]);
      return !!((C.PHS_PIC_LIB && C.PHS_PIC_LIB[n.w]) || []).length;
    });
  }
  if (pack.storybook) {
    if (requested === 'storybook' || requested === 'svg') {
      if (covers(requested)) return requested;
      var other = requested === 'storybook' ? 'svg' : 'storybook';
      return covers(other) ? other : 'svg';
    }
    return covers('storybook') ? 'storybook' : 'svg';
  }
  return 'svg';
}

/* The ordered picture list for one word in one resolved
   style: the storybook style has exactly one picture per
   word; the SVG style has the word's library variants in
   canonical family order (the canonical picture first,
   so occurrence 0 reproduces the pre-fix look). */
function picListForStyle(C, noun, style) {
  if (!noun || !style) return [];
  if (style === 'storybook') {
    return (C.PHS_STORYBOOK && C.PHS_STORYBOOK[noun.w])
      ? ['assets/storybook/' + noun.w + '.png'] : [];
  }
  var lib = ((C.PHS_PIC_LIB && C.PHS_PIC_LIB[noun.w]) || []).slice();
  if (!lib.length) return [];
  var canon = canonicalLibPic(C, noun);
  lib.sort(function (a, b) {
    return (a.src === canon ? 0 : 1) - (b.src === canon ? 0 : 1);
  });
  return lib.map(function (v) { return v.src; });
}

function picFor(C, packId, noun, customPics, variantSel, occ) {
  if (!noun) return '';
  if (customPics && customPics[noun.w]) return customPics[noun.w];
  var pack = (C && C.phsPicturePackById && packId) ? C.phsPicturePackById(packId) : null;
  if (pack && (pack.illustrated || pack.storybook)) {
    /* NEW MODEL (fix 2026-12-01 step 4): the selection
       carries the book's picSeed + resolved art style.
       The variant for a word is a pure function of
       (picSeed, word, occurrence): the FNV-1a hash picks
       the starting variant and each further PRINTED
       occurrence of the word cycles to the next variant,
       so repeats of a word inside one book show different
       artwork instead of the same file again. Same seeds
       -> same pictures, always; no Math.random anywhere. */
    if (variantSel && variantSel.__picSeed != null && variantSel.__style) {
      var list = picListForStyle(C, noun, variantSel.__style);
      if (list.length) {
        var start = hashSeedString(String(variantSel.__picSeed) + '|' + noun.w) % list.length;
        var o = occ == null ? 0 : occ;
        return list[(start + o) % list.length];
      }
      /* word missing from the resolved style: recorded by
         the caller in bookData.artFallbacks; resolve from
         the other style so the book still prints */
      var otherStyle = variantSel.__style === 'storybook' ? 'svg' : 'storybook';
      var other = picListForStyle(C, noun, otherStyle);
      if (other.length) return other[0];
    }
    /* LEGACY MODEL (pre-fix books and editor state): the
       per-word index selection + book-level __src, kept
       byte-compatible so books saved before the fix
       re-render with the pictures they were saved with. */
    var idx = variantSel && variantSel[noun.w] != null ? variantSel[noun.w] : 0;
    var src = pack.storybook && variantSel ? variantSel.__src : null;
    if (src === 'storybook' || src === 'svg') {
      var lib = (C.PHS_PIC_LIB && C.PHS_PIC_LIB[noun.w]) || [];
      if (src === 'storybook' && C.PHS_STORYBOOK && C.PHS_STORYBOOK[noun.w]) {
        return 'assets/storybook/' + noun.w + '.png';
      }
      if (lib.length) {
        return canonicalLibPic(C, noun);
      }
      if (C.PHS_STORYBOOK && C.PHS_STORYBOOK[noun.w]) {
        return 'assets/storybook/' + noun.w + '.png';
      }
    } else {
      var cands = picCandidates(C, pack, noun);
      if (cands.length) {
        if (cands[0].indexOf('storybook') !== -1) return cands[0];
        return canonicalLibPic(C, noun) || cands[0];
      }
    }
  }
  if (pack && pack.variants && pack.variants[noun.w]) return pack.variants[noun.w];
  return noun.e;
}

/* The variant selection for the NEXT book at a level:
   every word with 2+ illustrated variants gets a DIFFERENT
   variant than `prev` (the last book's selection) used —
   so a buyer's second book visibly differs from the first.
   `salt` (the Shuffle button) re-rolls which different
   variant each word lands on. Words with one variant keep
   index 0. Pure and deterministic.
   `extra` (optional, { word: count }) widens a word's
   candidate count for callers that index into the combined
   candidate list. The app no longer passes it: under the
   Storybook pack the art source alternates at BOOK level
   (variantSel.__src, see picFor), so these indexes count
   SVG variants only. Indexes stay valid for narrower packs
   because picFor indexes modulo the candidate count. */
function nextVariantSelection(C, levelId, prev, salt, extra) {
  var lib = C.PHS_PIC_LIB || {};
  var sel = {};
  var prevSel = prev || {};
  C.phsCumulative(levelId).nouns.forEach(function (n) {
    var vars = lib[n.w];
    var count = (vars ? vars.length : 0) + ((extra && extra[n.w]) || 0);
    if (!count) return;
    if (count < 2) { sel[n.w] = 0; return; }
    var p = prevSel[n.w] || 0;
    var step = 1 + (hashSeedString(n.w + '|' + (salt || 0)) % (count - 1));
    sel[n.w] = (p + step) % count;
  });
  return sel;
}

/* A word counts as allowed when it is in the set directly, or
   is a regular plural (s / es) of a bank noun. */
function wordAllowed(word, set, nounWords) {
  var w = String(word).toLowerCase();
  if (set[w]) return true;
  if (w.length > 2 && w.slice(-1) === 's') {
    var base = w.slice(0, -1);
    if (nounWords[base]) return true;
    if (w.slice(-2) === 'es' && nounWords[w.slice(0, -2)]) return true;
  }
  return false;
}

/* validateSentence(sentence, levelId, C) -> { ok, bad: [words] } */
function validateSentence(sentence, levelId, C) {
  var cum = C.phsCumulative(levelId);
  var set = allowedWordSet(C, levelId);
  var nounWords = {};
  cum.nouns.forEach(function (n) { nounWords[n.w] = true; });
  var bad = [];
  sentenceWords(sentence).forEach(function (w) {
    if (!wordAllowed(w, set, nounWords)) bad.push(w);
  });
  return { ok: bad.length === 0, bad: bad };
}

/* ---------- lookups ---------- */

function nounByWord(C, levelId, word) {
  var cum = C.phsCumulative(levelId);
  for (var i = 0; i < cum.nouns.length; i++) if (cum.nouns[i].w === word) return cum.nouns[i];
  return null;
}

function nounsInCategory(C, levelId, cat) {
  return C.phsCumulative(levelId).nouns.filter(function (n) { return n.c === cat; });
}

/* Every bank noun whose word appears in the sentence. */
function nounsInSentence(C, levelId, sentence) {
  var words = {};
  sentenceWords(sentence).forEach(function (w) { words[w.toLowerCase()] = true; });
  return C.phsCumulative(levelId).nouns.filter(function (n) { return !!words[n.w]; });
}

/* ---------- sentence generation ---------- */

/* The semantic class of a noun object under the content
   module (custom words keep their bank category). */
function nounClassOf(C, noun) {
  if (C && C.phsNounClass) return C.phsNounClass(noun);
  if (!noun) return 'objects';
  if (noun.c === 'animals') return 'animal';
  if (noun.c === 'people') return 'person';
  return noun.c;
}
function classAllowed(list, cls) {
  return !!list && (list.indexOf('any') !== -1 || list.indexOf(cls) !== -1);
}

/* Fill one template with bank words. Returns
   { sentence, target, template, fills } where target is the
   noun object the {noun} slot filled (the strip's correct
   picture), or null when the template has no {noun} slot,
   and fills records which bank words filled which slots
   (the semantic check and the tests reason over it).
   With a book context (ctx), noun slots prefer the
   least-used nouns in the book so far — picture usage is
   balanced across the whole book instead of clustering.
   Slot context rules are hard constraints: a noun after
   "a"/"an" (or "a {adj}") must be countable and singular
   in form, a noun right before " is " must not be a
   plural-form noun ("feet"), and a {nounPl} slot never
   takes an uncountable noun. */
function fillTemplate(C, levelId, template, rng, ctx) {
  var cum = C.phsCumulative(levelId);
  var used = {};
  var fills = {};
  var mass = C.PHS_MASS_NOUNS || [];
  var pluralForms = C.PHS_PLURAL_NOUNS || [];
  function nounContextOK(n, context) {
    if (!context) return true;
    if (context.article && (mass.indexOf(n.w) !== -1 || pluralForms.indexOf(n.w) !== -1)) return false;
    if (context.isSubject && pluralForms.indexOf(n.w) !== -1) return false;
    if (context.plural && mass.indexOf(n.w) !== -1) return false;
    /* "has a {noun}" takes only ownable nouns (fix
       2026-12-01 step 3): never "has a sea / day / corn" */
    if (context.hasA && C.phsOwnable && !C.phsOwnable(n)) return false;
    return true;
  }
  function takeNoun(context) {
    var pool = cum.nouns.filter(function (n) { return !used[n.w]; });
    if (!pool.length) pool = cum.nouns;
    pool = themed(pool);
    var filtered = pool.filter(function (n) { return nounContextOK(n, context); });
    if (filtered.length) pool = filtered;
    var n;
    if (ctx && ctx.nounUse) {
      var min = Math.min.apply(null, pool.map(function (x) { return ctx.nounUse[x.w] || 0; }));
      var least = pool.filter(function (x) { return (ctx.nounUse[x.w] || 0) === min; });
      n = pick(rng, least);
    } else {
      n = pick(rng, pool);
    }
    used[n.w] = true;
    if (ctx && ctx.nounUse) ctx.nounUse[n.w] = (ctx.nounUse[n.w] || 0) + 1;
    return n;
  }
  var target = null;
  /* word-theme filter (ctx.themeCats): noun slots prefer
     nouns from the chosen theme's categories while they
     last, then fall back to the full bank — generation
     never starves, it just leans themed first. */
  function themed(pool) {
    if (ctx && ctx.themeCats && ctx.themeCats.length) {
      var t = pool.filter(function (n) { return ctx.themeCats.indexOf(n.c) !== -1; });
      if (t.length) return t;
    }
    return pool;
  }
  function plural(w) {
    if (pluralForms.indexOf(w) !== -1) return w;
    return /(s|x|ch|sh)$/.test(w) ? w + 'es' : w + 's';
  }
  var name1 = pick(rng, cum.names);
  /* the second name is never the first again when the level
     has another name ("Chad and Chad can nap" was a real
     shipped bug) */
  var otherNames = cum.names.filter(function (n) { return n !== name1; });
  var name2 = otherNames.length ? pick(rng, otherNames) : name1;
  var verb1 = pick(rng, cum.verbs);
  var verb2 = pick(rng, cum.verbs.filter(function (v) { return v !== verb1; }).concat(verb1));
  fills.name = name1; fills.name2 = name2; fills.verb = verb1; fills.verb2 = verb2;
  var text = template.replace(/\{nounPl\}|\{noun2\}|\{noun\}|\{name2\}|\{name\}|\{verb2\}|\{verb\}|\{adj\}|\{place\}/g,
    function (slot, offset, string) {
      var prefix = string.slice(0, offset);
      var suffix = string.slice(offset + slot.length);
      switch (slot) {
        case '{noun}': {
          var context = {
            article: /(^|\s)(a|an) $/.test(prefix) || /a \{adj\} $/.test(prefix),
            isSubject: /^ (is|was) /.test(suffix),
            /* "has that {noun}" takes only ownable nouns
               too (re-fix R2 — "has that sea") */
            hasA: /\bhas (an?|that) $/.test(prefix)
          };
          var n0 = takeNoun(context);
          if (!target) { target = n0; fills.noun = n0; } else if (!fills.noun2) { fills.noun2 = n0; }
          return n0.w;
        }
        case '{noun2}': {
          var n2 = takeNoun({
            article: /(^|\s)(a|an) $/.test(prefix) || /a \{adj\} $/.test(prefix),
            isSubject: /^ (is|was) /.test(suffix)
          });
          fills.noun2 = n2;
          return n2.w;
        }
        case '{nounPl}': {
          var np = takeNoun({ plural: true });
          fills.nounPl = np;
          return plural(np.w);
        }
        case '{name}': return name1;
        case '{name2}': return name2;
        case '{verb}': return verb1;
        case '{verb2}': return verb2;
        case '{adj}': { var a = pick(rng, cum.adjectives); fills.adj = a; return a; }
        case '{place}': { var p = pick(rng, cum.places); fills.place = p; return p; }
        default: return slot;
      }
    });
  /* article agreement post-pass (fix 2026-12-01 step 3):
     the templates write "a {noun}" / "an {noun}" blindly,
     which printed "I see a egg" whenever the article and
     the noun's first sound disagreed. The article follows
     the word that actually follows it. */
  text = text.replace(/\ba (?=[aeiouAEIOU])/g, 'an ')
             .replace(/\ban (?=[bcdfghjklmnpqrstvwxzBCDFGHJKLMNPQRSTVWXZ])/g, 'a ');
  return { sentence: text, target: target, template: template, fills: fills };
}

/* ---------- semantic sentence check ---------- */

/* Which noun (or 'person') an {adj} in the template
   describes: attributive ("a {adj} {noun}") -> that noun;
   predicative ("... is/are/was {adj}") -> the nearest
   subject slot before it; the compound template
   "{noun} and the {noun2} are {adj}" -> 'both'. */
function adjectiveSubject(template, fills) {
  if (/\{noun\} and the \{noun2\} are \{adj\}/.test(template)) return 'both';
  /* attributive use: the adjective stands right before its
     noun ("The {adj} {noun} is...", "a {adj} {noun}") */
  if (/\{adj\} \{noun\}/.test(template)) return fills.noun || null;
  var idx = template.indexOf('{adj}');
  var prefix = template.slice(0, idx);
  var candidates = [
    { token: '{nounPl}', value: 'plural' },
    { token: '{noun2}', value: fills.noun2 || null },
    { token: '{noun}', value: fills.noun || null },
    { token: '{name}', value: 'person' }
  ];
  var best = null, bestAt = -1;
  candidates.forEach(function (c) {
    var at = prefix.lastIndexOf(c.token);
    if (at > bestAt) { bestAt = at; best = c.value; }
  });
  return best;
}

/* How one verb slot is used in a template: its subject
   (the nearest subject slot or fixed subject word before
   it — "it" in a second clause points back to the clause's
   noun) and its object (a following "the {noun}" slot), or
   a motion use ("{verb} to the {place}"). */
function verbUse(C, template, slot, fills) {
  var idx = template.indexOf(slot);
  if (idx === -1) return null;
  var prefix = ' ' + template.slice(0, idx);
  var suffix = template.slice(idx + slot.length);
  var subjects = [
    { token: '{name2}', cls: 'person', noun: null },
    { token: '{name}', cls: 'person', noun: null },
    { token: '{noun2}', cls: null, noun: fills.noun2 },
    { token: '{noun}', cls: null, noun: fills.noun },
    { token: ' We ', cls: 'person', noun: null },
    { token: ' They ', cls: 'person', noun: null },
    { token: ' you ', cls: 'person', noun: null },
    { token: ' Who ', cls: 'person', noun: null },
    { token: ' it ', cls: null, noun: fills.noun }
  ];
  var best = null, bestAt = -1;
  subjects.forEach(function (s) {
    var at = prefix.lastIndexOf(s.token);
    if (at > bestAt) { bestAt = at; best = s; }
  });
  var use = { subjectClass: 'person', subjectNoun: null, object: null, objectClass: null, motion: false };
  if (best) {
    use.subjectNoun = best.noun || null;
    use.subjectClass = best.noun ? nounClassOf(C, best.noun) : best.cls;
  }
  var om = /^\s+(the|a) \{(noun2|noun)\}/.exec(suffix);
  if (om) {
    use.object = om[2] === 'noun2' ? fills.noun2 : fills.noun;
    if (use.object) use.objectClass = nounClassOf(C, use.object);
  } else if (/^\s+to the \{place\}/.test(suffix)) {
    use.motion = true;
  }
  return use;
}

/* semanticCheck(C, levelId, template, fills) -> bool.
   The root fix for nonsense sentences: emotion adjectives
   only on people/animals, and every verb used inside its
   frame (valid subject class, valid object class,
   intransitive verbs never take an object, "to the
   {place}" needs a movement verb, a noun never verbs
   itself — "The rain can rain"). Verbs with no frame entry
   are left alone (the frames cover the whole bank). */
function semanticCheck(C, levelId, template, fills) {
  if (!fills) return true;
  var frames = C.PHS_VERB_FRAMES || {};
  var emotions = C.PHS_EMOTION_ADJS || [];
  function animate(noun) { return !!noun && C.phsIsAnimateClass(nounClassOf(C, noun)); }
  if (fills.adj && emotions.indexOf(fills.adj) !== -1) {
    var subj = adjectiveSubject(template, fills);
    if (subj === 'both') {
      if (!animate(fills.noun) || !animate(fills.noun2)) return false;
    } else if (subj === 'plural') {
      if (!animate(fills.nounPl)) return false;
    } else if (subj && subj !== 'person') {
      if (!animate(subj)) return false;
    }
  }
  /* physical-fit adjectives (fix round 2): a shape, taste
     or depth word only describes a noun it can describe —
     "The ram is flat" is decodable and grammatical, and
     still wrong. Same subject resolution as the emotion
     rule; the content module owns the fit table. */
  if (fills.adj && C.PHS_ADJ_FIT && C.PHS_ADJ_FIT[fills.adj] && C.phsAdjFit) {
    var adjOk = function (noun) { return !!noun && C.phsAdjFit(fills.adj, nounClassOf(C, noun)); };
    var asubj = adjectiveSubject(template, fills);
    if (asubj === 'both') {
      if (!adjOk(fills.noun) || !adjOk(fills.noun2)) return false;
    } else if (asubj === 'plural') {
      if (!adjOk(fills.nounPl)) return false;
    } else if (asubj === 'person') {
      if (!C.phsAdjFit(fills.adj, 'person')) return false;
    } else if (asubj) {
      if (!adjOk(asubj)) return false;
    }
  }
  /* place fit (fix 2026-12-01 step 3, replacing the
     round-2 class rule): the noun LOCATED by the sentence
     must physically fit the place FOR THE EXACT
     PREPOSITION PRINTED — in / on / up on / at are
     different claims. The typed gate is content's
     phsFits (noun tags x ground tags); the old
     preposition-blind phsPlaceFit allowed ~4 of every 5
     possible combos, including "The soap is in the
     tree" and "The bus is in the van". Covers template
     sentences and (via the same function) the
     comprehension builder. A second located noun
     ("{noun} and the {noun2} are in the {place}") is
     checked too. */
  if (fills.place && C.phsFits) {
    var pm = / (up on|in|on|at) the \{place\}/.exec(template);
    if (pm) {
      var psubj = fills.noun || fills.nounPl;
      if (psubj && !C.phsFits(psubj, pm[1], fills.place)) return false;
      if (fills.noun2 && /\{noun2\}/.test(template) && !C.phsFits(fills.noun2, pm[1], fills.place)) return false;
    }
  }
  /* "has a {noun}" (fix step 3): the owned noun must be
     ownable — countable, holdable, not a place, time or
     body of water ("Jay has a sea / a day / a corn").
     "has that {noun}" is the same ownership claim with a
     demonstrative (re-fix R2: the Level 4 template slipped
     past this gate — "Tom has that sea / that lake"). */
  if (C.phsOwnable) {
    if (/\bhas an? \{noun\}/.test(template) && fills.noun && !C.phsOwnable(fills.noun)) return false;
    if (/\bhas an? \{noun2\}/.test(template) && fills.noun2 && !C.phsOwnable(fills.noun2)) return false;
    if (/\bhas that \{noun\}/.test(template) && fills.noun && !C.phsOwnable(fills.noun)) return false;
    if (/\bhas that \{noun2\}/.test(template) && fills.noun2 && !C.phsOwnable(fills.noun2)) return false;
    /* "We have a {adj} {noun}" is the same ownership
       claim with an adjective in between ("We have a
       brown lake" is the failure this stops) */
    if (/\bhave an? \{adj\} \{noun\}/.test(template) && fills.noun && !C.phsOwnable(fills.noun)) return false;
  }
  /* abstract and place nouns cannot be located, sat
     upon or kept company (fix step 3): "Where is the
     morning?", "What is on the day?", "The morning is
     with Dan", "The farm is with Sam" — times of day
     and places are not things in places or companions.
     Sky and water-body nouns join the "is with" ban
     (re-fix R2 hand-check: "The rainbow is with Chad",
     "The sea is with Dan" — weather and seas are not
     companions either). */
  if (fills.noun && C.phsNounTags) {
    var ntags = C.phsNounTags(fills.noun);
    if (ntags.abstract && (/^Where is the \{noun\}\?/.test(template) ||
        /^What is (on|in) the \{noun\}\?/.test(template))) return false;
    if ((ntags.abstract || ntags.placeLike || ntags.sky || ntags.waterBody) && /\{noun\} is with /.test(template)) return false;
  }
  /* "can go on the {noun}" is a ride (fix step 3): the
     mount must be a vehicle or a big animal — never a
     bird, a corn or a sprout */
  if (/can go on the \{noun\}/.test(template) && fills.noun && C.phsNounTags) {
    var mtags = C.phsNounTags(fills.noun);
    var rideable = mtags.vehicle || (nounClassOf(C, fills.noun) === 'animal' && mtags.size >= 3);
    if (!rideable) return false;
  }
  var okAll = true;
  [['{verb}', fills.verb], ['{verb2}', fills.verb2]].forEach(function (pair) {
    if (!okAll || !pair[1]) return;
    var frame = frames[pair[1]];
    if (!frame) return;
    var use = verbUse(C, template, pair[0], fills);
    if (!use) return;
    if (use.subjectNoun && use.subjectNoun.w === pair[1]) { okAll = false; return; }
    if (!classAllowed(frame.s, use.subjectClass)) { okAll = false; return; }
    if (use.object) {
      if (!frame.o || !classAllowed(frame.o, use.objectClass)) okAll = false;
      else if (C.phsNounTags) {
        var otags = C.phsNounTags(use.object);
        /* ungraspable objects (re-fix R2): the sky, a body
           of water, a time of day and a PLACE can never be
           a verb's direct object — the class frames let
           them through wherever 'nature' / 'home' is an
           allowed object class ("dig the rainbow", "dig
           the cloud", "cut the sun", "scrub the sea",
           "chop the beach", "wash the shop") */
        if (otags.sky || otags.waterBody || otags.abstract || otags.placeLike) okAll = false;
        /* ride needs a mount (re-fix R2): a vehicle, or an
           animal big enough to carry a rider — the same
           size rule as "can go on the {noun}" above; the
           bare frame allowed "Fred can ride the ant" */
        else if (pair[1] === 'ride' && use.objectClass === 'animal' && (otags.size || 2) < 3) okAll = false;
      }
    } else {
      if (!frame.i) okAll = false;
      else if (use.motion && !frame.m) okAll = false;
    }
  });
  return okAll;
}

/* The content words introduced AT a level (nouns / verbs /
   adjectives / places / extras — not sight words, not
   names): the level's target-pattern practice words. */
function levelWordSet(C, levelId) {
  var lv = C.phsLevelById(levelId);
  var set = {};
  lv.nouns.forEach(function (n) { set[n.w] = true; });
  ['verbs', 'adjectives', 'places', 'extras'].forEach(function (k) {
    lv[k].forEach(function (w) { set[String(w).toLowerCase()] = true; });
  });
  return set;
}
function sentenceHasLevelWord(sentence, set) {
  return sentenceWords(sentence).some(function (w) { return !!set[w.toLowerCase()]; });
}

/* Record a finished item's (template + target noun) pair in
   the book context. Called by the item builders only after
   every item-level check has passed, so rejected candidates
   never consume a pair. */
function commitPair(ctx, filled) {
  if (ctx && filled && filled.target && filled.template) {
    ctx.pairs[filled.template + '|' + filled.target.w] = true;
  }
}

/* Generate one validated, unique sentence at a level.
   `usedSet` (object) tracks sentences already in the book,
   keyed by normalizeSentenceKey (article-only differences
   count as duplicates). With a book context (ctx):
   - the same (template + target noun) pair never repeats
     in one book (checked here, recorded by commitPair);
   - when ctx.requireTarget is set (picture strips), the
     target must exist and sit in a category with at least
     3 members, so near-miss distractors can always be
     drawn from its own group;
   - when ctx.density is set (book builds), sentences that
     practise a word introduced AT this level are preferred:
     the first fully-valid sentence without one is kept as
     a fallback while generation keeps trying for one with.
   Every candidate must also pass the semantic check —
   banks decide what can be said, semantics decides what
   makes sense (no feelings on things, no intransitive
   verbs with objects, no impossible actors). */
function generateSentence(C, levelId, rng, usedSet, ctx) {
  var cum = C.phsCumulative(levelId);
  var lwSet = (ctx && ctx.density) ? levelWordSet(C, levelId) : null;
  var fallback = null;
  for (var attempt = 0; attempt < 200; attempt++) {
    var tpl = pick(rng, cum.templates);
    var filled = fillTemplate(C, levelId, tpl, rng, ctx);
    if (ctx && ctx.requireTarget) {
      if (!filled.target) continue;
      if (nounsInCategory(C, levelId, filled.target.c).length < 3) continue;
    }
    if (ctx && filled.target && ctx.pairs[filled.template + '|' + filled.target.w]) continue;
    var key = normalizeSentenceKey(filled.sentence);
    if (usedSet && usedSet[key]) continue;
    /* blocklist (fix step 3, layer 1): known-bad sentences
       never print, whatever the gates think */
    if ((C.PHS_SENTENCE_BLOCKLIST || []).indexOf(key) !== -1) continue;
    var v = validateSentence(filled.sentence, levelId, C);
    if (!v.ok) continue; // should not happen — banks are the truth; belt & braces
    if (!semanticCheck(C, levelId, filled.template, filled.fills)) continue;
    if (lwSet && attempt < 60 && !sentenceHasLevelWord(filled.sentence, lwSet)) {
      if (!fallback) fallback = filled;
      continue;
    }
    if (usedSet) usedSet[key] = true;
    return filled;
  }
  if (fallback) {
    if (usedSet) usedSet[normalizeSentenceKey(fallback.sentence)] = true;
    return fallback;
  }
  return null;
}

/* ---------- near-miss distractors ---------- */

/* Two distractors for a target noun: same category, and
   neither word may appear in the sentence (exactly-one-match).
   Pictures must also be emoji-distinct from the target's
   picture and from each other under the active picture
   pack — two bank words can share one emoji (dog/pup 🐶,
   jet/plane ✈️), and a strip may never show the same
   picture twice. With a book context, the least-used
   pictures in the book are preferred. Returns [] when the
   category cannot supply two clean distractors. */
/* The next PRINTED occurrence index of a word in this
   book (fix 2026-12-01 step 4): picFor cycles a word's
   variants by occurrence, so the counter may only move
   when a picture is actually committed to an item —
   speculative probes always read occurrence 0. */
function nextPicOcc(ctx, word) {
  if (!ctx || !ctx.picOcc) return 0;
  var o = ctx.picOcc[word] || 0;
  ctx.picOcc[word] = o + 1;
  return o;
}

/* ---------- book-wide target ledger (fix step 5) ----------
   Which words may be a strip's target, and how often.
   The pre-fix rule reset the usage map per section, so a
   small level bank repeated the same words in every
   activity. Now targetUse is BOOK-WIDE: targets are
   chosen least-used-first under a soft cap
   (ceil(targetSlots / poolWords)); the cap relaxes in
   logged tiers only when generation is running out of
   attempts, and a word never repeats WITHIN one activity
   unless that activity's whole pool is exhausted. */
function targetPoolWords(C, levelId) {
  return C.phsCumulative(levelId).nouns.filter(function (n) {
    return nounsInCategory(C, levelId, n.c).length >= 3 && !PHS_NO_PICTURE_TARGET[n.w];
  });
}
function ledgerAccepts(C, levelId, ctx, word, attempt) {
  if (!ctx || !ctx.targetUse) return true;
  if (ctx.sectionTargets && ctx.sectionTargets[word] && !targetPoolExhausted(C, levelId, ctx)) {
    return false; /* never repeat a word within one activity */
  }
  var poolSize = Math.max(1, targetPoolWords(C, levelId).length);
  var slots = ctx.targetSlots || 12;
  var softCap = Math.max(1, Math.ceil(slots / poolSize));
  var hardCap = softCap + 1;
  var used = ctx.targetUse[word] || 0;
  if (used < softCap) return true;
  if (used < hardCap && attempt >= 60) {
    if (ctx.ledgerLog) ctx.ledgerLog.push('tier1: ' + word + ' at ' + used + ' (softCap ' + softCap + ')');
    return true;
  }
  if (attempt >= 140) {
    if (ctx.ledgerLog) ctx.ledgerLog.push('tier2: ' + word + ' at ' + used + ' (hardCap ' + hardCap + ')');
    return true;
  }
  return false;
}

function distractorsFor(C, levelId, sentence, target, rng, ctx) {
  var packId = ctx ? ctx.pack : null;
  var customs = ctx ? ctx.customPics : null;
  var vsel = ctx ? ctx.picVariants : null;
  /* probes read occurrence 0: picture VALUES of different
     words never collide (asset files are per-word), so
     distinctness checks are variant-independent — the
     content of a strip must not depend on picSeed */
  var targetPic = picFor(C, packId, target, customs, vsel, 0);
  var inSentence = {};
  sentenceWords(sentence).forEach(function (w) { inSentence[w.toLowerCase()] = true; });
  var pool = nounsInCategory(C, levelId, target.c).filter(function (n) {
    return n.w !== target.w && !inSentence[n.w] && picFor(C, packId, n, customs, vsel, 0) !== targetPic;
  });
  if (pool.length < 2) return [];
  var shuffled = shuffle(pool, rng);
  if (ctx && ctx.wordPicUse) {
    /* least-printed WORD first (fix step 4: usage is
       tracked per word, not per picture value, so a
       Shuffle can never change which words a strip
       offers — only how they look) */
    shuffled.sort(function (a, b) {
      return (ctx.wordPicUse[a.w] || 0) - (ctx.wordPicUse[b.w] || 0);
    });
  }
  var chosen = [];
  var usedPics = {};
  usedPics[targetPic] = true;
  for (var i = 0; i < shuffled.length && chosen.length < 2; i++) {
    var p = picFor(C, packId, shuffled[i], customs, vsel, 0);
    if (usedPics[p]) continue;
    usedPics[p] = true;
    chosen.push(shuffled[i]);
  }
  return chosen.length === 2 ? chosen : [];
}

function exactlyOneMatch(sentence, correctWord, distractors) {
  var words = {};
  sentenceWords(sentence).forEach(function (w) { words[w.toLowerCase()] = true; });
  if (!words[String(correctWord).toLowerCase()]) return false;
  for (var i = 0; i < distractors.length; i++) {
    if (words[String(distractors[i].w || distractors[i]).toLowerCase()]) return false;
  }
  return true;
}

/* ---------- item builders (one activity row each) ---------- */

/* True when every word that could serve as a picture-
   strip target at this level has already been a target
   in THIS section — only then may a target word repeat
   within the section (fix step 5: the memory is the
   per-section map now; the book-wide counts live in
   ctx.targetUse and never reset). */
function targetPoolExhausted(C, levelId, ctx) {
  if (!ctx || !ctx.sectionTargets) return true;
  var pool = targetPoolWords(C, levelId);
  if (!pool.length) return true;
  return pool.every(function (n) { return !!ctx.sectionTargets[n.w]; });
}

/* Shared success bookkeeping for picture items.
   wordPics: [{ w, e }] — every picture the item prints,
   so usage is tracked per word AND per picture value. */
function commitPictureItem(ctx, filled, wordPics) {
  commitPair(ctx, filled);
  if (!ctx) return;
  if (filled.target) {
    ctx.targetUse[filled.target.w] = (ctx.targetUse[filled.target.w] || 0) + 1;
    if (ctx.sectionTargets) ctx.sectionTargets[filled.target.w] = true;
  }
  (wordPics || []).forEach(function (wp) {
    ctx.picUse[wp.e] = (ctx.picUse[wp.e] || 0) + 1;
    if (ctx.wordPicUse) ctx.wordPicUse[wp.w] = (ctx.wordPicUse[wp.w] || 0) + 1;
  });
}

/* Words that must never be the PICTURE TARGET of a strip:
   their pictures cannot be identified reliably by a child —
   "garden" renders as a single sunflower in the emoji pack,
   and "morning" (a time, pictured as a sunrise) is ambiguous
   against sun/cloud pictures. They still appear inside
   sentences; they just never carry a picture question. */
var PHS_NO_PICTURE_TARGET = { garden: true, morning: true };

/* Read & Circle strip: { type:'circle', sentence, correct:{w,e},
   options: [3 noun objects shuffled] } */
function makeCircleItem(C, levelId, rng, usedSet, ctx) {
  for (var attempt = 0; attempt < 200; attempt++) {
    var filled = generateSentence(C, levelId, rng, null, ctx);
    if (!filled || !filled.target) continue;
    if (PHS_NO_PICTURE_TARGET[filled.target.w]) continue;
    /* book-wide target ledger (fix step 5): least-used
       first under a soft cap, no repeat within the
       activity — replaces the per-section reset rule */
    if (!ledgerAccepts(C, levelId, ctx, filled.target.w, attempt)) continue;
    var ds = distractorsFor(C, levelId, filled.sentence, filled.target, rng, ctx);
    if (ds.length < 2) continue;
    var key = normalizeSentenceKey(filled.sentence);
    if (usedSet && usedSet[key]) continue;
    if (usedSet) usedSet[key] = true;
    var packId = ctx ? ctx.pack : null;
    var customs = ctx ? ctx.customPics : null;
    var vsel = ctx ? ctx.picVariants : null;
    var options = shuffle([filled.target].concat(ds), rng).map(function (n) {
      return { w: n.w, e: picFor(C, packId, n, customs, vsel, nextPicOcc(ctx, n.w)) };
    });
    commitPictureItem(ctx, filled, options);
    var correctOpt = null;
    options.forEach(function (o) { if (o.w === filled.target.w) correctOpt = o; });
    return {
      type: 'circle', sentence: filled.sentence,
      correct: { w: filled.target.w, e: correctOpt ? correctOpt.e : picFor(C, packId, filled.target, customs, vsel, 0) },
      options: options
    };
  }
  return null;
}

/* Sentence Builder item: the sentence with its target noun
   blanked; choices = the noun + 2 same-category words. */
function makeBuilderItem(C, levelId, rng, usedSet, ctx) {
  for (var attempt = 0; attempt < 200; attempt++) {
    var filled = generateSentence(C, levelId, rng, null, ctx);
    if (!filled || !filled.target) continue;
    if (PHS_NO_PICTURE_TARGET[filled.target.w]) continue;
    if (!ledgerAccepts(C, levelId, ctx, filled.target.w, attempt)) continue;
    var ds = distractorsFor(C, levelId, filled.sentence, filled.target, rng, ctx);
    if (ds.length < 2) continue;
    var key = normalizeSentenceKey(filled.sentence);
    if (usedSet && usedSet[key]) continue;
    if (usedSet) usedSet[key] = true;
    var packId = ctx ? ctx.pack : null;
    var pic = { w: filled.target.w, e: picFor(C, packId, filled.target, ctx ? ctx.customPics : null, ctx ? ctx.picVariants : null, nextPicOcc(ctx, filled.target.w)) };
    commitPictureItem(ctx, filled, [pic]);
    var blanked = filled.sentence.replace(new RegExp('\\b' + filled.target.w + '\\b', 'i'), '______');
    return {
      type: 'builder', sentence: filled.sentence, blanked: blanked,
      pic: pic,
      answer: filled.target.w,
      choices: shuffle([filled.target.w].concat(ds.map(function (n) { return n.w; })), rng)
    };
  }
  return null;
}

/* Read & Draw / Trace item: just a validated sentence. */
function makeTextItem(C, levelId, rng, usedSet, type, ctx) {
  var filled = generateSentence(C, levelId, rng, usedSet, ctx);
  if (!filled) return null;
  commitPair(ctx, filled);
  return { type: type, sentence: filled.sentence };
}

/* Picture Comprehension item, generated from level data so the
   passage always validates and the answers always match it.
   Scene: name + noun + (place from level 2 up, else an
   adjective the picture shows). Where-answers at level 1 come
   from the picture (place emoji in the scene) — a decodable
   Where sentence needs on/in, which arrive at Level 2. */
function makeCompItem(C, levelId, rng, usedSet, ctx) {
  var cum = C.phsCumulative(levelId);
  var packId = ctx ? ctx.pack : null;
  var customs = ctx ? ctx.customPics : null;
  var vsel = ctx ? ctx.picVariants : null;
  for (var attempt = 0; attempt < 200; attempt++) {
    var name = pick(rng, cum.names);
    /* the scene noun follows "has a ..." — it must be an
       OWNABLE noun (fix 2026-12-01 step 3): countable and
       holdable, never a mass noun ("has a wax"), never a
       plural form ("has a feet"), never a place, a time
       or a body of water ("has a sea / day / garden") */
    var nounPool = cum.nouns.filter(function (n) {
      return nounsInCategory(C, levelId, n.c).length >= 3 &&
        (!C.phsOwnable || C.phsOwnable(n));
    });
    if (ctx && ctx.themeCats && ctx.themeCats.length) {
      var themedPool = nounPool.filter(function (n) { return ctx.themeCats.indexOf(n.c) !== -1; });
      if (themedPool.length) nounPool = themedPool;
    }
    if (!nounPool.length) return null;
    /* the passage's adjective must fit the noun: a feeling
       word (sad / mad / glad) can only describe a person or
       an animal — never "The can is sad". Computed per noun
       so the pick below can require a viable pairing. */
    var adjPoolFor = function (n) {
      return cum.adjectives.filter(function (a) {
        if ((C.PHS_EMOTION_ADJS || []).indexOf(a) !== -1 &&
            !C.phsIsAnimateClass(nounClassOf(C, n))) return false;
        if (C.PHS_ADJ_FIT && C.PHS_ADJ_FIT[a] && C.phsAdjFit &&
            !C.phsAdjFit(a, nounClassOf(C, n))) return false;
        return true;
      });
    };
    /* prefer the least-used scene picture in the book; on
       most attempts, prefer nouns introduced AT this level
       so the passage practises the level's own words */
    var pickPool = nounPool;
    var lvlPool = nounPool.filter(function (n) { return levelWordSet(C, levelId)[n.w]; });
    if (lvlPool.length && rng() < 0.75) pickPool = lvlPool;
    /* R1 fix (re-audit 2026-12-01): only nouns that at
       least one adjective can describe may enter the pick.
       At Level 1 the only adjectives are the emotion words
       sad/mad, which fit animate nouns only — but the
       book-wide least-used ledger below steered the pick
       to the non-animate leftovers (map/bag/tag/ham/yam),
       leaving the adjective pool empty on all 200 attempts
       so makeCompItem returned null and the whole section
       silently vanished from ~half of L1 books. Filtering
       to viable nouns FIRST keeps the ledger's balancing
       (it still picks least-used) while guaranteeing every
       attempt can complete. */
    var viablePool = pickPool.filter(function (n) { return adjPoolFor(n).length > 0; });
    if (viablePool.length) pickPool = viablePool;
    var noun = pick(rng, pickPool);
    if (ctx && ctx.wordPicUse) {
      /* least-printed WORD first (fix step 4: per-word
         usage, so picture choices never depend on which
         artwork variant a seed happened to pick) */
      var minUse = Math.min.apply(null, pickPool.map(function (n) { return ctx.wordPicUse[n.w] || 0; }));
      var least = pickPool.filter(function (n) { return (ctx.wordPicUse[n.w] || 0) === minUse; });
      noun = pick(rng, least);
    }
    var adjPool = adjPoolFor(noun);
    if (!adjPool.length) continue;
    var adj = pick(rng, adjPool);
    /* the article agrees with the noun's first sound —
       comp builds its sentences directly, so it applies
       the same a/an rule as fillTemplate's post-pass
       (never "has a egg") */
    var s1 = name + ' has ' + (/^[aeiou]/i.test(noun.w) ? 'an ' : 'a ') + noun.w + '.';
    var s2, place = null;
    if (levelId >= 2) {
      /* the passage's place AND preposition must
         physically fit its noun (fix 2026-12-01 step 3):
         the place is drawn from places where at least one
         preposition fits, and the preposition is then
         chosen from the ones that fit — the old code
         picked the place by the preposition-blind class
         rule and flipped a coin between on/in, printing
         "The soap is in the tree" and "The bus is in the
         van" */
      var fitsPreps = function (p) {
        return ['in', 'on'].filter(function (pr) { return !C.phsFits || C.phsFits(noun, pr, p); });
      };
      var fitPlaces = cum.places.filter(function (p) { return fitsPreps(p).length > 0; });
      place = pick(rng, fitPlaces.length ? fitPlaces : cum.places);
      var preps = fitsPreps(place);
      var prep = preps.length ? pick(rng, preps) : (rng() < 0.5 ? 'in' : 'on');
      s2 = 'The ' + noun.w + ' is ' + prep + ' the ' + place + '.';
    } else {
      s2 = 'The ' + noun.w + ' is ' + adj + '.';
    }
    var passage = s1 + ' ' + s2;
    var pkey = normalizeSentenceKey(passage);
    if (usedSet && usedSet[pkey]) continue;
    var v = validateSentence(passage, levelId, C);
    if (!v.ok) continue;
    if (usedSet) usedSet[pkey] = true;
    var nameChoices = shuffle([name].concat(
      shuffle(cum.names.filter(function (n) { return n !== name; }), rng).slice(0, 2)), rng);
    var nounChoices = shuffle(nounsInCategory(C, levelId, noun.c)
      .filter(function (n) { return n.w !== noun.w; }), rng).slice(0, 2)
      .map(function (n) { return n.w; });
    nounChoices = shuffle([noun.w].concat(nounChoices), rng);
    var questions = [
      { label: 'Who', q: 'Who has ' + (/^[aeiou]/i.test(noun.w) ? 'an ' : 'a ') + noun.w + '?', choices: nameChoices, answer: name },
      { label: 'What', q: 'What does ' + name + ' have?', choices: nounChoices, answer: noun.w }
    ];
    if (levelId >= 2 && place) {
      var placeChoices = shuffle([place].concat(
        shuffle(cum.places.filter(function (p) { return p !== place; }), rng).slice(0, 2)), rng)
        .map(function (p) { return 'the ' + p; });
      questions.push({ label: 'Where', q: 'Where is the ' + noun.w + '?', choices: placeChoices, answer: 'the ' + place });
    } else {
      var adjChoices = shuffle([adj].concat(
        shuffle(cum.adjectives.filter(function (a) { return a !== adj; }), rng).slice(0, 2)), rng);
      questions.push({ label: 'What', q: 'What is the ' + noun.w + ' like?', choices: adjChoices, answer: adj });
      questions[2].label = 'How';
    }
    /* scene: the reader character + the passage's noun, in
       the book's ONE art source. The character is drawn
       with the kid noun's picture under the active pack
       (storybook/illustrated artwork under artwork packs —
       never a raw emoji person mixed into illustrated
       scenes; the classic emoji under emoji packs). When
       the noun IS the kid, the girl takes the character
       spot, so the scene never shows one picture twice.
       Fix step 5: the character ROTATES between the two
       child words per comprehension section (seeded by
       picSeed, never the same child twice in a row) —
       the pre-fix book led every scene with the same kid
       picture, 3–4 times per book. Legacy selections
       (no picSeed) keep the old kid-first rule. */
    var kidNoun = nounByWord(C, 8, 'kid');
    var girlNoun = nounByWord(C, 8, 'girl');
    var charNoun = kidNoun;
    if (ctx && ctx.picSel && ctx.picSel.__picSeed != null && kidNoun && girlNoun) {
      var childPool = [kidNoun, girlNoun];
      var cStart = hashSeedString(String(ctx.picSel.__picSeed) + '|child') % childPool.length;
      charNoun = childPool[(cStart + (ctx.compCount || 0)) % childPool.length];
      ctx.compCount = (ctx.compCount || 0) + 1;
      if (charNoun.w === noun.w) {
        charNoun = childPool.filter(function (c) { return c.w !== noun.w; })[0] || charNoun;
      }
    } else if (noun.w === 'kid') {
      charNoun = girlNoun || kidNoun;
    }
    var nounPic = picFor(C, packId, noun, customs, vsel, nextPicOcc(ctx, noun.w));
    var charPic = charNoun ? picFor(C, packId, charNoun, customs, vsel, nextPicOcc(ctx, charNoun.w)) : '🧒';
    var scene = charPic + ' ' + nounPic;
    if (ctx) {
      ctx.picUse[nounPic] = (ctx.picUse[nounPic] || 0) + 1;
      ctx.picUse[charPic] = (ctx.picUse[charPic] || 0) + 1;
      if (ctx.wordPicUse) {
        ctx.wordPicUse[noun.w] = (ctx.wordPicUse[noun.w] || 0) + 1;
        if (charNoun) ctx.wordPicUse[charNoun.w] = (ctx.wordPicUse[charNoun.w] || 0) + 1;
      }
    }
    return { type: 'comp', passage: passage, scene: scene, questions: questions };
  }
  return null;
}

/* Story Sequencing item: a sequence LEVEL-LOCKED to this
   level (min === levelId — a story never repeats across
   levels in the series), steps shuffled for printing;
   `order` holds the correct step indexes in print order ->
   answer key derives from it. */
function makeSeqItem(C, levelId, rng, usedSeq) {
  var pool = C.PHS_SEQUENCES.filter(function (s) {
    return s.min === levelId && !(usedSeq && usedSeq[s.id]);
  });
  if (!pool.length) return null;
  var seq = pick(rng, pool);
  if (usedSeq) usedSeq[seq.id] = true;
  var order = shuffle([0, 1, 2], rng);
  return {
    type: 'seq', title: seq.title, seqId: seq.id,
    printed: order.map(function (i) { return seq.steps[i]; }),
    correctOrder: seq.steps.slice()
  };
}

/* ---------- own sentences (custom level) ---------- */

/* Parse the buyer's own-sentences text: one per line,
   "Sentence | 🐱" — the emoji is optional; when given it must
   be a bank noun's emoji (any level) so distractors can be
   drawn from its category. */
function parseCustomSentences(C, text) {
  var byEmoji = {};
  [1, 2, 3, 4, 5, 6, 7, 8].forEach(function (lv) {
    C.phsCumulative(lv).nouns.forEach(function (n) { byEmoji[n.e] = n; });
  });
  var items = [];
  String(text || '').split('\n').forEach(function (line) {
    var raw = line.trim();
    if (!raw) return;
    var parts = raw.split('|');
    var sentence = parts[0].trim();
    var emoji = parts.length > 1 ? parts[1].trim() : '';
    if (!sentence) return;
    items.push({ sentence: sentence, noun: emoji ? (byEmoji[emoji] || null) : null, emoji: emoji });
  });
  return items.slice(0, 150);
}

/* Check a buyer-typed sentence against a level: returns the
   words that are NEITHER bank/sight/name words at that level
   NOR decodable with the level's graphemes. An empty list
   means the sentence is honest at that level; a non-empty
   list means the book must not silently claim it is
   decodable there. */
function sentenceLevelCheck(C, levelId, sentence) {
  var allowed = allowedWordSet(C, levelId);
  var bad = [];
  sentenceWords(sentence).forEach(function (w) {
    var lw = w.toLowerCase();
    if (allowed[lw]) return;
    if (lw.length >= 2 && validateCustomWord(C, levelId, lw).ok) return;
    if (bad.indexOf(lw) === -1) bad.push(lw);
  });
  return bad;
}

/* Turn parsed own-sentences into circle strips. When the buyer
   picked a picture, it is the correct one; distractors are
   auto-drawn from the same category, never using a word that
   appears in the sentence. Without a picture, the first bank
   noun found in the sentence becomes the target. A buyer's
   own uploaded picture for a word (customPics) replaces its
   emoji here too. Targets, distractors and the decodability
   check all use the BOOK's level (levelId) — not Level 8. */
function makeCustomItems(C, parsed, rng, customPics, packId, variantSel, levelId) {
  var bookLevel = levelId || 8;
  function picOf(n) { return picFor(C, packId, n, customPics, variantSel); }
  var items = [];
  parsed.forEach(function (p) {
    var warnWords = sentenceLevelCheck(C, bookLevel, p.sentence);
    var target = p.noun;
    if (!target) {
      var found = nounsInSentence(C, bookLevel, p.sentence);
      if (found.length) target = found[0];
    }
    if (!target) { items.push({ type: 'draw', sentence: p.sentence, custom: true, warnWords: warnWords }); return; }
    var inSentence = {};
    sentenceWords(p.sentence).forEach(function (w) { inSentence[w.toLowerCase()] = true; });
    var targetPic = picOf(target);
    var pool = C.phsCumulative(bookLevel).nouns.filter(function (n) {
      return n.c === target.c && n.w !== target.w && !inSentence[n.w] && picOf(n) !== targetPic;
    });
    if (pool.length < 2) { items.push({ type: 'draw', sentence: p.sentence, custom: true, warnWords: warnWords }); return; }
    /* two distractors whose pictures also differ from
       each other — a strip never shows one picture twice */
    var shuffledPool = shuffle(pool, rng);
    var ds = [];
    var seenPics = {};
    seenPics[targetPic] = true;
    for (var di = 0; di < shuffledPool.length && ds.length < 2; di++) {
      if (seenPics[picOf(shuffledPool[di])]) continue;
      seenPics[picOf(shuffledPool[di])] = true;
      ds.push(shuffledPool[di]);
    }
    if (ds.length < 2) { items.push({ type: 'draw', sentence: p.sentence, custom: true, warnWords: warnWords }); return; }
    items.push({
      type: 'circle', sentence: p.sentence, custom: true, warnWords: warnWords,
      correct: { w: target.w, e: targetPic },
      options: shuffle([target].concat(ds), rng).map(function (n) { return { w: n.w, e: picOf(n) }; })
    });
  });
  return items;
}

/* ---------- buyer's own words + pictures ---------- */

/* Multi-letter graphemes of English phonics. A grapheme is
   AVAILABLE at a level only when it actually occurs inside
   a cumulative bank word at that level (nouns / verbs /
   adjectives / places / extras — sight words are whole-word
   exceptions and never lend their letters). This keeps the
   custom-word check honest: "sh" unlocks exactly when the
   bank itself starts using it (Level 4), vowel teams at
   Level 7, and so on. */
var PHS_GRAPHEMES = ['tch', 'dge', 'igh',
  'sh', 'ch', 'th', 'wh', 'ck', 'ng', 'nk', 'qu', 'ph',
  'ai', 'ay', 'ea', 'ee', 'ey', 'ie', 'oa', 'oe', 'oo', 'ou', 'ow', 'oy', 'oi',
  'au', 'aw', 'ew', 'ue', 'ar', 'er', 'ir', 'or', 'ur'];

function graphemeInventory(C, levelId) {
  var cum = C.phsCumulative(levelId);
  var words = [];
  cum.nouns.forEach(function (n) { words.push(n.w); });
  ['verbs', 'adjectives', 'places', 'extras'].forEach(function (k) {
    cum[k].forEach(function (w) { words.push(String(w).toLowerCase()); });
  });
  var graphemes = {};
  PHS_GRAPHEMES.forEach(function (g) {
    if (words.some(function (w) { return w.indexOf(g) !== -1; })) graphemes[g] = true;
  });
  words.forEach(function (w) {
    for (var i = 0; i < w.length; i++) graphemes[w[i]] = true;
  });
  /* split digraphs (a_e as in cake): vowel + consonant +
     final e, available when a bank word shows the pattern */
  var split = {};
  words.forEach(function (w) {
    var m = /^.+([aeiou])[bcdfghjklmnpqrstvwxz]e$/.exec(w);
    if (m) split[m[1] + '_e'] = true;
  });
  return { graphemes: graphemes, split: split };
}

/* Try to segment a word into available graphemes
   (longest-first, with backtracking). A standalone final
   "e" is never a grapheme — a word-final e must arrive via
   a split digraph or a vowel team. Returns the grapheme
   list, or null when the word cannot be sounded out with
   the level's patterns. */
function segmentWord(word, inv) {
  function rec(pos, acc, hasVowel) {
    if (pos === word.length) return hasVowel ? acc : null;
    /* split digraph, only as the last three letters */
    if (pos + 3 === word.length && word[pos + 2] === 'e' &&
        'aeiou'.indexOf(word[pos]) !== -1 &&
        'bcdfghjklmnpqrstvwxz'.indexOf(word[pos + 1]) !== -1 &&
        inv.split[word[pos] + '_e']) {
      var done = rec(pos + 3, acc.concat(word[pos] + '_e'), true);
      if (done) return done;
    }
    var rest = word.slice(pos);
    var candidates = PHS_GRAPHEMES.filter(function (g) {
      return inv.graphemes[g] && rest.indexOf(g) === 0;
    }).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < candidates.length; i++) {
      var g = candidates[i];
      var r = rec(pos + g.length, acc.concat(g), hasVowel || /[aeiou]/.test(g));
      if (r) return r;
    }
    var ch = word[pos];
    if (inv.graphemes[ch] && !(ch === 'e' && pos === word.length - 1)) {
      return rec(pos + 1, acc.concat(ch), hasVowel || 'aeiou'.indexOf(ch) !== -1);
    }
    return null;
  }
  return rec(0, [], false);
}

/* validateCustomWord(C, levelId, word) -> { ok, reason?, word }
   The gate for the buyer's own added words:
   - 'letters': not one clean a-z word (2-14 letters);
   - 'bank': already usable at this level (bank word or a
     regular plural) — no need to add it;
   - 'sounds': cannot be sounded out with this level's
     graphemes (also rejects words that merely CONTAIN a
     not-yet-taught grapheme, e.g. "fish" before Level 4,
     even though f-i-s-h are all known letters). */
function validateCustomWord(C, levelId, rawWord) {
  var word = String(rawWord == null ? '' : rawWord).trim().toLowerCase();
  if (!/^[a-z]{2,14}$/.test(word)) return { ok: false, reason: 'letters', word: word };
  if (validateSentence(word, levelId, C).ok) return { ok: false, reason: 'bank', word: word };
  var inv = graphemeInventory(C, levelId);
  for (var i = 0; i < PHS_GRAPHEMES.length; i++) {
    var g = PHS_GRAPHEMES[i];
    if (!inv.graphemes[g] && word.indexOf(g) !== -1) {
      return { ok: false, reason: 'sounds', word: word };
    }
  }
  var seg = segmentWord(word, inv);
  if (!seg) return { ok: false, reason: 'sounds', word: word };
  return { ok: true, word: word, graphemes: seg };
}

/* A content view whose cumulative banks also carry the
   buyer's own words (at most 3, enforced by the caller):
   each custom word joins the nouns from the level it was
   validated at upwards, with its uploaded picture as its
   picture. Words that duplicate a bank noun are skipped —
   the customPics override covers those. Everything else
   about the content module is forwarded untouched. */
function contentWithCustomWords(C, customWords) {
  var list = (customWords || []).filter(function (cw) {
    return cw && cw.w && cw.img && cw.c;
  });
  if (!list.length) return C;
  var wrapped = {};
  Object.keys(C).forEach(function (k) { wrapped[k] = C[k]; });
  wrapped.phsCumulative = function (levelId) {
    var cum = C.phsCumulative(levelId);
    var have = {};
    cum.nouns.forEach(function (n) { have[n.w] = true; });
    var extra = list.filter(function (cw) {
      return (cw.level || 1) <= levelId && !have[cw.w];
    }).map(function (cw) {
      return { w: cw.w, e: cw.img, c: cw.c, custom: true };
    });
    if (extra.length) {
      cum = {
        nouns: cum.nouns.concat(extra), verbs: cum.verbs, adjectives: cum.adjectives,
        places: cum.places, names: cum.names, extras: cum.extras,
        sight: cum.sight, templates: cum.templates
      };
    }
    return cum;
  };
  return wrapped;
}

/* Map from a bank emoji to the buyer's uploaded picture,
   for the places that print a raw bank emoji rather than
   going through picFor: story-sequence step pictures and
   the covers' decorative sets. Only UNAMBIGUOUS emojis are
   mapped — an emoji shared by two bank words (🐶 = dog and
   pup) is never remapped, so one word's picture can never
   leak onto another word's story. */
function customDecoMap(C, customPics) {
  var map = {};
  if (!customPics) return map;
  var counts = {};
  C.phsCumulative(8).nouns.forEach(function (n) { counts[n.e] = (counts[n.e] || 0) + 1; });
  Object.keys(customPics).forEach(function (word) {
    var noun = nounByWord(C, 8, word);
    if (noun && counts[noun.e] === 1) map[noun.e] = customPics[word];
  });
  return map;
}

/* Split a picture string into its emoji grapheme
   clusters (code points + variation selectors, skin
   tones and ZWJ joins stay with their base glyph), so a
   composite step picture like 🐱🎩 can be resolved part
   by part. Plain strings come back as one cluster. */
function emojiClusters(str) {
  var chars = Array.from(String(str == null ? '' : str));
  var clusters = [];
  var cur = '';
  for (var i = 0; i < chars.length; i++) {
    var cp = chars[i].codePointAt(0);
    if (cp === 0xFE0F || cp === 0x20E3 || (cp >= 0x1F3FB && cp <= 0x1F3FF)) { cur += chars[i]; continue; }
    if (cp === 0x200D) { cur += chars[i]; if (i + 1 < chars.length) { cur += chars[i + 1]; i++; } continue; }
    if (cur) clusters.push(cur);
    cur = chars[i];
  }
  if (cur) clusters.push(cur);
  return clusters;
}

/* Read & Circle page fill (audit D1): the book paginates
   strictly in section order under a no-picture-repeat
   rule per page, so strips generated back-to-back that
   share a picture close pages early and leave near-empty
   pages (the default build printed 1,1,3,2,2,2,1 strips
   per page). Arrange the section's items by SIMULATING
   that exact pagination (comfortable capacity 4 — the
   tightest the book ever uses) and filling each simulated
   page greedily: the opener that admits the fullest page
   wins, then the first clash-free strip fills each slot.
   First occurrences of each target are arranged before
   any repeat, so the target-rotation rule still holds in
   printed order. Only the array order changes — printed
   numbers follow the array and the answer keys are
   derived from the printed items, so both stay exact. */
function arrangeCircleItems(items) {
  var cap = 4; /* book.js CAPACITY.circle (comfortable) */
  var seen = {};
  var firsts = [], repeats = [];
  (items || []).forEach(function (it) {
    if (seen[it.correct.w]) repeats.push(it);
    else { seen[it.correct.w] = true; firsts.push(it); }
  });
  function arrangeRun(pool) {
    var out = [];
    pool = pool.slice();
    while (pool.length) {
      var best = null;
      for (var oi = 0; oi < pool.length; oi++) {
        var rest = pool.slice();
        var opener = rest.splice(oi, 1)[0];
        var page = [opener];
        var pics = {};
        opener.options.forEach(function (o) { pics[o.e] = true; });
        while (page.length < cap) {
          var fi = -1;
          for (var j = 0; j < rest.length; j++) {
            var clash = rest[j].options.some(function (o) { return pics[o.e]; });
            if (!clash) { fi = j; break; }
          }
          if (fi === -1) break;
          var nxt = rest.splice(fi, 1)[0];
          page.push(nxt);
          nxt.options.forEach(function (o) { pics[o.e] = true; });
        }
        if (!best || page.length > best.page.length) {
          best = { page: page };
          if (page.length >= cap) break;
        }
      }
      /* commit the winning page: remove its items from
         the pool (the simulation worked on copies) */
      best.page.forEach(function (pg) {
        var k = pool.indexOf(pg);
        if (k !== -1) pool.splice(k, 1);
        out.push(pg);
      });
    }
    return out;
  }
  var repeatSet = new Set(repeats);
  return repairPageFill(arrangeRun(firsts).concat(arrangeRun(repeats)), cap, repeatSet);
}

/* Tail repair for the arrangement: the greedy fill is
   myopic — it can strand the last items of a section in
   2,1,1 pages even when a fuller packing exists. Simulate
   the real pagination of the arranged order and, while a
   non-final page holds a single strip, try moving or
   swapping items (deterministically, best improvement
   wins) until no such page remains or no move helps.
   A move is accepted only if the firsts-before-repeats
   order survives — the target-rotation rule depends on
   it — and the page profile strictly improves. */
function repairPageFill(arranged, cap, repeatSet) {
  function picsOf(it) { return it.options.map(function (o) { return o.e; }); }
  function simulate(order) {
    var sizes = [];
    var curPics = null;
    var curSize = 0;
    order.forEach(function (it) {
      var ps = picsOf(it);
      var clash = false;
      if (curPics && curSize < cap) {
        for (var i = 0; i < ps.length; i++) if (curPics[ps[i]]) { clash = true; break; }
      }
      if (!curPics || curSize >= cap || clash) {
        if (curPics) sizes.push(curSize);
        curPics = {}; curSize = 0;
      }
      ps.forEach(function (p) { curPics[p] = true; });
      curSize++;
    });
    if (curPics) sizes.push(curSize);
    return sizes;
  }
  function score(sizes) {
    var bad = 0, sq = 0;
    sizes.forEach(function (n, i) { if (n === 1 && i < sizes.length - 1) bad++; sq += n * n; });
    return { bad: bad, pages: sizes.length, sq: sq };
  }
  function better(a, b) {
    if (a.bad !== b.bad) return a.bad < b.bad;
    if (a.pages !== b.pages) return a.pages < b.pages;
    return a.sq < b.sq;
  }
  var order = arranged.slice();
  var curScore = score(simulate(order));
  for (var iter = 0; iter < 16 && curScore.bad > 0; iter++) {
    /* locate the lone item of the first bad page */
    var sizes = simulate(order);
    var pos = 0, lonePos = -1;
    for (var pi = 0; pi < sizes.length - 1; pi++) {
      if (sizes[pi] === 1) { lonePos = pos; break; }
      pos += sizes[pi];
    }
    if (lonePos === -1) break;
    var candidates = [];
    var i, cand;
    for (i = 0; i < order.length; i++) {           /* swap the lone item with any other */
      if (i === lonePos) continue;
      cand = order.slice();
      var t = cand[lonePos]; cand[lonePos] = cand[i]; cand[i] = t;
      candidates.push(cand);
    }
    for (i = 0; i < order.length; i++) {           /* move any item next to the lone one */
      if (i === lonePos || i === lonePos + 1) continue;
      cand = order.slice();
      var mv = cand.splice(i, 1)[0];
      cand.splice(i < lonePos ? lonePos : lonePos + 1, 0, mv);
      candidates.push(cand);
    }
    var bestCand = null, bestScore = curScore;
    candidates.forEach(function (c) {
      /* firsts-before-repeats guard, by item identity */
      var seenRep = false, legal = true;
      for (var k = 0; k < c.length; k++) {
        if (repeatSet.has(c[k])) seenRep = true;
        else if (seenRep) { legal = false; break; }
      }
      if (!legal) return;
      var sc = score(simulate(c));
      if (better(sc, bestScore)) { bestScore = sc; bestCand = c; }
    });
    if (!bestCand) break;
    order = bestCand;
    curScore = bestScore;
  }
  return order;
}

/* Read & Circle answer-slot balance (audit D3): a plain
   shuffle let one book put the correct picture in slot 3
   six times running and never in slot 2 — a child could
   pattern-guess instead of reading. Deal the correct
   answers across the three slots as evenly as the count
   allows (counts differ by at most one, every slot is
   used), the deal itself shuffled with the book's rng. */
function balanceCircleAnswerSlots(items, rng) {
  var circle = (items || []).filter(function (it) { return it.type === 'circle'; });
  if (circle.length < 2) return;
  var plan = [];
  for (var i = 0; i < circle.length; i++) plan.push(i % 3);
  plan = shuffle(plan, rng);
  circle.forEach(function (it, k) {
    var want = plan[k];
    var cur = -1;
    it.options.forEach(function (o, j) { if (o.w === it.correct.w) cur = j; });
    if (cur === -1 || cur === want) return;
    var tmp = it.options[want];
    it.options[want] = it.options[cur];
    it.options[cur] = tmp;
  });
}

/* ---------- book data assembly ---------- */

/*
 * buildBookData(cfg, C) -> bookData
 * cfg: {
 *   level, title, childName, seed,
 *   pack: picture pack id (optional; 'classic' default) —
 *         changes the pictures, never the words,
 *   activities: [ { id, count } in print order ],
 *   customText: buyer's own-sentences text (optional; its
 *               strips join the Read & Circle section, or form
 *               their own section when circle is not selected),
 *   customPics: { word: dataURL } — the buyer's own uploaded
 *               pictures; they replace that word's picture
 *               everywhere and beat every picture pack,
 *   customWords: [ { w, img, c, level } ] — up to 3 words the
 *               buyer added with their own picture; each was
 *               validated as decodable at its level before
 *               being accepted (see validateCustomWord),
 *   picVariants: { word: variantIndex } — the rotation
 *               selection for the Illustrated pack (see
 *               nextVariantSelection); ignored by other packs
 * }
 * bookData: { id, level, levelName, title, childName,
 *   focusWords: [sight words], sections: [{ activity, items }],
 *   answerKeys: [{ activity, entries: [strings] }] }
 * Answer keys are derived HERE from the finished sections —
 * the same item objects the book prints.
 */
function buildBookData(cfg, C) {
  var level = C.phsLevelById(cfg.level);
  var customPics = cfg.customPics || {};
  var customWords = (cfg.customWords || []).slice(0, 3);
  /* from here on the engine works against a content view
     that also carries the buyer's own words */
  C = contentWithCustomWords(C, customWords);
  /* two seeds (fix 2026-12-01 step 4): the CONTENT seed
     (cfg.seed — words, sentences, answers) and the
     PICTURE seed (cfg.picSeed — which artwork variant
     each word shows). They are independent on purpose:
     Shuffle changes picSeed only, so the words and the
     answer key of a book can never change under it.
     cfg.contentSeed is accepted as an explicit alias. */
  var contentSeed = cfg.contentSeed || cfg.seed || ('L' + level.id + '|' + (cfg.title || '') + '|' + (cfg.childName || ''));
  var seed = contentSeed;
  var rng = makeRng(seed);
  var bookId = 'BOOK-' + hashSeedString(seed).toString(36).toUpperCase().slice(0, 6);
  var usedSet = {};
  var usedSeq = {};
  var sections = [];
  /* book context: pair uniqueness, the book-wide target
     ledger, per-section target memory, and book-wide
     picture balancing */
  var pack = C.phsPicturePackById ? C.phsPicturePackById(cfg.pack || 'classic') : null;
  /* resolve the picture selection: the NEW two-seed
     selection when a picSeed / artStyle was requested,
     else the caller's legacy per-word selection (books
     saved before the fix keep their exact pictures) */
  var picSel, artStyle = null;
  if (cfg.picSeed != null || cfg.artStyle) {
    artStyle = resolveArtStyle(C, cfg.pack || 'classic', level.id, cfg.artStyle || null);
    picSel = { __picSeed: String(cfg.picSeed != null ? cfg.picSeed : '0'), __style: artStyle };
  } else {
    picSel = cfg.picVariants || {};
    artStyle = picSel.__style || picSel.__src || null;
  }
  /* style coverage is verified, never assumed: any bank
     word the resolved style cannot draw is recorded on
     the book (artFallbacks) instead of silently swapping
     styles mid-book */
  var artFallbacks = [];
  if (artStyle && (artStyle === 'storybook' || artStyle === 'svg')) {
    C.phsCumulative(8).nouns.forEach(function (n) {
      if (!picListForStyle(C, n, artStyle).length) artFallbacks.push(n.w);
    });
  }
  var targetSlots = 0;
  (cfg.activities || []).forEach(function (a) {
    if (a.id === 'circle' || a.id === 'builder') targetSlots += a.count || 0;
  });
  var ctx = {
    pairs: {}, nounUse: {}, picUse: {}, wordPicUse: {}, picOcc: {},
    targetUse: {}, sectionTargets: {}, targetSlots: targetSlots,
    compCount: 0, ledgerLog: [],
    pack: pack ? pack.id : 'classic', requireTarget: false, density: true,
    customPics: customPics, picVariants: picSel, picSel: picSel,
    themeCats: (cfg.themeCats && cfg.themeCats.length) ? cfg.themeCats.slice() : null
  };

  (cfg.activities || []).forEach(function (act) {
    var def = C.phsActivityById(act.id);
    if (!def || !act.count) return;
    ctx.sectionTargets = {}; // within-activity memory resets; the book-wide ledger (targetUse) does NOT
    ctx.requireTarget = (act.id === 'circle' || act.id === 'builder');
    var items = [];
    for (var i = 0; i < act.count; i++) {
      var item = null;
      if (act.id === 'circle') item = makeCircleItem(C, level.id, rng, usedSet, ctx);
      else if (act.id === 'builder') item = makeBuilderItem(C, level.id, rng, usedSet, ctx);
      else if (act.id === 'draw') item = makeTextItem(C, level.id, rng, usedSet, 'draw', ctx);
      else if (act.id === 'trace') item = makeTextItem(C, level.id, rng, usedSet, 'trace', ctx);
      else if (act.id === 'comp') item = makeCompItem(C, level.id, rng, usedSet, ctx);
      else if (act.id === 'seq') item = makeSeqItem(C, level.id, rng, usedSeq);
      if (item) items.push(item);
    }
    if (items.length) sections.push({ activity: def, items: items });
  });
  ctx.requireTarget = false;

  /* page-fill arrangement for Read & Circle sections
     (audit D1 — see arrangeCircleItems) */
  sections.forEach(function (s) {
    if (s.activity.id === 'circle') s.items = arrangeCircleItems(s.items);
  });

  /* sequence step pictures + cover decorations: a picture
     that is one word's unambiguous bank emoji takes that
     word's artwork in the book's one art source (under an
     artwork pack, at the rotated variant) — and the buyer's
     own uploaded picture still wins over the artwork. An
     emoji shared by 2+ bank words (🐶 = dog/pup) resolves
     through the step's own sentence, which names the word
     the step depicts. Glyphs that depict no bank word
     (actions, states, the reader character) stay emoji in
     every pack — they are scene dressing, not word art. */
  var decoMap = {};
  var nounsByEmoji = {};
  var artworkPack = pack && (pack.illustrated || pack.storybook) && C.PHS_PIC_LIB;
  if (artworkPack) {
    var emojiCount = {};
    var allNouns = C.phsCumulative(8).nouns;
    allNouns.forEach(function (n) {
      emojiCount[n.e] = (emojiCount[n.e] || 0) + 1;
      (nounsByEmoji[n.e] = nounsByEmoji[n.e] || []).push(n);
    });
    allNouns.forEach(function (n) {
      if (emojiCount[n.e] !== 1) return;
      var resolved = picFor(C, pack.id, n, null, ctx.picVariants);
      if (resolved && resolved.indexOf('assets/') === 0) decoMap[n.e] = resolved;
    });
  }
  var cdm = customDecoMap(C, customPics);
  Object.keys(cdm).forEach(function (k) { decoMap[k] = cdm[k]; });
  if (Object.keys(decoMap).length || artworkPack) {
    sections.forEach(function (s) {
      s.items.forEach(function (it) {
        if (it.type !== 'seq') return;
        /* Step pictures resolve at STORY level: first the
           established per-step rules, then a second pass
           for the steps those rules leave as flat emoji
           (audit D5). The second pass never gives two
           steps of one story the same artwork — identical
           pictures would make the ordering puzzle
           ambiguous (and the finalize step syncs printed
           steps to the answer order by picture). */
        function basicPic(st) {
          if (decoMap[st.pic]) return decoMap[st.pic];
          var cands = nounsByEmoji[st.pic];
          if (artworkPack && cands && cands.length > 1) {
            var words = sentenceWords(st.s);
            var named = cands.filter(function (n) { return words.indexOf(n.w) > -1; });
            if (named.length === 1) {
              var r = picFor(C, pack.id, named[0], null, ctx.picVariants);
              if (r && r.indexOf('assets/') === 0) return r;
            }
          }
          return st.pic;
        }
        function isArt(p) { return !!p && (p.indexOf('assets/') === 0 || p.indexOf('data:image/') === 0); }
        function secondPic(st, usedPics) {
          if (!artworkPack) return null;
          var clusters = emojiClusters(st.pic);
          if (clusters.length > 1) {
            /* composite glyph run (🐱🎩 "The cat has a
               hat."): candidates are the bank words the
               step's sentence names, in sentence order,
               then any bank word whose emoji is in the
               run. The first candidate whose artwork is
               not already used by another step of this
               story wins — for the cat story that is the
               hat: the cat itself is the previous step's
               picture, the hat is what this step adds. */
            var cand = [];
            sentenceWords(st.s).forEach(function (w) {
              var n = nounByWord(C, 8, w);
              if (n && cand.indexOf(n) === -1) cand.push(n);
            });
            clusters.forEach(function (cl) {
              (nounsByEmoji[cl] || []).forEach(function (n) {
                if (cand.indexOf(n) === -1) cand.push(n);
              });
            });
            for (var i = 0; i < cand.length; i++) {
              var r = picFor(C, pack.id, cand[i], customPics, ctx.picVariants);
              if (isArt(r) && !usedPics[r]) return r;
            }
            return null;
          }
          /* the reader character (👦 "I see Sam."): no
             bank word carries that glyph, but the bank's
             child word carries the book's artwork for a
             child — the same convention the comprehension
             scenes use for their character. */
          if (st.pic === '👦') {
            var kid = nounByWord(C, 8, 'kid');
            if (kid) {
              var kp = picFor(C, pack.id, kid, customPics, ctx.picVariants);
              if (isArt(kp) && !usedPics[kp]) return kp;
            }
          }
          return null;
        }
        var resolved = {};
        var usedPics = {};
        it.correctOrder.forEach(function (st) {
          var p = basicPic(st);
          resolved[st.s] = p;
          if (isArt(p)) usedPics[p] = true;
        });
        it.correctOrder.forEach(function (st) {
          if (resolved[st.s] !== st.pic) return; /* basic pass resolved it */
          var alt = secondPic(st, usedPics);
          if (alt) { resolved[st.s] = alt; usedPics[alt] = true; }
        });
        function applyStep(st) { return { pic: resolved[st.s] || st.pic, s: st.s }; }
        it.printed = it.printed.map(applyStep);
        it.correctOrder = it.correctOrder.map(applyStep);
      });
    });
  }

  /* own sentences */
  if (cfg.customText && String(cfg.customText).trim()) {
    var custom = makeCustomItems(C, parseCustomSentences(C, cfg.customText), rng, customPics, ctx.pack, ctx.picVariants, cfg.level);
    if (custom.length) {
      var circleSection = null;
      sections.forEach(function (s) { if (s.activity.id === 'circle') circleSection = s; });
      var circleItems = custom.filter(function (it) { return it.type === 'circle'; });
      var drawItems = custom.filter(function (it) { return it.type === 'draw'; });
      if (circleSection && circleItems.length) {
        circleSection.items = circleSection.items.concat(circleItems);
        custom = drawItems;
      }
      if (custom.length) {
        sections.push({
          activity: { id: 'custom', name: 'My Own Sentences', answers: true, how: 'Read each sentence and circle the matching picture, or draw it.' },
          items: custom
        });
      }
    }
  }

  /* answer-slot balance for every Read & Circle strip in
     the book (audit D3 — see balanceCircleAnswerSlots);
     runs after the own-sentences merge so strips the
     buyer added are balanced with the rest */
  sections.forEach(function (s) { balanceCircleAnswerSlots(s.items, rng); });

  var answerKeys = deriveAnswerKeys(sections);
  var cum = C.phsCumulative(level.id);
  /* the book code (fix step 4): level, content seed,
     picture seed, art style and content-data version —
     stamped on the back cover and into the PDF metadata
     so any printed book can be traced to the exact build
     that made it */
  var picSeedStr = picSel && picSel.__picSeed != null ? String(picSel.__picSeed) : 'legacy';
  var bookCode = 'PS2-L' + level.id + '-' +
    hashSeedString(contentSeed).toString(36).toUpperCase().slice(0, 6) + '-' +
    hashSeedString(picSeedStr).toString(36).toUpperCase().slice(0, 6) + '-' +
    (artStyle || 'emoji') + '-D' + (C.PHS_DATA_VERSION || 1);
  return {
    id: bookId, level: level.id, levelName: level.name, patterns: level.patterns,
    blurb: C.phsLevelBlurb ? C.phsLevelBlurb(level.id) : null,
    title: cfg.title || 'My Reading Book', childName: cfg.childName || '',
    pack: ctx.pack, themeCats: ctx.themeCats, deco: pack && pack.deco ? pack.deco : null,
    customPics: customPics, customWords: customWords, customDeco: decoMap,
    picVariants: ctx.picVariants, picSel: picSel,
    contentSeed: contentSeed,
    picSeed: picSel && picSel.__picSeed != null ? picSel.__picSeed : null,
    artStyle: artStyle, artFallbacks: artFallbacks,
    ledgerLog: ctx.ledgerLog, bookCode: bookCode,
    focusWords: cum.sight.slice(), sections: sections, answerKeys: answerKeys, seed: seed
  };
}

/*
 * finalizeBookData(C, data) — re-derive everything that
 * depends on the (possibly buyer-edited) items, right before
 * a book is built:
 *   - Read & Circle: if an edit left the correct word OUT of
 *     the printed sentence, and exactly one option word IS in
 *     the sentence, that word becomes the correct one — the
 *     answer key can then never name a word the sentence
 *     does not contain.
 *   - Sentence Builder: the answer must be a word in the
 *     printed sentence (if an edit stranded the old answer,
 *     the first bank noun in the sentence takes its place);
 *     the picture, the blanked sentence and the choices are
 *     rebuilt from the answer.
 *   - Story Sequencing: printed step sentences are synced
 *     from the (possibly edited) correct order.
 *   - Answer keys are re-derived from the finished items.
 * Pure with respect to its inputs' identity: it mutates and
 * returns `data`. Deterministic (seeded from the book id).
 */
function finalizeBookData(C, data) {
  if (!data || !data.sections) return data;
  var CW = contentWithCustomWords(C, data.customWords || []);
  var rng = makeRng(data.id + '|build');
  function findNoun(word) {
    for (var i = 0; i < (data.customWords || []).length; i++) {
      if (data.customWords[i].w === word) {
        return { w: word, e: data.customWords[i].img, c: data.customWords[i].c, custom: true };
      }
    }
    return nounByWord(CW, data.level, word);
  }
  function picOf(noun) {
    return picFor(C, data.pack, noun, data.customPics, data.picVariants);
  }
  data.sections.forEach(function (section) {
    section.items.forEach(function (item) {
      if (item.type === 'circle') {
        var words = {};
        sentenceWords(item.sentence).forEach(function (w) { words[w.toLowerCase()] = true; });
        if (item.correct && !words[String(item.correct.w).toLowerCase()]) {
          var inSent = (item.options || []).filter(function (o) { return words[String(o.w).toLowerCase()]; });
          if (inSent.length === 1) item.correct = { w: inSent[0].w, e: inSent[0].e };
        }
      } else if (item.type === 'builder') {
        var inSentence = new RegExp('\\b' + String(item.answer).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')
          .test(item.sentence || '');
        if (!inSentence) {
          var candidates = nounsInSentence(CW, data.level, item.sentence);
          if (candidates.length) item.answer = candidates[0].w;
        }
        var noun = findNoun(item.answer);
        if (noun && new RegExp('\\b' + item.answer + '\\b', 'i').test(item.sentence || '')) {
          item.pic = { w: noun.w, e: picOf(noun) };
          item.blanked = item.sentence.replace(new RegExp('\\b' + item.answer + '\\b', 'i'), '______');
          var ds = distractorsFor(CW, data.level, item.sentence, noun, rng,
            { pack: data.pack, customPics: data.customPics, picVariants: data.picVariants });
          item.choices = shuffle([noun.w].concat(ds.map(function (x) { return x.w; })), rng);
        }
      } else if (item.type === 'seq') {
        /* match each printed step to a correct-order step
           by picture, consuming each match — two steps of
           one story can share a picture (buyer uploads,
           resolved artwork), and reusing the first match
           for both would print one step's sentence twice
           and lose the other entirely */
        var usedSteps = {};
        item.printed = item.printed.map(function (p) {
          var match = null;
          item.correctOrder.forEach(function (st, si) {
            if (!match && !usedSteps[si] && st.pic === p.pic) { match = st; usedSteps[si] = true; }
          });
          return match ? { pic: p.pic, s: match.s } : p;
        });
      }
    });
  });
  data.answerKeys = deriveAnswerKeys(data.sections);
  return data;
}

/* Answer keys from the printed rows themselves. */
function deriveAnswerKeys(sections) {
  var keys = [];
  sections.forEach(function (s) {
    var entries = [];
    s.items.forEach(function (it) {
      if (it.type === 'circle') entries.push(it.correct.w);
      else if (it.type === 'builder') entries.push(it.answer);
      else if (it.type === 'comp') {
        entries.push(it.questions.map(function (q) { return q.answer; }).join(' · '));
      } else if (it.type === 'seq') {
        entries.push(it.correctOrder.map(function (st) { return st.s; }).join(' → '));
      }
    });
    if (entries.length) keys.push({ activity: s.activity, entries: entries });
  });
  return keys;
}

/* Editor text formats (list-editor pattern): circle items as
   "Sentence | emoji" lines — the inverse pair used by the
   app's Content editor for the strip activities. */
function formatCircleForEditor(items) {
  return (items || []).filter(function (it) { return it.type === 'circle'; })
    .map(function (it) { return it.sentence + ' | ' + it.correct.e; }).join('\n');
}

var PhonicsEngine = {
  hashSeedString: hashSeedString, mulberry32: mulberry32, makeRng: makeRng,
  shuffle: shuffle, pick: pick,
  allowedWordSet: allowedWordSet, sentenceWords: sentenceWords,
  normalizeSentenceKey: normalizeSentenceKey, picFor: picFor, picCandidates: picCandidates,
  resolveArtStyle: resolveArtStyle, picListForStyle: picListForStyle,
  nextPicOcc: nextPicOcc, ledgerAccepts: ledgerAccepts, targetPoolWords: targetPoolWords,
  nextVariantSelection: nextVariantSelection,
  validateSentence: validateSentence,
  nounByWord: nounByWord, nounsInCategory: nounsInCategory, nounsInSentence: nounsInSentence,
  fillTemplate: fillTemplate, generateSentence: generateSentence,
  semanticCheck: semanticCheck, levelWordSet: levelWordSet, sentenceHasLevelWord: sentenceHasLevelWord,
  nounClassOf: nounClassOf,
  distractorsFor: distractorsFor, exactlyOneMatch: exactlyOneMatch,
  targetPoolExhausted: targetPoolExhausted,
  makeCircleItem: makeCircleItem, makeBuilderItem: makeBuilderItem,
  makeTextItem: makeTextItem, makeCompItem: makeCompItem, makeSeqItem: makeSeqItem,
  graphemeInventory: graphemeInventory, segmentWord: segmentWord,
  validateCustomWord: validateCustomWord,
  contentWithCustomWords: contentWithCustomWords, customDecoMap: customDecoMap,
  parseCustomSentences: parseCustomSentences, makeCustomItems: makeCustomItems, sentenceLevelCheck: sentenceLevelCheck,
  buildBookData: buildBookData, finalizeBookData: finalizeBookData, deriveAnswerKeys: deriveAnswerKeys,
  emojiClusters: emojiClusters, arrangeCircleItems: arrangeCircleItems,
  balanceCircleAnswerSlots: balanceCircleAnswerSlots,
  formatCircleForEditor: formatCircleForEditor
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PhonicsEngine;
}
