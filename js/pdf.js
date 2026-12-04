// Real client-side PDF generation — no libraries, works offline.
//
// window.print() is unreliable in an installed PWA (iOS standalone often does
// nothing), so instead we draw the statement onto a canvas, slice it into A4
// pages and assemble a genuine PDF file byte-by-byte. Drawing through Canvas2D
// means the browser does the text shaping, so Arabic renders correctly too.

import * as S from './store.js';
import { grouped, dateLabel, longDate, pct } from './format.js';
import { statementPayments } from './views/statement.js';

/* ------------------------------ palette ------------------------------ */

const INK = '#1F2937';
const TEAL = '#0F766E';
const MUTED = '#9CA3AF';
const WARM_LBL = '#9C8A6A';
const BODY = '#6B7280';
const HAIR = '#ECEBE8';

const W = 900;          // design width in CSS px
const PAD = 44;
const SCALE = 2;        // device pixel ratio for crisp output

/* ------------------------------ helpers ------------------------------ */

const sans = (size, weight = 400) => `${weight} ${size}px Outfit, system-ui, -apple-system, sans-serif`;
const serif = (size) => `400 ${size}px "DM Serif Display", Georgia, serif`;

function setTracking(ctx, px) {
  try { ctx.letterSpacing = `${px}px`; } catch { /* older browsers */ }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
}

/** Truncate to fit a max width, adding an ellipsis. */
function fit(ctx, str, max) {
  let s = String(str == null ? '' : str);
  if (ctx.measureText(s).width <= max) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}

/* --------------------------- statement layout --------------------------- */

/**
 * Lays the statement out. Called twice: once with draw=false purely to measure
 * the required height, then again to actually paint it.
 */
function layout(ctx, data, draw) {
  const { t, lang, unit, payments, total, cats, rangeLabel } = data;
  const breaks = [];   // y positions where a page may safely break (row edges)
  let y = 0;

  // ---- Header (cream band) ----
  const HEADER_H = 200;
  if (draw) {
    const g = ctx.createLinearGradient(0, 0, W, HEADER_H);
    g.addColorStop(0, '#FFFAF5');
    g.addColorStop(1, '#FAF1DE');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, HEADER_H);

    // Logo tile
    ctx.fillStyle = TEAL;
    roundRect(ctx, PAD, 40, 44, 44, 13);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = serif(26);
    ctx.textAlign = 'center';
    ctx.fillText('S', PAD + 22, 73);
    ctx.textAlign = 'left';

    // Wordmark
    ctx.font = sans(16, 700);
    setTracking(ctx, 2);
    ctx.fillStyle = TEAL;
    ctx.fillText('SITE LEDGER', PAD + 58, 69);
    setTracking(ctx, 0);

    // Kind, right aligned
    ctx.font = sans(14, 600);
    setTracking(ctx, 1.2);
    ctx.fillStyle = WARM_LBL;
    ctx.textAlign = 'right';
    ctx.fillText(String(t('paymentStatement')).toUpperCase(), W - PAD, 69);
    ctx.textAlign = 'left';
    setTracking(ctx, 0);

    // Unit name + meta
    ctx.font = serif(46);
    ctx.fillStyle = INK;
    ctx.fillText(fit(ctx, unit.name, W - PAD * 2), PAD, 140);

    const meta = (unit.clientName || '—') + (unit.address ? ' · ' + unit.address : '');
    ctx.font = sans(19, 400);
    ctx.fillStyle = '#7A6E58';
    ctx.fillText(fit(ctx, meta, W - PAD * 2), PAD, 172);
  }
  y = HEADER_H + 40;

  // ---- Total ----
  if (draw) {
    ctx.font = sans(14, 600);
    setTracking(ctx, 1.6);
    ctx.fillStyle = MUTED;
    ctx.fillText(String(rangeLabel).toUpperCase(), PAD, y);
    setTracking(ctx, 0);
  }
  y += 50;

  if (draw) {
    ctx.font = serif(56);
    ctx.fillStyle = TEAL;
    const amount = grouped(total, lang);
    ctx.fillText(amount, PAD, y);
    const wAmt = ctx.measureText(amount).width;
    ctx.font = sans(22, 600);
    ctx.globalAlpha = 0.6;
    ctx.fillText('EGP', PAD + wAmt + 10, y);
    ctx.globalAlpha = 1;
  }
  y += 18;

  if (unit.budget) {
    if (draw) {
      ctx.font = sans(17, 500);
      ctx.fillStyle = BODY;
      const spent = S.unitTotal(unit.id);
      ctx.fillText(
        `${grouped(spent, lang)} / ${grouped(unit.budget, lang)} EGP · ${pct(spent, unit.budget)}% ${t('ofBudget')}`,
        PAD, y + 22
      );
    }
    y += 30;
  }
  y += 24;

  // ---- Summary by category (table) ----
  y += 16;
  y = sectionTitle(ctx, t('byCategory'), y, draw);
  y = drawTable(ctx, y, draw, breaks, {
    cols: [
      { label: t('colCategory'), w: CONTENT - 420 },
      { label: t('payments'), w: 130, align: 'right' },
      { label: t('colAmount'), w: 180, align: 'right' },
      { label: '%', w: 110, align: 'right' },
    ],
    rows: cats.map((c) => ({
      dot: c.color,
      cells: [c.name, String(c.count), grouped(c.amount, lang), `${pct(c.amount, total)}%`],
    })),
    footer: [t('total'), String(payments.length), `${grouped(total, lang)} EGP`, '100%'],
  });
  y += 34;

  // ---- Payments (table) ----
  y = sectionTitle(ctx, t('payments'), y, draw);
  y = drawTable(ctx, y, draw, breaks, {
    cols: [
      { label: t('colDate'), w: 108 },
      { label: t('colCategory'), w: 138 },
      { label: t('colSub'), w: 128 },
      { label: t('colWorker'), w: 128 },
      { label: t('colNote'), w: CONTENT - 108 - 138 - 128 - 128 - 92 - 96 },
      { label: t('colMethod'), w: 92 },
      { label: t('colAmount'), w: 96, align: 'right' },
    ],
    rows: payments.map((e) => {
      const cat = e.categoryId ? S.categoryById(e.categoryId) : null;
      const sub = e.subcategoryId ? S.subcategoryById(e.subcategoryId) : null;
      const worker = e.workerId ? S.workerById(e.workerId) : null;
      return {
        dot: cat ? cat.colorHex : MUTED,
        dotCol: 1,
        cells: [
          tableDate(e.date, lang),
          cat ? cat.name : t('uncategorized'),
          sub ? sub.name : '—',
          worker ? worker.name : '—',
          e.note || '—',
          e.method === 'transfer' ? t('transfer') : t('cash'),
          grouped(e.amount, lang),
        ],
      };
    }),
    footer: [t('total'), '', '', '', '', '', grouped(total, lang)],
  });

  // ---- Footer ----
  y += 10;
  if (draw) {
    hairline(ctx, y);
    ctx.font = sans(15, 400);
    ctx.fillStyle = MUTED;
    const stamp = longDate(Date.now(), lang);
    ctx.fillText(
      lang === 'ar' ? `أُنشئ في ${stamp} · Site Ledger` : `Generated ${stamp} · Site Ledger`,
      PAD, y + 28
    );
  }
  y += 56;

  return { height: Math.ceil(y), breaks };
}

const CONTENT = W - PAD * 2;
const ROW_H = 32;

function tableDate(iso, lang) {
  return new Date(iso).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB',
    { day: 'numeric', month: 'short', year: 'numeric' });
}

function sectionTitle(ctx, label, y, draw) {
  if (draw) {
    ctx.font = serif(22);
    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.fillText(label, PAD, y);
  }
  return y + 16;
}

/** Draws a bordered table: header row, zebra-striped rows, bold totals row. */
function drawTable(ctx, y, draw, breaks, { cols, rows, footer }) {
  const top = y;
  const cellText = (str, col, x, baseline) => {
    const right = col.align === 'right';
    ctx.textAlign = right ? 'right' : 'left';
    ctx.fillText(fit(ctx, str, col.w - 20), right ? x + col.w - 10 : x + 10, baseline);
  };

  // Header
  if (draw) {
    ctx.fillStyle = '#F1F0ED';
    ctx.fillRect(PAD, y, CONTENT, ROW_H);
    ctx.font = sans(12, 700);
    ctx.fillStyle = BODY;
    setTracking(ctx, 0.8);
    let x = PAD;
    for (const col of cols) { cellText(String(col.label).toUpperCase(), col, x, y + 21); x += col.w; }
    setTracking(ctx, 0);
  }
  y += ROW_H;
  breaks.push(y);

  // Rows
  rows.forEach((row, i) => {
    if (draw) {
      if (i % 2 === 1) { ctx.fillStyle = '#FAFAF8'; ctx.fillRect(PAD, y, CONTENT, ROW_H); }
      ctx.fillStyle = HAIR;
      ctx.fillRect(PAD, y + ROW_H - 1, CONTENT, 1);
      let x = PAD;
      cols.forEach((col, ci) => {
        const isLast = ci === cols.length - 1;
        let cx = x;
        let col2 = col;
        if (row.dot && ci === (row.dotCol || 0)) {
          ctx.fillStyle = row.dot;
          ctx.beginPath();
          ctx.arc(x + 15, y + ROW_H / 2, 5, 0, Math.PI * 2);
          ctx.fill();
          cx = x + 14;
          col2 = { ...col, w: col.w - 14 };
        }
        ctx.font = sans(14.5, isLast || ci === (row.dotCol || 0) ? 600 : 400);
        ctx.fillStyle = INK;
        cellText(row.cells[ci], col2, cx, y + 21);
        x += col.w;
      });
    }
    y += ROW_H;
    breaks.push(y);
  });

  // Totals row
  if (footer) {
    if (draw) {
      ctx.fillStyle = '#EAF6F4';
      ctx.fillRect(PAD, y, CONTENT, ROW_H + 2);
      let x = PAD;
      cols.forEach((col, ci) => {
        ctx.font = sans(14.5, 700);
        ctx.fillStyle = ci === 0 ? INK : TEAL;
        if (footer[ci]) cellText(footer[ci], col, x, y + 22);
        x += col.w;
      });
    }
    y += ROW_H + 2;
    breaks.push(y);
  }

  // Outer border + column rules
  if (draw) {
    ctx.strokeStyle = '#DEDCD7';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD + 0.5, top + 0.5, CONTENT - 1, y - top - 1);
    ctx.textAlign = 'left';
  }
  return y;
}

function hairline(ctx, y) {
  ctx.fillStyle = HAIR;
  ctx.fillRect(PAD, y, W - PAD * 2, 1);
}

/* --------------------------- canvas rendering --------------------------- */

async function ensureFonts() {
  if (!document.fonts) return;
  try {
    await Promise.all([
      document.fonts.load('400 46px "DM Serif Display"'),
      document.fonts.load('400 20px Outfit'),
      document.fonts.load('700 20px Outfit'),
    ]);
    await document.fonts.ready;
  } catch { /* fall back to whatever is available */ }
}

export async function renderStatementCanvas(appCtx, unitId, range) {
  const { t, lang } = appCtx;
  const unit = S.unitById(unitId);
  if (!unit) return null;

  const payments = statementPayments(unitId, range);
  const total = S.sum(payments);

  const buckets = new Map();
  for (const e of payments) {
    const cat = e.categoryId ? S.categoryById(e.categoryId) : null;
    const key = e.categoryId || '_';
    if (!buckets.has(key)) {
      buckets.set(key, {
        name: cat ? cat.name : t('uncategorized'),
        color: cat ? cat.colorHex : MUTED,
        amount: 0,
        count: 0,
      });
    }
    buckets.get(key).amount += e.amount;
    buckets.get(key).count += 1;
  }
  const cats = [...buckets.values()].sort((a, b) => b.amount - a.amount);

  const data = {
    t, lang, unit, payments, total, cats,
    rangeLabel: range === 'month' ? t('monthOnly') : t('totalSpent'),
  };

  await ensureFonts();

  // Pass 1: measure on a throwaway context.
  const probe = document.createElement('canvas').getContext('2d');
  const { height, breaks } = layout(probe, data, false);

  // Pass 2: paint.
  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = height * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, height);
  layout(ctx, data, true);

  canvas.pageBreaks = breaks.map((b) => Math.round(b * SCALE));
  return canvas;
}

/* ------------------------------ PDF writer ------------------------------ */

const A4 = { w: 595.28, h: 841.89 };
const MARGIN = 28;

function latin1(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function jpegBytes(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => blob.arrayBuffer().then((ab) => resolve(new Uint8Array(ab))),
      'image/jpeg',
      0.92
    );
  });
}

/** Slice a tall canvas into A4-sized page images. */
async function sliceToPages(canvas) {
  const contentW = A4.w - MARGIN * 2;
  const contentH = A4.h - MARGIN * 2;
  const cssW = canvas.width / SCALE;
  const ptPerPx = contentW / cssW;
  const sliceDeviceH = Math.max(1, Math.floor((contentH / ptPerPx) * SCALE));

  // Break pages on table-row edges so no row is cut in half.
  const breaks = canvas.pageBreaks || [];
  const pages = [];
  let y = 0;
  while (y < canvas.height) {
    let end = y + sliceDeviceH;
    if (end >= canvas.height) end = canvas.height;
    else {
      const safe = breaks.filter((b) => b > y && b <= end);
      if (safe.length) end = safe[safe.length - 1];
    }
    const h = end - y;
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = h;
    const sctx = slice.getContext('2d');
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, 0, slice.width, slice.height);
    sctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);

    const drawH = (h / SCALE) * ptPerPx;
    pages.push({
      bytes: await jpegBytes(slice),
      pxW: slice.width,
      pxH: slice.height,
      drawW: contentW,
      drawH,
      drawX: MARGIN,
      drawY: A4.h - MARGIN - drawH,
    });
    y = end;
  }
  return pages;
}

/** Assemble pages into a PDF 1.4 file. */
export function buildPdf(pages) {
  const chunks = [];
  const offsets = [];
  let length = 0;

  const push = (bytes) => { chunks.push(bytes); length += bytes.length; };
  const pushStr = (s) => push(latin1(s));
  const obj = (id, body) => {
    offsets[id] = length;
    pushStr(`${id} 0 obj\n${body}\nendobj\n`);
  };

  pushStr('%PDF-1.4\n');

  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);

  pages.forEach((p, i) => {
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const contentId = pageId + 2;

    obj(pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w.toFixed(2)} ${A4.h.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`);

    // Image XObject — raw JPEG passed through with DCTDecode.
    offsets[imgId] = length;
    pushStr(`${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.pxW} /Height ${p.pxH} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`);
    push(p.bytes);
    pushStr('\nendstream\nendobj\n');

    const content =
      `q\n${p.drawW.toFixed(2)} 0 0 ${p.drawH.toFixed(2)} ${p.drawX.toFixed(2)} ${p.drawY.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    obj(contentId, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
  });

  const maxId = 2 + pages.length * 3;
  const xrefAt = length;
  pushStr(`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= maxId; id++) {
    pushStr(`${String(offsets[id] || 0).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new Blob(chunks, { type: 'application/pdf' });
}

/* ------------------------------ public API ------------------------------ */

function fileName(unit) {
  const safe = String(unit && unit.name ? unit.name : 'unit').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `Statement-${safe || 'unit'}.pdf`;
}

/** Share the PDF (iOS → "Save to Files") or fall back to a download. */
async function deliver(blob, name) {
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // Otherwise fall through to download.
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}

/** Build the statement PDF and hand it to the user. */
export async function saveStatementPdf(appCtx, unitId, range) {
  const canvas = await renderStatementCanvas(appCtx, unitId, range);
  if (!canvas) return 'failed';
  const pages = await sliceToPages(canvas);
  if (!pages.length) return 'failed';
  const blob = buildPdf(pages);
  return deliver(blob, fileName(S.unitById(unitId)));
}
