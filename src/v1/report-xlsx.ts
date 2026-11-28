import ExcelJS from 'exceljs';

/** One number row for the partner report (from NumbersService.exportRows). */
export interface PartnerReportRow {
  number: string;
  status: string;
  network: string | null;
  report_count: number;
  distinct_reporters: number;
  max_score: number | null;
  first_reported_at: Date | null;
  last_reported_at: Date | null;
  top_reason: string | null;
  top_pattern: string;
}

const BRAND = 'FF1D4ED8';
const BRAND_DARK = 'FF1E3A8A';
const INK = 'FF101828';
const MUTED = 'FF475467';
const LINE = 'FFE4E7EC';
const ZEBRA = 'FFF8FAFC';

const STATUS_STYLE: Record<string, { fill: string; font: string; label: string }> = {
  CONFIRMED: { fill: 'FFFDECEA', font: 'FFB42318', label: 'Confirmed' },
  REPORTED: { fill: 'FFFFF4DB', font: 'FFB45309', label: 'Reported' },
  UNDER_REVIEW: { fill: 'FFE0EAFF', font: 'FF1D4ED8', label: 'Under review' },
  CLEARED: { fill: 'FFE7F6EC', font: 'FF15803D', label: 'Cleared' },
};
const NETWORK_STYLE: Record<string, { fill: string; font: string; label: string }> = {
  MTN: { fill: 'FFFFCB05', font: 'FF101828', label: 'MTN' },
  TELECEL: { fill: 'FFE60000', font: 'FFFFFFFF', label: 'Telecel' },
  AIRTELTIGO: { fill: 'FF0B4EA2', font: 'FFFFFFFF', label: 'AT' },
};
const REASON_WORDS: Record<string, string> = {
  AUTO_DETECTED: 'Detected by Nomo, confirmed by user',
  FAKE_ALERT: 'Fake credit alert SMS',
  ASKED_CODE_OR_PIN: 'Asked for PIN or code',
  FAKE_PRIZE_OR_LOAN: 'Fake prize, promo or loan',
  POSED_AS_PROVIDER: 'Pretended to be MoMo staff',
  OTHER: 'Other',
};

const thin = { style: 'thin' as const, color: { argb: LINE } };
const box = { top: thin, left: thin, bottom: thin, right: thin };

function fill(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function titleBlock(ws: ExcelJS.Worksheet, title: string, subtitle: string, width: number) {
  ws.mergeCells(1, 1, 1, width);
  ws.mergeCells(2, 1, 2, width);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.font = { name: 'Calibri', size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
  t.fill = fill(BRAND);
  t.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(1).height = 34;
  const s = ws.getCell(2, 1);
  s.value = subtitle;
  s.font = { name: 'Calibri', size: 10, color: { argb: 'FFDBE6FF' } };
  s.fill = fill(BRAND_DARK);
  s.alignment = { vertical: 'middle', indent: 1 };
  ws.getRow(2).height = 20;
}

function numberSheet(wb: ExcelJS.Workbook, name: string, title: string, subtitle: string, rows: PartnerReportRow[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
  const cols = [
    { header: 'Scam number', key: 'number', width: 18 },
    { header: 'Network', key: 'network', width: 11 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Reports', key: 'report_count', width: 9 },
    { header: 'Phones reporting', key: 'distinct_reporters', width: 12 },
    { header: 'Highest risk score', key: 'max_score', width: 12 },
    { header: 'Most common reason', key: 'top_reason', width: 32 },
    { header: 'Scam pattern seen on phones', key: 'top_pattern', width: 58 },
    { header: 'First reported (UTC)', key: 'first_reported_at', width: 19 },
    { header: 'Last reported (UTC)', key: 'last_reported_at', width: 19 },
  ];
  ws.columns = cols.map(({ key, width }) => ({ key, width }));
  titleBlock(ws, title, subtitle, cols.length);
  ws.getRow(3).height = 6;

  const header = ws.getRow(4);
  cols.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = fill(INK);
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = box;
  });
  header.height = 30;

  rows.forEach((r, idx) => {
    const row = ws.addRow({
      number: r.number,
      network: NETWORK_STYLE[r.network ?? '']?.label ?? 'Unknown',
      status: STATUS_STYLE[r.status]?.label ?? r.status,
      report_count: r.report_count,
      distinct_reporters: r.distinct_reporters,
      max_score: r.max_score ?? '',
      top_reason: REASON_WORDS[r.top_reason ?? ''] ?? r.top_reason ?? '',
      top_pattern: r.top_pattern || '—',
      first_reported_at: r.first_reported_at ? new Date(r.first_reported_at) : '',
      last_reported_at: r.last_reported_at ? new Date(r.last_reported_at) : '',
    });
    row.height = 22;
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = box;
      cell.font = { size: 10, color: { argb: INK } };
      cell.alignment = { vertical: 'middle', horizontal: col >= 4 && col <= 6 ? 'center' : 'left', indent: col >= 4 && col <= 6 ? 0 : 1, wrapText: col === 8 };
      if (idx % 2 === 1) cell.fill = fill(ZEBRA);
    });
    row.getCell('number').font = { size: 11, bold: true, name: 'Consolas', color: { argb: INK } };
    const net = NETWORK_STYLE[r.network ?? ''];
    if (net) {
      const c = row.getCell('network');
      c.fill = fill(net.fill);
      c.font = { size: 10, bold: true, color: { argb: net.font } };
      c.alignment = { vertical: 'middle', horizontal: 'center' };
    }
    const st = STATUS_STYLE[r.status];
    if (st) {
      const c = row.getCell('status');
      c.fill = fill(st.fill);
      c.font = { size: 10, bold: true, color: { argb: st.font } };
      c.alignment = { vertical: 'middle', horizontal: 'center' };
    }
    const score = row.getCell('max_score');
    if (typeof r.max_score === 'number') {
      score.font = { size: 10, bold: true, color: { argb: r.max_score > 90 ? 'FFB42318' : r.max_score >= 50 ? 'FFB45309' : MUTED } };
    }
    for (const k of ['first_reported_at', 'last_reported_at']) row.getCell(k).numFmt = 'dd mmm yyyy hh:mm';
  });

  if (!rows.length) {
    ws.mergeCells(5, 1, 5, cols.length);
    const c = ws.getCell(5, 1);
    c.value = 'No numbers in this list.';
    c.font = { italic: true, color: { argb: MUTED } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(5).height = 28;
  } else {
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rows.length, column: cols.length } };
  }
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '4:4' };
  return ws;
}

/** Branded Excel workbook for telco partners: summary, confirmed numbers, watch list, and how to read it. */
export async function buildPartnerReport(opts: {
  confirmed: PartnerReportRow[];
  watch: PartnerReportRow[];
  network: string | null;
  generatedBy: string;
  generatedAt: Date;
}): Promise<Buffer> {
  const { confirmed, watch, network, generatedBy, generatedAt } = opts;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Nomo · MoMo Fraud Shield';
  wb.created = generatedAt;
  const scope = network ? `${NETWORK_STYLE[network]?.label ?? network} numbers` : 'All networks';
  const stamp = `${generatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

  // Summary
  const ws = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  ws.columns = [{ width: 34 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }];
  titleBlock(ws, 'Nomo scam number report', `${scope} · generated ${stamp} by ${generatedBy}`, 5);

  const kpis: [string, number | string, string][] = [
    ['Confirmed scam numbers', confirmed.length, 'Blocked on every phone running Nomo'],
    ['On the watch list', watch.length, 'Reported or under review, not yet blocked'],
    ['Reports behind confirmed numbers', confirmed.reduce((a, r) => a + r.report_count, 0), 'From users and Nomo detections'],
    ['Highest risk score seen', Math.max(0, ...confirmed.map((r) => r.max_score ?? 0)) || '—', 'Above 90 = call ended automatically'],
  ];
  let r = 4;
  for (const [label, value, hint] of kpis) {
    ws.mergeCells(r, 2, r, 5);
    const l = ws.getCell(r, 1);
    l.value = label;
    l.font = { bold: true, size: 11, color: { argb: INK } };
    l.alignment = { vertical: 'middle', indent: 1 };
    l.fill = fill(ZEBRA);
    l.border = box;
    const v = ws.getCell(r, 2);
    v.value = { richText: [{ text: `${value}   `, font: { bold: true, size: 16, color: { argb: BRAND } } }, { text: hint, font: { size: 9, color: { argb: MUTED } } }] };
    v.alignment = { vertical: 'middle', indent: 1 };
    v.border = box;
    ws.getRow(r).height = 30;
    r++;
  }

  r += 1;
  ws.getCell(r, 1).value = 'By network';
  ws.getCell(r, 1).font = { bold: true, size: 13, color: { argb: INK } };
  r++;
  const heads = ['Network', 'Confirmed', 'Watch list', 'Reports', 'Top score'];
  heads.forEach((h, i) => {
    const c = ws.getCell(r, i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    c.fill = fill(INK);
    c.alignment = { horizontal: i ? 'center' : 'left', vertical: 'middle', indent: i ? 0 : 1 };
    c.border = box;
  });
  ws.getRow(r).height = 22;
  r++;
  const nets = network ? [network] : ['MTN', 'TELECEL', 'AIRTELTIGO'];
  for (const n of nets) {
    const c = confirmed.filter((x) => x.network === n);
    const w = watch.filter((x) => x.network === n);
    const vals = [NETWORK_STYLE[n]?.label ?? n, c.length, w.length, c.reduce((a, x) => a + x.report_count, 0), Math.max(0, ...c.map((x) => x.max_score ?? 0)) || '—'];
    vals.forEach((v, i) => {
      const cell = ws.getCell(r, i + 1);
      cell.value = v;
      cell.border = box;
      cell.alignment = { horizontal: i ? 'center' : 'left', vertical: 'middle', indent: i ? 0 : 1 };
      cell.font = { size: 11, bold: i === 0, color: { argb: i === 0 ? NETWORK_STYLE[n].font : INK } };
      if (i === 0) cell.fill = fill(NETWORK_STYLE[n].fill);
    });
    ws.getRow(r).height = 22;
    r++;
  }

  r += 1;
  const notes = [
    'How a number becomes confirmed: 3 or more different phones report it within 30 days, with fewer than 2 people saying "I know this person". Reviewers can confirm, review or clear any number, and anyone can appeal.',
    'Risk score: worked out on the victim\'s phone for each call (bait SMS + caller + action such as a code arriving during the call). 50–90 = warning, above 90 = call ended. A phone\'s score alone never confirms a number.',
    'Network is taken from the number prefix (ported numbers may differ). Phone numbers of victims are never included in this report.',
  ];
  for (const n of notes) {
    ws.mergeCells(r, 1, r, 5);
    const c = ws.getCell(r, 1);
    c.value = n;
    c.font = { size: 10, color: { argb: MUTED } };
    c.alignment = { wrapText: true, vertical: 'top', indent: 1 };
    ws.getRow(r).height = 44;
    r++;
  }

  ws.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 };

  numberSheet(wb, 'Confirmed numbers', 'Confirmed scam numbers', `${scope} · block or investigate these lines · ${stamp}`, confirmed);
  numberSheet(wb, 'Watch list', 'Watch list', `${scope} · reported or under review, not yet confirmed · ${stamp}`, watch);

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
