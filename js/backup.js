// Backup (JSON export / import) and Excel export of everything on this device.

import * as S from './store.js';
import { buildXlsx } from './xlsx.js';
import { deliverFile, dateStamp } from './files.js';

const FORMAT = 'site-ledger-backup';
const VERSION = 1;
const TABLES = ['units', 'categories', 'subcategories', 'workers', 'expenses'];

/* ------------------------------- JSON ------------------------------- */

export function exportJson() {
  const payload = { format: FORMAT, version: VERSION, exportedAt: new Date().toISOString() };
  for (const k of TABLES) payload[k] = S.S[k];
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  return deliverFile(blob, `SiteLedger-backup-${dateStamp()}.json`);
}

/**
 * Parse and validate a backup file. Returns clean data ready for
 * S.installSeed(), or throws if the file is not a Site Ledger backup.
 */
export async function readBackup(file) {
  let raw;
  try { raw = JSON.parse(await file.text()); }
  catch { throw new Error('not-json'); }
  if (!raw || raw.format !== FORMAT || !TABLES.every((k) => Array.isArray(raw[k]))) {
    throw new Error('not-backup');
  }
  if (raw.version > VERSION) throw new Error('too-new');

  const withId = (list) => list.filter((r) => r && typeof r.id === 'string');
  const units = withId(raw.units);
  const unitIds = new Set(units.map((u) => u.id));
  const categories = withId(raw.categories).filter((c) => unitIds.has(c.unitId));
  const catIds = new Set(categories.map((c) => c.id));
  const subcategories = withId(raw.subcategories).filter((s) => catIds.has(s.categoryId));
  const subIds = new Set(subcategories.map((s) => s.id));
  const workers = withId(raw.workers);
  const workerIds = new Set(workers.map((w) => w.id));

  // Drop payments for missing units; clear dangling references; keep money integer.
  const expenses = withId(raw.expenses)
    .filter((e) => unitIds.has(e.unitId))
    .map((e) => ({
      ...e,
      amount: Math.round(Number(e.amount) || 0),
      categoryId: catIds.has(e.categoryId) ? e.categoryId : null,
      subcategoryId: subIds.has(e.subcategoryId) ? e.subcategoryId : null,
      workerId: workerIds.has(e.workerId) ? e.workerId : null,
    }));

  return { units, categories, subcategories, workers, expenses };
}

/** Replace everything on this device with a validated backup. */
export async function restoreBackup(data) {
  await S.resetAll();
  await S.installSeed(data);
}

/* ------------------------------- Excel ------------------------------- */

export function exportXlsx({ t, lang }) {
  const units = S.unitsSorted();
  const methodLabel = (m) => (m === 'transfer' ? t('transfer') : t('cash'));
  const tradeLabel = (w) => (!w.trade ? '' : w.trade === 'other' ? (w.tradeOther || t('other')) : t(w.trade));

  const payments = [...S.S.expenses]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .map((e) => {
      const unit = S.unitById(e.unitId);
      const cat = e.categoryId ? S.categoryById(e.categoryId) : null;
      const sub = e.subcategoryId ? S.subcategoryById(e.subcategoryId) : null;
      const worker = e.workerId ? S.workerById(e.workerId) : null;
      return [
        new Date(e.date), unit ? unit.name : '', unit ? unit.clientName : '',
        cat ? cat.name : t('uncategorized'), sub ? sub.name : '',
        worker ? worker.name : '', methodLabel(e.method), e.note || '', e.amount,
      ];
    });

  const unitRows = units.map((u) => {
    const spent = S.unitTotal(u.id);
    return [
      u.name, u.clientName || '', u.status === 'done' ? t('statusDone') : t('statusActive'),
      u.budget || '', spent, u.budget ? u.budget - spent : '',
      S.S.expenses.filter((e) => e.unitId === u.id).length,
    ];
  });

  const catRows = [];
  for (const u of units) {
    const groups = new Map();
    for (const e of S.expensesOf(u.id)) {
      const key = `${e.categoryId || ''}|${e.subcategoryId || ''}`;
      if (!groups.has(key)) {
        const cat = e.categoryId ? S.categoryById(e.categoryId) : null;
        const sub = e.subcategoryId ? S.subcategoryById(e.subcategoryId) : null;
        groups.set(key, [u.name, cat ? cat.name : t('uncategorized'), sub ? sub.name : '', 0, 0]);
      }
      const g = groups.get(key);
      g[3] += 1;
      g[4] += e.amount;
    }
    catRows.push(...[...groups.values()].sort((a, b) => b[4] - a[4]));
  }

  const workerRows = S.workersRanked().map(({ worker, total, count }) => [
    worker.name, tradeLabel(worker), count,
    new Set(S.expensesOfWorker(worker.id).map((e) => e.unitId)).size, total,
  ]);

  const col = (header, width) => ({ header, width });
  const blob = buildXlsx([
    { name: t('payments'), rows: payments, cols: [
      col(t('colDate'), 12), col(t('colUnit'), 24), col(t('clientName'), 20), col(t('colCategory'), 18),
      col(t('colSub'), 18), col(t('colWorker'), 20), col(t('colMethod'), 11), col(t('colNote'), 32), col(t('colAmount'), 13)] },
    { name: t('units'), rows: unitRows, cols: [
      col(t('colUnit'), 26), col(t('clientName'), 22), col(t('colStatus'), 11), col(t('colBudget'), 14),
      col(t('colSpent'), 14), col(t('colRemaining'), 14), col(t('payments'), 11)] },
    { name: t('byCategory'), rows: catRows, cols: [
      col(t('colUnit'), 26), col(t('colCategory'), 20), col(t('colSub'), 20), col(t('payments'), 11), col(t('colAmount'), 14)] },
    { name: t('workers'), rows: workerRows, cols: [
      col(t('colWorker'), 24), col(t('colTrade'), 16), col(t('payments'), 11), col(t('units'), 9), col(t('paidToDate'), 14)] },
  ], { rtl: lang === 'ar' });

  return deliverFile(blob, `SiteLedger-${dateStamp()}.xlsx`);
}
