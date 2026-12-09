/* CSV parsing and value normalisation. No dependencies; runs in the browser and in Node.
 * RFC 4180 quoting, BOM stripping, CRLF/LF, auto-detects comma / tab / semicolon delimiters,
 * and skips report title lines that PMS exports often put above the header row. */
(function (root) {
  'use strict';

  function detectDelimiter(text) {
    const sample = text.slice(0, 5000).split(/\r?\n/).slice(0, 10);
    let best = ',', bestScore = -1;
    for (const d of [',', '\t', ';', '|']) {
      const counts = sample.map(l => l.split(d).length - 1).filter(c => c > 0);
      const score = counts.length ? counts.reduce((a, b) => a + b, 0) / sample.length : 0;
      if (score > bestScore) { best = d; bestScore = score; }
    }
    return best;
  }

  function parseRows(text, delim) {
    const rows = [];
    let row = [], field = '', q = false, i = 0;
    const n = text.length;
    while (i < n) {
      const c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === delim) { row.push(field); field = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += c; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  /** Parse CSV text into { headers, records: [{ line, values: {header: value} }] }.
   *  line = 1-based line number in the original file, so staff can find the row again. */
  function parseCSV(text) {
    text = String(text || '').replace(/^﻿/, '');
    const delim = detectDelimiter(text);
    const rows = parseRows(text, delim);
    // Header = first row (within the first 15) that has the most non-empty cells.
    let hi = 0, most = 0;
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      const filled = rows[r].filter(v => v.trim() !== '').length;
      if (filled > most) { most = filled; hi = r; }
    }
    const headers = (rows[hi] || []).map(h => h.trim());
    const records = [];
    for (let r = hi + 1; r < rows.length; r++) {
      const cells = rows[r];
      if (!cells.some(v => v.trim() !== '')) continue;
      // Skip footer/total lines like "Total,,,,$12,345" that have few filled cells.
      const filled = cells.filter(v => v.trim() !== '').length;
      if (filled <= 2 && /total|count|page/i.test(cells.join(' '))) continue;
      const values = {};
      headers.forEach((h, k) => { values[h] = (cells[k] || '').trim(); });
      records.push({ line: r + 1, values });
    }
    return { headers, records, delimiter: delim };
  }

  function toCSV(headers, rows) {
    const esc = v => {
      const s = v == null ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return [headers.map(esc).join(',')].concat(rows.map(r => r.map(esc).join(','))).join('\n');
  }

  /** "$1,234.50" -> 1234.5 ; "(12.00)" -> -12 ; "" -> null */
  function money(v) {
    if (v == null) return null;
    let s = String(v).trim();
    if (!s) return null;
    const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
    s = s.replace(/[^0-9.]/g, '');
    if (!s) return null;
    const x = parseFloat(s);
    return isNaN(x) ? null : (neg ? -x : x);
  }

  /** Parses MM/DD/YYYY, M/D/YY, YYYY-MM-DD, MM-DD-YYYY. Returns a local Date at noon, or null. */
  function date(v) {
    if (!v) return null;
    const s = String(v).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12);
    m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
    if (m) {
      let y = +m[3];
      if (y < 100) y += y > 50 ? 1900 : 2000;
      return new Date(y, +m[1] - 1, +m[2], 12);
    }
    return null;
  }

  /** "6m", "6 months", "6m0w0d", "180 days", "1y" -> months */
  function intervalMonths(v) {
    if (!v) return null;
    const s = String(v).toLowerCase();
    let months = 0, found = false;
    const y = s.match(/(\d+)\s*y/); if (y) { months += 12 * +y[1]; found = true; }
    const mo = s.match(/(\d+)\s*m(?!in)/); if (mo) { months += +mo[1]; found = true; }
    const w = s.match(/(\d+)\s*w/); if (w) { months += +w[1] / 4.345; found = true; }
    const d = s.match(/(\d+)\s*d/); if (d) { months += +d[1] / 30.4; found = true; }
    if (!found && /^\d+(\.\d+)?$/.test(s.trim())) return +s.trim();
    return found && months > 0 ? Math.round(months * 10) / 10 : null;
  }

  function monthsBetween(a, b) {
    return (b - a) / (1000 * 60 * 60 * 24 * 30.44);
  }

  const api = { parseCSV, toCSV, money, date, intervalMonths, monthsBetween };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RA = Object.assign(root.RA || {}, { csv: api });
})(typeof self !== 'undefined' ? self : this);
