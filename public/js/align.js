// Căn từng chữ của lời vào giọng hát (CTC), bù điệp khúc thiếu, chấm độ khớp, tự nghe lời.
import { percentile, boxSame, SR16, FRAME } from './audio.js';
import { spoken, isAdlib, lineText } from './lyrics.js';

// ---------------------------------------------------------------- giọng hát

/** Đường bao âm lượng giọng hát, 10 ms mỗi bước. */
export class Voice {
  constructor(x) {
    const h = 160, n = Math.max(1, Math.floor(x.length / h)), p = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let k = i * h; k < Math.min(x.length, (i + 1) * h); k++) s += x[k] * x[k]; p[i] = s / h; }
    const db = boxSame(p, 3).map((s) => 10 * Math.log10(Math.max(s, 0) / 3 + 1e-10)), lim = Math.max(percentile(db, 95) - 30, -65);
    this.on = Uint8Array.from(db, (d) => (d > lim ? 1 : 0));
    this.near = boxSame(this.on, 15);
  }
  /** Khung 20 ms thứ t có tiếng hát không (nới mỗi bên 60 ms). */
  frame(t) { const n = this.near.length; return this.near[Math.min(n - 1, 2 * t)] > 0.5 || this.near[Math.min(n - 1, 2 * t + 1)] > 0.5 ? 1 : 0; }
  i(t) { return Math.min(this.on.length, Math.max(0, Math.round(t * 100))); }
  onsetNear(t) { // lúc giọng bật lên sau ít nhất 80 ms im lặng, gần t nhất
    let best = null;
    for (let k = Math.max(this.i(t - 0.3), 8), b = this.i(t + 0.2); k < b; k++) {
      if (!this.on[k]) continue;
      let quiet = true;
      for (let j = k - 8; j < k; j++) if (this.on[j]) { quiet = false; break; }
      if (quiet && (best === null || Math.abs(k / 100 - t) < Math.abs(best - t))) best = k / 100;
    }
    return best;
  }
  lastUntil(s, limit) { // chữ bắt đầu ở s còn ngân tới lúc nào
    const a = this.i(s), b = this.i(limit);
    let last = a, quiet = 0;
    for (let k = a; k < b; k++) if (this.on[k]) { last = k + 1; quiet = 0; } else if (++quiet > 18 && last > a) break;
    return last / 100;
  }
}

/** Những gì model nghe được từ giọng hát. Nghe một lần, dùng để thử nhiều bản lời. */
export class Heard {
  constructor({ lp, V, vocab, x16 }) {
    Object.assign(this, { lp, V, vocab, x16 });
    const T = this.T = lp.length / V, pad = vocab['<pad>'], bar = vocab['|'];
    this.voice = new Voice(x16);
    this.blank = new Float32Array(T); this.best = new Uint16Array(T); this.heard = new Uint8Array(T); this.sung = new Uint8Array(T);
    for (let t = 0; t < T; t++) {
      const o = t * V;
      this.blank[t] = Math.max(lp[o + pad], bar === undefined ? -1e9 : lp[o + bar]);
      let b = 0;
      for (let c = 1; c < V; c++) if (lp[o + c] > lp[o + b]) b = c;
      this.best[t] = b;
      this.heard[t] = this.blank[t] < Math.log(0.4) ? 1 : 0;
      this.sung[t] = this.heard[t] && this.voice.frame(t) ? 1 : 0;
    }
    this.names = Object.fromEntries(Object.entries(vocab).map(([k, v]) => [v, k]));
  }
  /** Chỉ lấy phần [a, b] giây; trả về cả chỗ bắt đầu thật (tròn khung 20 ms). */
  slice(a, b) {
    const f0 = Math.max(0, Math.round(a / FRAME)), f1 = Math.min(this.T, Math.round(b / FRAME));
    if (f0 === 0 && f1 === this.T) return this;
    return new Heard({ lp: this.lp.subarray(f0 * this.V, f1 * this.V), V: this.V, vocab: this.vocab, x16: this.x16.subarray(f0 * 320, f1 * 320) });
  }
  decode(a, b) { // chuỗi ký tự nghe được trong khoảng [a, b] giây
    let s = '', prev = -1;
    for (let t = Math.max(0, Math.trunc(a / FRAME)); t < Math.min(this.T, Math.trunc(b / FRAME)); t++) {
      const c = this.best[t];
      if (c !== prev && this.names[c]?.length === 1 && this.names[c] !== '|') s += this.names[c];
      prev = c;
    }
    return s;
  }
}

// ---------------------------------------------------------------- Viterbi

const SKIP = 25;

/** kind[i], khoảng trống trước ký tự i: 0 giữa hai câu (được bỏ qua tiếng hát không có trong lời, tốn SKIP),
 *  1 giữa hai chữ, 2 trong một chữ. lo/hi: khung được phép bắt đầu ký tự i (null: không giới hạn). */
function viterbi(H, f0, T, tok, kind, lo, hi) {
  const { lp, V, blank, voice } = H, N = tok.length, NEG = -1e9;
  if (T < N + 2) throw new Error('Lời dài hơn bài hát. Hãy kiểm tra lại lời hoặc file nhạc.');
  let C = new Float64Array(N).fill(NEG), nC = new Float64Array(N);
  const B = new Float64Array(N + 1).fill(NEG), K = new Float64Array(N + 1).fill(NEG), back = new Uint8Array(T * (N + 1));
  B[0] = 0;
  for (let t = 0; t < T; t++) {
    const v = voice.frame(f0 + t), hold = v ? 0.03 : 0.5, wait = v ? 0.015 : 0.004, quiet = v ? 0 : 6, bl = blank[f0 + t], sk = Math.max(bl, -0.1), row = (f0 + t) * V, o = t * (N + 1);
    for (let i = 0; i < N; i++) {
      let enter = B[i], via = 1;
      if (i && tok[i] !== tok[i - 1] && C[i - 1] > enter) { enter = C[i - 1]; via = 2; }
      if (K[i] > enter) { enter = K[i]; via = 3; }
      if (lo && (t < lo[i] || t > hi[i])) enter -= 60;
      const e = lp[row + tok[i]] - quiet;
      if (C[i] >= enter) nC[i] = C[i] + e; else { nC[i] = enter + e; back[o + i] = via; }
    }
    for (let i = 0; i <= N; i++) {
      const begin = kind[i] === 0 ? B[i] - (i === N ? 0 : SKIP) : B[i] + NEG;
      if (begin > K[i]) { K[i] = begin + sk; back[o + i] |= 8; } else K[i] += sk;
      const c = i ? C[i - 1] : NEG;
      if (c > B[i]) { B[i] = c; back[o + i] |= 4; }
      B[i] += bl - (kind[i] === 2 ? hold : kind[i] === 1 ? wait : 0);
    }
    [C, nC] = [nC, C];
  }
  const start = new Int32Array(N), last = new Int32Array(N), score = new Float64Array(N).fill(-30);
  let i = N, mode = B[N] >= C[N - 1] && B[N] >= K[N] ? 0 : C[N - 1] >= K[N] ? 1 : 2; // 0 khoảng trống, 1 ký tự, 2 bỏ qua
  if (mode === 1) { i = N - 1; last[i] = T - 1; }
  for (let t = T - 1; t >= 0; t--) {
    const b = back[t * (N + 1) + i];
    if (mode === 0) { if (b & 4) { i--; mode = 1; if (i < 0) break; last[i] = t - 1; } }
    else if (mode === 2) { if (b & 8) mode = 0; }
    else {
      score[i] = Math.max(score[i], lp[(f0 + t) * V + tok[i]]);
      const via = b & 3;
      if (via) { start[i] = t; if (via === 2) { i--; last[i] = t - 1; } else mode = via === 1 ? 0 : 2; }
    }
  }
  return { start, last, score };
}

/** Căn các câu vào khung [f0, f1). Ghi thẳng giờ vào từng chữ; trả về { lines, missing }. */
export function ctcAlign(H, lines, f0 = 0, f1 = H.T) {
  f1 = Math.min(f1, H.T);
  const { vocab } = H, T = f1 - f0, d = f0 * FRAME, tok = [], kind = [], owner = [], lo = [], hi = [];
  let tight = false;
  for (const l of lines) {
    let first = true;
    for (const w of l.words) {
      let k = 0;
      delete w.start; w.ps = []; w.found = false;
      for (let ch of spoken(w.text).replaceAll(' ', '')) {
        if (!(ch in vocab)) ch = ch.normalize('NFD')[0]; // ký tự lạ thì bỏ dấu, vẫn lạ thì bỏ qua
        if (!(ch in vocab)) continue;
        const timed = l.start !== undefined, end = l.limit ? l.limit + 0.5 : timed && first ? l.start + 2.5 : null;
        lo.push(timed ? Math.trunc((l.start - 0.8) / FRAME) : 0); hi.push(end === null ? T : Math.trunc(end / FRAME));
        tight ||= lo.at(-1) > 0 || hi.at(-1) < T;
        tok.push(vocab[ch]); kind.push(first ? 0 : k === 0 ? 1 : 2); owner.push([w, k]); first = false; k++;
      }
    }
  }
  if (!tok.length) throw new Error('Lời bài hát trống.');
  kind.push(0);
  const { start, last, score } = viterbi(H, f0, T, tok, kind, tight ? lo : null, hi);
  owner.forEach(([w, k], j) => {
    const t = start[j] * FRAME + d, p = Math.exp(score[j]);
    if (k === 0) w.start = t;
    w.ps.push(p);
    if (p > 0.1 && !w.found) { w.found = true; w.start = Math.max(w.start, t - 0.06 * k); } // ký tự đầu nghe không rõ: suy ngược từ ký tự rõ
    let f = last[j] + 2;
    while (f < T && (!H.heard[f0 + f] || H.best[f0 + f] === tok[j])) f++;
    w.stop = f * FRAME + d;
  });
  let prev = d;
  for (const l of lines) for (const w of l.words) { w.start ??= prev; prev = w.start; w.score = w.ps.length ? w.ps.reduce((a, b) => a + b, 0) / w.ps.length : 0; w.stop ??= prev; delete w.ps; delete w.found; }
  return { lines, missing: findMissing(H, lines, f0, f1) };
}

/** Các khoảng [từ, đến] nghe thấy chữ nhưng không câu nào trong lời khớp vào. */
function findMissing(H, lines, f0 = 0, f1 = H.T, minLen = 3, minChars = 10) {
  const out = [], d = f0 * FRAME, edge = [0];
  for (const l of lines) if (l.words.length) edge.push(l.words[0].start - d, l.words.at(-1).stop - d);
  edge.push((f1 - f0) * FRAME);
  for (let e = 0; e < edge.length; e += 2) {
    let g = [];
    const close = () => { if (g.length >= minChars && (g.at(-1) - g[0]) * FRAME >= minLen) out.push([g[0] * FRAME + d, g.at(-1) * FRAME + d]); g = []; };
    for (let k = Math.max(0, Math.trunc(edge[e] / FRAME)), b = Math.min(f1 - f0, Math.max(0, Math.trunc(edge[e + 1] / FRAME) - 3)); k < b; k++) {
      if (!H.sung[f0 + k]) continue;
      if (g.length && k - g.at(-1) > 6 / FRAME) close();
      g.push(k);
    }
    close();
  }
  return out;
}

// ---------------------------------------------------------------- bám theo tiếng hát thật

function refine(lines, voice, duration) {
  const words = lines.flatMap((l) => l.words);
  let prev = -1;
  for (const w of words) { let s = w.start - 0.02; const on = voice.onsetNear(s); if (on !== null && on > prev + 0.06) s = on; w.start = prev = Math.max(s, prev + 0.06, 0); }
  words.forEach((w, k) => {
    let nxt = k + 1 < words.length ? words[k + 1].start : duration;
    nxt = Math.min(nxt, Math.max(w.stop ?? nxt, w.start + 0.15)); // đừng ngân lấn sang đoạn không có lời
    const e = Math.max(voice.lastUntil(w.start, Math.min(nxt, w.start + 8)), Math.min(w.start + 0.15, nxt));
    w.end = nxt - e > 0 && nxt - e < 0.12 ? nxt : Math.min(e, nxt);
  });
}

// ---------------------------------------------------------------- bù điệp khúc, chấm độ khớp

const copyLines = (lines) => lines.map((l) => ({ words: l.words.map((w) => ({ text: w.text })) }));
const meanScore = (lines) => { const w = lines.flatMap((l) => l.words); return w.reduce((s, x) => s + x.score, 0) / w.length; };

/** Các khúc giống nhau của hai chuỗi, như difflib.SequenceMatcher(autojunk=False). Trả về độ dài từng khúc. */
export function matchingBlocks(a, b) {
  const at = new Map(), raw = [], todo = [[0, a.length, 0, b.length]];
  [...b].forEach((c, j) => { if (!at.has(c)) at.set(c, []); at.get(c).push(j); });
  while (todo.length) {
    const [alo, ahi, blo, bhi] = todo.pop();
    let bi = alo, bj = blo, size = 0, len = new Map();
    for (let i = alo; i < ahi; i++) {
      const next = new Map();
      for (const j of at.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > size) { bi = i - k + 1; bj = j - k + 1; size = k; }
      }
      len = next;
    }
    if (!size) continue;
    raw.push([bi, bj, size]);
    if (alo < bi && blo < bj) todo.push([alo, bi, blo, bj]);
    if (bi + size < ahi && bj + size < bhi) todo.push([bi + size, ahi, bj + size, bhi]);
  }
  raw.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out = [];
  let end = null;
  for (const [i, j, k] of raw) { if (end && end[0] === i && end[1] === j) out[out.length - 1] += k; else out.push(k); end = [i + k, j + k]; }
  return out;
}

function fitLines(H, a, b, base, placed, eager) { // những câu trong lời khớp với khoảng [a, b], không chồng lên nhau
  const text = H.decode(a - 0.3, b + 0.5), i0 = Math.max(0, Math.trunc((a - 0.3) / FRAME)), i1 = Math.min(H.T, Math.trunc((b + 0.5) / FRAME)), near = new Set(), cand = [];
  // câu liền trước hoặc liền sau câu vừa hát sát bên thì dễ là câu cần tìm, nên ngưỡng thấp hơn
  for (const [n, l] of placed) {
    const p = a - l.words.at(-1).start, q = l.words[0].start - b;
    if (p >= 0 && p < 12) near.add(n + 1);
    if (q >= 0 && q < 12) near.add(n - 1);
  }
  for (const [n, t, l] of base) {
    const same = matchingBlocks(t, text).reduce((s, k) => s + (k > 1 ? k : 0), 0) / t.length, by = near.has(n);
    if (same < (by ? 0.3 : 0.4)) continue;
    let got;
    try { [got] = ctcAlign(H, copyLines([l]), i0, i1).lines; } catch { continue; }
    const sc = meanScore([got]), w = got.words, need = by && eager ? 0.28 : t.length >= 14 ? 0.38 : 0.5;
    if (sc >= need && w.at(-1).stop - w[0].start < 2.5 + 0.9 * w.length) cand.push([w[0].start, w.at(-1).stop, (sc - 0.2) * t.length * (by ? 1.3 : 1), n, got]);
  }
  // chọn tập câu không chồng nhau có tổng điểm cao nhất
  cand.sort((x, y) => x[1] - y[1]);
  const best = [[0, []]];
  cand.forEach((c, i) => {
    let j = 0;
    for (let m = 0; m < i; m++) if (cand[m][1] <= c[0] + 0.15) j = m + 1;
    const take = [best[j][0] + c[2], [...best[j][1], [c[3], c[4]]]];
    best.push(take[0] > best[i][0] ? take : best[i]);
  });
  return best.at(-1)[1];
}

/** Lời thường chỉ ghi điệp khúc một lần. Chỗ có hát mà thiếu lời: thử căn từng câu đã có vào đó, khớp thì thêm. */
function fillRepeats(H, lines, missing, rounds = 4) {
  const seen = new Map(), left = [], spans = [];
  lines.forEach((l, n) => { const t = l.words.map((w) => spoken(w.text).replaceAll(' ', '')).join(''); if (!seen.has(t)) seen.set(t, [n, t, l]); });
  const base = [...seen.values()].filter(([, t]) => t.length >= 6);
  let out = lines.map((l, n) => [n, l]);
  for (let k = 0; k < rounds && missing.length; k++) {
    const again = [];
    for (const [a, b] of missing) {
      const got = fitLines(H, a, b, base, out, k > 0);
      if (!got.length) { left.push([a, b]); continue; }
      out = out.concat(got);
      const ls = got.map((x) => x[1]).sort((x, y) => x.words[0].start - y.words[0].start);
      spans.push([ls[0].words[0].start, ls.at(-1).words.at(-1).stop]);
      again.push(...findMissing(H, ls, Math.trunc(a / FRAME), Math.min(H.T, Math.trunc(b / FRAME) + 4), 1.2, 7));
    }
    missing = again;
  }
  const joined = [];
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) { const z = joined.at(-1); if (z && a - z[1] < 8) z[1] = Math.max(z[1], b); else joined.push([a, b]); }
  return {
    lines: out.map((x) => x[1]).sort((x, y) => x.words[0].start - y.words[0].start),
    missing: [...left, ...missing].filter(([a, b]) => b - a >= 3).sort((x, y) => x[0] - y[0]), filled: joined,
  };
}

/** Bản lời này khớp với tiếng hát tới đâu, 0..1. Lời đúng thường trên 0,3; lời bài khác quanh 0,1. */
export function rate(H, lines) {
  const got = ctcAlign(H, copyLines(lines));
  let on = 0, lost = 0;
  for (let t = 0; t < H.T; t++) if (H.heard[t]) { on++; for (const [a, b] of got.missing) if (t * FRAME >= a && t * FRAME <= b) { lost++; break; } }
  return meanScore(got.lines) * (0.4 + 0.6 * (1 - lost / Math.max(1, on)));
}

/** Căn lời vào tiếng hát. Câu nào đã ghi sẵn giờ từng chữ thì giữ nguyên giờ đó.
 *  Trả về { lines, filled, missing, bits }. */
export function align(H, lines) {
  const fixed = [];
  for (const l of lines) if (l.words.every((w) => w.start !== undefined)) { for (const w of l.words) fixed.push([w, w.start, w.end]); l.start = l.words[0].start; }
  let r = { filled: [], ...ctcAlign(H, lines) };
  if (!fixed.length) r = fillRepeats(H, r.lines, r.missing);
  refine(r.lines, H.voice, H.x16.length / SR16);
  for (const [w, s, e] of fixed) { w.start = s; w.end = e; w.score = 1; }
  // những chỗ hát ngắn giữa các câu mà không có chữ: thường là lời thiếu vài chữ
  r.bits = findMissing(H, r.lines, 0, H.T, 0.8, 5).filter(([a, b]) => r.missing.every(([x, y]) => b <= x || a >= y));
  return r;
}

// ---------------------------------------------------------------- tự nghe lời (bản nháp)

function regroup(words, max = 9) { // chia thành câu ngắn tại chỗ nghỉ hơi
  const cut = (ws) => {
    for (let i = 1; i < ws.length - 2; i++) if (ws[i + 1].start - ws[i].end >= 0.45) return [...cut(ws.slice(0, i + 1)), ...cut(ws.slice(i + 1))];
    if (ws.length <= max) return [ws];
    const mid = (ws.length - 1) / 2, val = (j) => ws[j + 1].start - ws[j].start - 0.08 * Math.abs(j + 0.5 - mid);
    let i = 2;
    for (let j = 3; j < ws.length - 3; j++) if (val(j) > val(i)) i = j;
    return [...cut(ws.slice(0, i + 1)), ...cut(ws.slice(i + 1))];
  };
  return cut(words).map((ws) => { ws[0].text = ws[0].text[0].toUpperCase() + ws[0].text.slice(1); return { words: ws, start: ws[0].start }; });
}

// một tiếng Việt: phụ âm đầu, 1-3 nguyên âm, phụ âm cuối (không lấy phụ âm cuối nếu ngay sau là nguyên âm)
const SYLLABLE = /(?:ngh|ng|nh|gh|gi(?=V)|kh|ph|th|tr|ch|qu|[bcdđghklmnprstvx])?V{1,3}(?:(?:ng|nh|ch|[cmnpt])(?!V))?/g;
const vowels = (s) => [...s].map((c) => (/[aeiouy]/.test(c.normalize('NFD')[0]) ? 'V' : c));

/** Ghi lại đúng những chữ model nghe được, không đoán theo nghĩa, nên chỉ là bản nháp để sửa. */
export function dictate(H) {
  const bar = H.vocab['|'], words = [];
  let cur = [], prev = -1, quiet = 0;
  const close = () => { // tách cụm ký tự thành từng tiếng
    const cls = vowels(cur.map((x) => x.ch).join('')).join('').replaceAll('qV', 'qu');
    for (const m of cls.matchAll(SYLLABLE)) {
      const part = cur.slice(m.index, m.index + m[0].length), score = part.reduce((s, x) => s + x.p, 0) / part.length;
      if (score > 0.35) words.push({ text: part.map((x) => x.ch).join(''), start: part[0].t, stop: part.at(-1).t + 2 * FRAME, score });
    }
    cur = [];
  };
  for (let t = 0; t < H.T; t++) {
    const c = H.best[t], ch = H.names[c];
    if (ch?.length === 1 && ch !== '|' && H.voice.frame(t)) { if (c !== prev) cur.push({ ch, t: t * FRAME, p: Math.exp(H.lp[t * H.V + c]) }); quiet = 0; }
    else if (cur.length && (c === bar || ++quiet > 12)) { close(); quiet = 0; }
    prev = c;
  }
  close();
  if (!words.length) throw new Error('Không nghe được lời nào trong bài. Hãy dán lời bài hát vào.');
  for (let k = 0; k + 1 < words.length; k++) words[k].stop = Math.max(words[k].stop, words[k + 1].start);
  refine([{ words }], H.voice, H.x16.length / SR16);
  return { lines: regroup(words), filled: [], missing: [], bits: [] };
}

// ---------------------------------------------------------------- báo cáo

const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, '0')}`;

/** Những câu nên nghe lại, và những đoạn có hát mà thiếu lời. */
export function report({ lines, filled = [], missing = [], bits = [] }) {
  const out = [`Đã căn ${lines.length} câu.`], span = (xs, e = 0) => xs.map(([a, b]) => `${mmss(a)}-${mmss(b + e)}`).join(', ');
  if (filled.length) out.push(`Đã tự thêm lời cho đoạn hát lặp lại ở ${span(filled)}.`);
  if (missing.length) out.push(`Thiếu lời: có hát nhưng lời dán vào không có ở ${span(missing)}. Hãy bổ sung lời các đoạn này rồi chạy lại.`);
  if (bits.length) out.push(`Có thể thiếu vài chữ ở ${span(bits.slice(0, 12), 0.99)}.`);
  const bad = [];
  lines.forEach((l, n) => {
    // tiếng ngân hiếm khi nghe ra đúng mặt chữ, nên không dùng để nghi ngờ câu hát
    const real = l.words.filter((w) => !isAdlib(w.text)).map((w) => w.score ?? 1), sc = real.length ? real.reduce((a, b) => a + b, 0) / real.length : 1;
    if (sc < 0.35) bad.push(`  câu ${n + 1} (${mmss(l.words[0].start)}, tin cậy ${Math.round(sc * 100)}%): ${lineText(l)}`);
  });
  if (bad.length) out.push(`${bad.length} câu nên kiểm tra lại, có thể sai lời hoặc không được hát:\n${bad.join('\n')}`);
  else if (!missing.length && !bits.length) out.push('Không có câu nào đáng ngờ.');
  return out.join('\n');
}
