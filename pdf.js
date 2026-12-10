/*
 * ============================================================
 *  Direct PDF download — one click, no print dialog.
 *
 *  Renders each .bk-page of the built book / interior / series
 *  onto a full trim-size sheet (the same @page size and
 *  margins the print flow uses, with the gutter alternating
 *  left/right) using html2canvas, assembles a real PDF file
 *  with jsPDF, verifies it, and downloads it. The Print
 *  buttons are untouched and remain as the alternative.
 *
 *  app.js exposes the built documents read-only through
 *  window.PHS_PDF_EXPORT; this file only reads them.
 * ============================================================
 */
(function () {
  'use strict';

  var busy = false;

  function $(id) { return document.getElementById(id); }
  function hook() { return window.PHS_PDF_EXPORT || null; }
  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
  function setStatus(id, text) {
    var el = $(id);
    if (el) el.textContent = text;
  }

  /* ---------- trim size + margins from the book's own CSS ---------- */
  function toMm(value, unit) {
    var n = parseFloat(value);
    if (!isFinite(n)) return null;
    if (unit === 'in') return n * 25.4;
    if (unit === 'cm') return n * 10;
    if (unit === 'pt') return n * 25.4 / 72;
    return n; /* mm */
  }

  function parseLengthList(text) {
    var out = [];
    var re = /([0-9]*\.?[0-9]+)\s*(mm|cm|in|pt)/g;
    var m;
    while ((m = re.exec(text)) !== null) out.push(toMm(m[1], m[2]));
    return out;
  }

  /* The @page rule in the book CSS is the single source of truth
   * for the trim size and margins — the same values the print
   * flow hands to the browser — so the downloaded PDF matches
   * the printed book exactly. */
  function pageGeometry(css) {
    var geo = {
      widthMm: 215.9, heightMm: 279.4, /* US Letter fallback */
      topMm: 12.7, bottomMm: 12.7,
      gutterMm: 15.2, outsideMm: 11.4
    };
    var rule = String(css || '').match(/@page\s*\{([^}]*)\}/);
    if (!rule) return geo;
    var size = rule[1].match(/size\s*:\s*([^;]+);/);
    if (size) {
      var dims = parseLengthList(size[1]);
      if (dims.length >= 2 && dims[0] > 0 && dims[1] > 0) {
        geo.widthMm = dims[0];
        geo.heightMm = dims[1];
      }
    }
    var margin = rule[1].match(/margin\s*:\s*([^;]+);/);
    if (margin) {
      var v = parseLengthList(margin[1]);
      if (v.length === 4) {
        /* @page margin order: top right bottom left.
         * On a right-hand page right = outside, left = gutter. */
        geo.topMm = v[0];
        geo.outsideMm = v[1];
        geo.bottomMm = v[2];
        geo.gutterMm = v[3];
      } else if (v.length === 1) {
        geo.topMm = geo.bottomMm = geo.gutterMm = geo.outsideMm = v[0];
      }
    }
    return geo;
  }

  function pdfFileName(doc, fallback, kind) {
    var name = (doc && (doc.docTitle || doc.title)) || fallback || 'phonics-book';
    name = String(name).replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
    if (!name) name = fallback || 'phonics-book';
    if (kind === 'interior' && !/interior/i.test(name)) name += ' — interior';
    return name.slice(0, 120) + '.pdf';
  }

  function waitForImages(root, timeoutMs) {
    var pending = Array.prototype.slice.call(root.querySelectorAll('img'))
      .filter(function (img) { return !img.complete; });
    if (!pending.length) return Promise.resolve();
    return Promise.race([
      Promise.all(pending.map(function (img) {
        return new Promise(function (resolve) {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        });
      })),
      wait(timeoutMs)
    ]);
  }

  /* Build one full trim-size sheet per .bk-page, off-screen.
   * Each page keeps its ancestor wrappers (the series builder
   * scopes each book's CSS under a wrapper class) and sits at
   * the print margins: top margin down, gutter side in —
   * alternating, exactly like @page / @page :left. */
  function buildStage(doc, geo) {
    var stage = document.createElement('div');
    stage.id = 'phs-pdf-stage';
    stage.setAttribute('aria-hidden', 'true');
    stage.style.cssText =
      'position:fixed;left:-10000px;top:0;margin:0;padding:0;' +
      'background:#ffffff;z-index:-1;pointer-events:none;';

    var style = document.createElement('style');
    /* The book stylesheet minus its @page rules: jsPDF sets the
     * page size itself and the sheets carry the margins. */
    style.textContent = String(doc.css || '').replace(/@page[^{]*\{[^}]*\}/g, '');
    stage.appendChild(style);

    var source = document.createElement('div');
    source.innerHTML = doc.html || '';
    var pages = Array.prototype.slice.call(source.querySelectorAll('.bk-page'));

    var sheets = pages.map(function (page, index) {
      var sheet = document.createElement('div');
      sheet.className = 'phs-pdf-sheet';
      sheet.style.cssText =
        'position:relative;overflow:hidden;background:#ffffff;' +
        'width:' + geo.widthMm + 'mm;height:' + geo.heightMm + 'mm;';

      var holder = sheet;
      var chain = [];
      var node = page.parentNode;
      while (node && node !== source) {
        chain.unshift(node);
        node = node.parentNode;
      }
      chain.forEach(function (ancestor) {
        var wrap = ancestor.cloneNode(false);
        wrap.removeAttribute('id');
        holder.appendChild(wrap);
        holder = wrap;
      });

      var clone = page.cloneNode(true);
      clone.classList.remove('pv-on');
      var leftMm = index % 2 === 0 ? geo.gutterMm : geo.outsideMm;
      clone.style.position = 'absolute';
      clone.style.left = leftMm + 'mm';
      clone.style.top = geo.topMm + 'mm';
      clone.style.margin = '0';
      clone.style.boxShadow = 'none';
      holder.appendChild(clone);
      stage.appendChild(sheet);
      return sheet;
    });

    document.body.appendChild(stage);
    return { stage: stage, sheets: sheets };
  }

  async function exportPdf(kind) {
    if (busy) return;
    var h = hook();
    var doc = !h ? null :
      kind === 'interior' ? h.interior() :
      kind === 'series' ? h.series() : h.whole();
    var statusId = kind === 'series' ? 'series-status' : 'build-status';
    var label = kind === 'interior' ? 'Interior PDF' :
      kind === 'series' ? 'Series PDF' : 'Book PDF';
    if (!doc || !doc.html) {
      setStatus(statusId,
        'Generate the book first — then the PDF download will be ready.');
      return;
    }
    if (typeof window.html2canvas !== 'function' ||
        !window.jspdf || typeof window.jspdf.jsPDF !== 'function') {
      setStatus(statusId,
        'The PDF tools could not load (check your internet connection), ' +
        'so no file was made. The Print / Save PDF button still works.');
      return;
    }

    busy = true;
    syncButtons();
    var geo = pageGeometry(doc.css);
    var built = null;
    try {
      if (h.pmShow) h.pmShow('Making your PDF…', 'Preparing pages…', 2, true);
      built = buildStage(doc, geo);
      if (!built.sheets.length) {
        throw new Error('No book pages were found to export.');
      }
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, wait(3000)]);
      }
      await waitForImages(built.stage, 8000);
      await wait(30);

      var orientation = geo.widthMm > geo.heightMm ? 'landscape' : 'portrait';
      var pdf = new window.jspdf.jsPDF({
        unit: 'mm',
        format: [geo.widthMm, geo.heightMm],
        orientation: orientation,
        compress: true
      });
      if (pdf.setProperties) {
        pdf.setProperties({ title: String(doc.docTitle || doc.title || label) });
      }

      for (var i = 0; i < built.sheets.length; i++) {
        if (h.cancelled && h.cancelled()) {
          setStatus(statusId, label + ' download cancelled — no file was made.');
          return;
        }
        if (h.pmStep) {
          h.pmStep(
            'Rendering page ' + (i + 1) + ' of ' + built.sheets.length + '…',
            Math.max(2, Math.round((i / built.sheets.length) * 96)));
        }
        await wait(10);
        var sheet = built.sheets[i];
        var canvas = await window.html2canvas(sheet, {
          backgroundColor: '#ffffff',
          scale: 2,
          useCORS: true,
          logging: false,
          width: sheet.offsetWidth,
          height: sheet.offsetHeight,
          windowWidth: Math.max(sheet.offsetWidth, 1024),
          windowHeight: Math.max(sheet.offsetHeight, 1024)
        });
        if (i > 0) pdf.addPage([geo.widthMm, geo.heightMm], orientation);
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG',
          0, 0, geo.widthMm, geo.heightMm, undefined, 'FAST');
        canvas.width = 0;
        canvas.height = 0;
      }

      if (h.pmStep) h.pmStep('Saving your PDF file…', 98);
      await wait(10);

      /* Verify the file before it downloads: a real PDF header
       * and exactly one PDF page per book page. */
      var buffer = pdf.output('arraybuffer');
      var bytes = new Uint8Array(buffer);
      var header = String.fromCharCode(
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
      var pageCount = typeof pdf.getNumberOfPages === 'function'
        ? pdf.getNumberOfPages() : built.sheets.length;
      if (header !== '%PDF-' || pageCount !== built.sheets.length) {
        throw new Error('The generated file did not pass its PDF check.');
      }

      var fileName = pdfFileName(doc, label.toLowerCase().replace(/\s+/g, '-'), kind);
      var blob = new Blob([buffer], { type: 'application/pdf' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.parentNode.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);

      window.PHS_LAST_PDF = {
        fileName: fileName,
        pages: pageCount,
        bytes: bytes.length,
        header: header,
        widthMm: geo.widthMm,
        heightMm: geo.heightMm
      };
      setStatus(statusId,
        '✅ ' + label + ' downloaded: "' + fileName + '" — ' + pageCount +
        ' pages · ' + (bytes.length / 1048576).toFixed(1) + ' MB · page size ' +
        geo.widthMm.toFixed(1) + ' × ' + geo.heightMm.toFixed(1) +
        ' mm. No print window was needed.');
    } catch (err) {
      setStatus(statusId,
        'Sorry — the ' + label + ' could not be made (' +
        (err && err.message ? err.message : 'unknown error') +
        '). No file was downloaded; the Print / Save PDF button still works.');
    } finally {
      if (built && built.stage && built.stage.parentNode) {
        built.stage.parentNode.removeChild(built.stage);
      }
      if (h && h.pmHide) h.pmHide();
      busy = false;
      syncButtons();
    }
  }

  /* Each download button mirrors its print counterpart: it is
   * only live when that document has actually been built. */
  var PAIRS = [
    ['pdf-btn', 'print-btn', 'whole'],
    ['pdf-interior-btn', 'print-interior-btn', 'interior'],
    ['m-pdf-btn', 'm-print-btn', 'whole'],
    ['series-pdf-btn', 'series-print-btn', 'series']
  ];

  function syncButtons() {
    var h = hook();
    var printBtn = $('print-btn');
    PAIRS.forEach(function (pair) {
      var btn = $(pair[0]);
      if (!btn) return;
      var mirror = $(pair[1]);
      var doc = !h ? null :
        pair[2] === 'interior' ? h.interior() :
        pair[2] === 'series' ? h.series() : h.whole();
      btn.disabled = busy || !doc || !doc.html ||
        (mirror ? mirror.disabled : false) ||
        (pair[2] !== 'series' && printBtn ? printBtn.disabled : false);
    });
  }

  function init() {
    PAIRS.forEach(function (pair) {
      var btn = $(pair[0]);
      if (btn) {
        btn.addEventListener('click', function () { exportPdf(pair[2]); });
      }
    });
    syncButtons();
    setInterval(syncButtons, 500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
