// Đọc lời bài hát tiếng Việt: lời thường, LRC, hoặc LRC có giờ từng chữ.
// Một câu là { words: [{ text, start?, end?, score? }], start?, limit? }, giờ tính bằng giây.
import * as N from './notes.js';

// ---------------------------------------------------------------- cách đọc

const D = 'không một hai ba bốn năm sáu bảy tám chín'.split(' ');
function read3(n, full) {
  const h = Math.floor(n / 100), t = Math.floor(n / 10) % 10, u = n % 10, r = [];
  if (h || full) r.push(D[h], 'trăm');
  if (t === 0) { if (u) { if (r.length) r.push('linh'); r.push(D[u]); } }
  else { r.push(...(t === 1 ? ['mười'] : [D[t], 'mươi'])); if (u === 1 && t > 1) r.push('mốt'); else if (u === 5) r.push('lăm'); else if (u) r.push(D[u]); }
  return r;
}
function readNumber(s) {
  if (s.length > 9 || (s.length > 1 && s[0] === '0')) return [...s].map((c) => D[+c]).join(' ');
  const n = +s, r = [];
  if (!n) return D[0];
  let started = false;
  for (const [div, unit] of [[1e6, 'triệu'], [1000, 'nghìn'], [1, '']]) { const p = Math.floor(n / div) % 1000; if (p) { r.push(...read3(p, started)); if (unit) r.push(unit); started = true; } }
  return r.join(' ');
}

/** Dạng đọc của một chữ: chữ thường, số đọc thành lời, bỏ dấu câu. */
export function spoken(word) {
  return word.normalize('NFC').toLowerCase().replaceAll('&', ' và ').replaceAll('%', ' phần trăm ').replaceAll('+', ' cộng ')
    .replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, '').replace(/\d+/g, (m) => ` ${readNumber(m)} `).replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, ' ').split(/\s+/).filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- đọc lời

const stripEnds = (s) => s.replace(/^[ |\-–.,/:]+|[ |\-–.,/:]+$/g, '');

/** Dòng này là tên đoạn, hợp âm hay ghi chú, không phải câu hát. */
export function isNote(line) {
  line = line.trim();
  return N.section.test(line) || N.note.test(line) || (N.chordLine.test(line) && !['Em', 'A'].includes(stripEnds(line)));
}

/** Bỏ hợp âm chèn giữa lời: "[Am]Sáng nay [F]gió về". */
export const stripChords = (line) => { const s = line.replace(N.inChord, ''); return s === line ? line : s.replace(/\s+/g, ' ').trim(); };
export const stripPrefix = (line) => line.replace(N.prefix, '');

const LINE_TAG = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/, WORD_TAG = /<(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)>/g, META = /^\s*\[[a-zA-Z#]+\s*:.*\]\s*$/;
const sec = (m, s) => +m * 60 + parseFloat(s.replace(':', '.'));

function tokens(raw) {
  const r = [];
  for (const t of raw.split(/\s+/).filter(Boolean)) if (spoken(t) || !r.length) r.push(t); else r[r.length - 1] += ' ' + t; // dấu câu đứng riêng dính vào chữ trước
  return r.some((t) => spoken(t)) ? r : [];
}

function wordTags(raw) {
  const words = [], tags = [...raw.matchAll(WORD_TAG)];
  tags.forEach((m, i) => {
    const t = sec(m[1], m[2]), chunk = raw.slice(m.index + m[0].length, tags[i + 1]?.index ?? raw.length).trim(), last = words.at(-1);
    if (last && last.end === undefined) last.end = t;
    if (chunk) words.push({ text: chunk, start: t });
  });
  if (words.length && words.at(-1).end === undefined) words.at(-1).end = words.at(-1).start + 0.6;
  return words;
}

export const isTimed = (l) => l.words.length > 0 && l.words.every((w) => w.start !== undefined);
export const lineText = (l) => l.words.map((w) => w.text).join(' ');

export function parse(text) {
  const out = [];
  for (let raw of (text || '').normalize('NFC').replace(/[\ufeff\u200b]/g, '').split(/\r\n|\r|\n/)) {
    if (!raw.trim() || META.test(raw)) continue;
    const starts = [];
    for (let m; (m = raw.match(LINE_TAG)); raw = raw.slice(m[0].length)) starts.push(sec(m[1], m[2]));
    if (raw.search(WORD_TAG) >= 0) {
      const words = wordTags(raw);
      if (words.length) out.push({ words, start: starts[0] ?? words[0].start });
      continue;
    }
    raw = stripChords(raw.trim());
    if (isNote(raw) || /^\[[^\]]*\]$/.test(raw)) continue;
    raw = stripPrefix(raw);
    let times = 1;
    const m = raw.match(N.repeat);
    if (m && !starts.length && m.index > 0) { times = Math.max(1, +(m[1] || m[2])); raw = raw.slice(0, m.index); }
    const toks = tokens(raw);
    if (toks.length) for (const s of starts.length ? starts : Array(times).fill(undefined)) out.push({ words: toks.map((t) => ({ text: t })), start: s });
  }
  if (out.length && out.every((l) => l.start !== undefined)) out.sort((a, b) => a.start - b.start);
  return out;
}

// ---------------------------------------------------------------- xuất LRC

const stamp = (t) => { const c = Math.round(Math.max(t, 0) * 100), p = (x) => String(x).padStart(2, '0'); return `${p(Math.floor(c / 6000))}:${p(Math.floor(c / 100) % 60)}.${p(c % 100)}`; };

/** LRC có giờ từng chữ. Sửa số rồi dán lại vào ô lời là dùng được ngay. */
export function toLrc(lines) {
  return lines.map((l) => `[${stamp(l.words[0].start)}]` + l.words.map((w, i) => {
    const nxt = l.words[i + 1]?.start;
    return `<${stamp(w.start)}>${w.text} ` + (nxt === undefined || nxt - w.end > 0.05 ? `<${stamp(w.end)}> ` : '');
  }).join('').trimEnd()).join('\n');
}

// Bản LRC xuất ra có ghi đã cắt bao nhiêu giây đầu, để dán lại vẫn đúng giờ theo file gốc.
export const readOffset = (text) => parseFloat((text || '').match(/^\s*\[cut:([\d.]+)\]\s*$/m)?.[1] ?? 0);
export const tagOffset = (text, start) => (start > 0 ? `[cut:${start.toFixed(2)}]\n${text}` : text);

// ---------------------------------------------------------------- tiếng ngân, hú, đệm

const ADLIB = /^(?:h?[oôơòóồốờớỏ]+h*|w+h*[oôơa]+h*|y+[eêé]+a*h*|h?[eêéèềế]+[iyh]*|h?[aáà]+h*|h?[uúùưứừ]+h*|[iíì]+h*|[lnd][aáà]+h*|h*m+|uh+|huh)$/iu;
/** Tiếng ngân, hú, đệm của ca sĩ: "hoh-oh", "woah", "eh-í-eh-em". */
export function isAdlib(word) {
  const parts = spoken(word).split(' ').filter(Boolean), n = parts.filter((p) => ADLIB.test(p)).length;
  return n > 0 && n >= 0.6 * parts.length;
}
