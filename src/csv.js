'use strict';
// CSV for Excel: UTF-8 BOM, quoted cells, and spreadsheet-formula injection neutralised.
function cell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Plain phone numbers / numbers (+994 50 123 45 67, -5) are not formulas; keep them readable.
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d][\d\s().-]*$/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(rows, columns) {
  const lines = [columns.map((c) => cell(c[1])).join(',')];
  for (const r of rows) lines.push(columns.map((c) => cell(typeof c[0] === 'function' ? c[0](r) : r[c[0]])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}
module.exports = { toCsv, cell };
