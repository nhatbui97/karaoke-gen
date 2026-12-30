// Tìm lời bài hát. Trình duyệt chỉ đọc thẳng được LRCLIB; các nguồn khác đi qua trợ lý chạy trên máy bạn (helper.js).
import { parse, spoken, isNote, stripChords, stripPrefix } from './lyrics.js';

/** Chữ thường không dấu, chỉ còn chữ và số. */
export const plain = (s) => (s || '').toLowerCase().replaceAll('đ', 'd').normalize('NFD').replace(/[^a-z0-9]/g, '');

/** Bỏ tên đoạn và ghi chú; chỉ để dòng trống ở chỗ sang đoạn mới. */
export function tidy(text) {
  const rows = text.split(/\r\n|\r|\n/).map((l) => stripChords(l.trim())), sung = rows.filter((l) => l && !isNote(l));
  const gaps = rows.filter((l, i) => l && i + 1 < rows.length && !rows[i + 1] && !isNote(l)).length, double = gaps > 0.6 * sung.length; // trang để trống sau mọi câu
  const out = [];
  let fresh = false;
  for (const l of rows) {
    if (!l) fresh ||= !double;
    else if (isNote(l)) fresh = true;
    else { if (fresh && out.length) out.push(''); out.push(stripPrefix(l)); fresh = false; }
  }
  return out.join('\n');
}

const rowsOf = (text) => text.split('\n').filter((l) => l.trim());
function grams(text) {
  const w = parse(text).flatMap((l) => l.words.flatMap((t) => spoken(t.text).split(' ').filter(Boolean))), s = new Set();
  for (let i = 0; i + 2 < w.length; i++) s.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return s;
}
export function likeness(a, b) { const x = grams(a), y = grams(b); let n = 0; for (const g of x) n += y.has(g); return n / Math.max(1, Math.min(x.size, y.size)); }

export async function fromLrclib(title, artist) {
  const seen = new Set(), out = [];
  for (const q of artist ? [{ track_name: title, artist_name: artist }, { track_name: title }] : [{ track_name: title }]) {
    const r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams(q), { signal: AbortSignal.timeout(12000) });
    for (const d of r.ok ? await r.json() : []) {
      const text = d.plainLyrics || (d.syncedLyrics || '').replace(/^\[[^\]]*\]\s*/gm, '');
      if (seen.has(d.id) || text.split(/\s+/).length < 30 || !plain(d.trackName).includes(plain(title))) continue;
      seen.add(d.id);
      out.push({ source: 'LRCLIB', text, weight: artist && plain(d.artistName).includes(plain(artist)) ? 1.6 : 1, url: 'https://lrclib.net' });
    }
  }
  return out.slice(0, 5);
}

/** Gộp các bản gần như giống nhau; khi chưa có giọng hát để đối chiếu thì ưu tiên bản được nhiều nguồn xác nhận. */
export function merge(found) {
  const uniq = [];
  for (const f of found.map((f) => ({ ...f, text: tidy(f.text) })).sort((a, b) => b.weight - a.weight || b.text.length - a.text.length))
    if (rowsOf(f.text).length && uniq.every((u) => likeness(f.text, u.text) < 0.97 || rowsOf(f.text).length > 1.15 * rowsOf(u.text).length)) uniq.push(f);
  const score = (f) => f.weight + 0.7 * Math.min(3, uniq.filter((o) => o !== f && likeness(f.text, o.text) > 0.5).length) + 0.4 * Math.min(rowsOf(f.text).length, 40) / 40;
  return uniq.map((f) => [score(f), f]).sort((a, b) => b[0] - a[0]).map(([, f]) => ({ ...f, count: rowsOf(f.text).length, first: rowsOf(f.text)[0] }));
}

/** Trả về { found, failed }. helper: trợ lý đã kết nối, hoặc null. */
export async function search({ vid, title, artist, helper }) {
  const jobs = [], failed = [];
  if (title) jobs.push(fromLrclib(title, artist).catch(() => { failed.push('LRCLIB'); return []; }));
  if (helper && (vid || title)) jobs.push(helper.lyrics(vid, title, artist).then((r) => { failed.push(...r.failed); return r.found; }, () => { failed.push('trợ lý trên máy'); return []; }));
  return { found: merge((await Promise.all(jobs)).flat()), failed: [...new Set(failed)].sort() };
}

// ---------------------------------------------------------------- đoán tên bài

const NOISE = /(?<![\p{L}\p{N}_])(?:official|music\s*video|lyrics?|video\s*lyrics?|m\/?v|audio|visuali[sz]er|full\s*hd|hd|4k|live(?:\s+session)?|video\s*nhạc|bản\s*chuẩn|ca\s*nhạc)(?![\p{L}\p{N}_])/giu;
const noisy = (s) => s.search(NOISE) >= 0;

/** "Ca sĩ - Tên bài (Official MV)" -> [tên bài, ca sĩ]. */
export function guessNames(title, who = '') {
  const norm = (s) => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''), w = norm(who), parts = [];
  const clean = title.replace(/[([【][^)\]】]*[)\]】]/g, (m) => (noisy(m) ? '' : m));
  for (let p of clean.split(/\s+[-–—]\s+|\s*[|｜]\s*|\s+\/\/\s+/)) {
    p = (noisy(p) ? p.replace(NOISE, ' ') : p).replace(/\s+/g, ' ').replace(/^[ \-–—|.,:]+|[ \-–—|.,:]+$/g, '');
    if (norm(p)) parts.push(p);
  }
  if (!parts.length) return [title.trim(), who];
  const i = w && parts.length > 1 ? parts.findIndex((p) => w.includes(norm(p)) || norm(p).includes(w)) : -1;
  return i >= 0 ? [parts.filter((_, k) => k !== i)[0], parts[i]] : [parts[0], who || parts[1] || ''];
}
