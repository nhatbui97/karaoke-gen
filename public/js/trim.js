// Cắt phần thừa ở đầu và cuối bài: khoảng lặng, lời đọc quảng cáo.
// Nhận ra quảng cáo khi (1) có giọng nói mà gần như không có nhạc, ở sát mép và nằm ngoài lời bài hát, hoặc
// (2) đoạn đầu/cuối giống hệt một bài khác đã làm. Điểm cắt là chỗ nhỏ tiếng nhất giữa quảng cáo và bài hát.
import { fft, percentile, resample, mono, N_FFT } from './audio.js';

const HOP = 0.05, EDGE = 45, MAX_LOSS = 10;
const median = (a) => percentile(a, 50);

// ---------------------------------------------------------------- giờ

/** "1:02.5" hoặc "62.5" -> giây; ô trống -> null. */
export function parseTime(s, name) {
  s = (s || '').trim().replace(',', '.');
  if (!s) return null;
  const m = s.match(/^(?:(\d{1,3}):)?(\d{1,4}(?:\.\d+)?)$/);
  if (!m || (m[1] && +m[2] >= 60)) throw new Error(`Ô ${name}: hãy ghi giờ kiểu 0:15.4 hoặc 15.4.`);
  return +(m[1] || 0) * 60 + +m[2];
}
export function fmt(t) { t = Math.round(Math.max(0, t) * 10) / 10; return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; }

// ---------------------------------------------------------------- phân tích

/** Âm lượng (dB) mỗi 50 ms. */
export function level(ch, rate) {
  const h = Math.trunc(rate * HOP), n = Math.floor(ch[0].length / h), out = new Float32Array(Math.max(1, n)).fill(-120);
  for (let i = 0; i < n; i++) { let s = 0; for (const x of ch) for (let k = i * h; k < (i + 1) * h; k++) s += x[k] * x[k]; out[i] = 10 * Math.log10(s / ch.length / h + 1e-12); }
  return out;
}

function soundEdges(db) { // bỏ khoảng lặng hoàn toàn ở hai đầu
  const lim = Math.max(-60, percentile(db, 90) - 50), total = db.length * HOP, a = db.findIndex((x) => x > lim);
  if (a < 0) return [0, total];
  let b = db.length;
  while (db[b - 1] <= lim) b--;
  return [a * HOP > 0.7 ? a * HOP - 0.1 : 0, total - b * HOP > 1 ? b * HOP + 0.3 : total];
}

const bodyLevel = (beat) => { const b = beat.filter((x) => x > -60); return b.length ? median(b) : -30; };
const voiceOn = (voc) => { const lim = Math.max(percentile(voc, 95) - 28, -55); return Uint8Array.from(voc, (x) => (x > lim ? 1 : 0)); };

/** Các mảng là dB theo thời gian, quảng cáo ở ĐẦU; first: lúc bắt đầu chữ đầu tiên. speech(a, b): đoạn giọng này là
 *  nói chứ không phải hát. known: giây cuối của đoạn mở đầu đã nhận ra nhờ trùng với bài khác. Trả về điểm cắt hoặc null. */
function adBefore(mix, beat, voc, first, speech, known = 0) {
  const body = bodyLevel(beat), on = voiceOn(voc), lim = Math.trunc(Math.min(first - 0.3, EDGE) / HOP);
  if (lim < 10) return known || null;
  const edge = Math.max(0, mix.findIndex((x) => x > -60)), alone = [];
  // lõi quảng cáo: có giọng mà gần như không có nhạc, nằm sát mép, các tiếng cách nhau dưới 4 giây
  for (let i = 0; i < Math.min(lim, on.length); i++) if (on[i] && beat[i] < body - 14) alone.push(i);
  let sure = false, found = false, end = Math.trunc(known / HOP);
  if (alone.length && (alone[0] - edge) * HOP <= 6) {
    const stop = alone.findIndex((x, i) => i && (x - alone[i - 1]) * HOP > 4), core = stop < 0 ? alone : alone.slice(0, stop);
    if (core.length * HOP >= 1) {
      let last = core.at(-1); // lời đọc chạy tiếp ngay sau đó trên nền nhạc hiệu cũng thuộc quảng cáo
      for (let k = last + 1; k < Math.min(lim, on.length); k++) if (on[k] && k <= last + 1 / HOP && k < core.at(-1) + 8 / HOP) last = k;
      end = Math.max(end, last + 2);
      // xét riêng cụm tiếng đầu tiên: phía sau có thể là nhạc hiệu có người hát
      const rest = core.findIndex((x, i) => i && (x - core[i - 1]) * HOP > 1.2);
      sure = [...new Set([rest < 0 ? core.at(-1) : core[rest - 1], core.at(-1)])].some((z) => speech(core[0] * HOP, (z + 1) * HOP));
      found = true;
    }
  }
  if (!found && !known) return null;
  const n = mix.length, smooth = Float64Array.from(mix, (_, i) => { let s = 0; for (let k = -2; k <= 2; k++) s += mix[Math.min(n - 1, Math.max(0, i + k))]; return s / 5; });
  const b = Math.min(Math.trunc((first - 0.3) / HOP), end + Math.trunc(MAX_LOSS / HOP));
  let cut = end;
  if (b - end >= 2) { // chỗ nhỏ tiếng nhất; nhiều chỗ ngang nhau thì lấy chỗ sớm nhất để không mất nhạc dạo
    const part = smooth.subarray(end, b), low = part.reduce((x, y) => Math.min(x, y), Infinity);
    cut = end + part.findIndex((x) => x <= low + 3);
    while (cut + 1 < b && smooth[cut + 1] < smooth[cut]) cut++;
  }
  // chỉ cắt khi chắc: là giọng nói, hoặc gần như lặng hẳn ở điểm cắt, hoặc phần bỏ đi đều không có nhạc
  const quiet = smooth[cut] <= body - 30;
  let bare = 0;
  for (let i = 0; i < Math.min(cut, n); i++) bare += beat[i] < body - 14;
  if (found && (sure || quiet || bare / cut >= 0.9)) return quiet || !known ? cut * HOP : Math.max(known, Math.min(cut * HOP, known + 1));
  return known || null;
}

/** Hàm (a, b) -> true nếu giọng trong khoảng đó là nói: cao độ trượt liên tục, không có nốt nào ngân. x16: giọng hát 16 kHz. */
export function isSpeech(x16) {
  return (a, b) => {
    const w = 1024, hop = 160, y = x16.subarray(Math.max(0, Math.trunc(a * 16000)), Math.trunc(b * 16000));
    if (y.length < w + 50 * hop) return false;
    const n = Math.floor((y.length - w) / hop) + 1, lo = Math.floor(16000 / 700), hi = 16000 / 80, win = Float64Array.from({ length: w }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (w - 1)));
    const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT), pitch = new Float64Array(n), on = new Uint8Array(n);
    const auto = (get) => { re.fill(0); im.fill(0); for (let i = 0; i < w; i++) re[i] = get(i); fft(re, im, false); for (let i = 0; i < N_FFT; i++) { re[i] = (re[i] ** 2 + im[i] ** 2) / N_FFT; im[i] = 0; } fft(re, im, true); };
    auto((i) => win[i]);
    const ref = re.slice(0, w / 2).map((x, _, r) => x / r[0]);
    for (let f = 0; f < n; f++) {
      let p = 0;
      auto((i) => { const v = y[f * hop + i] * win[i]; p += v * v; return v; });
      const zero = re[0] + 1e-9;
      let k = lo, best = -Infinity;
      for (let i = lo; i < hi; i++) { const v = re[i] / zero / ref[i]; if (v > best) { best = v; k = i; } }
      pitch[f] = 12 * Math.log2(16000 / k);
      on[f] = best > 0.6 && 10 * Math.log10(p / w + 1e-12) > -45 ? 1 : 0;
    }
    const sum = on.reduce((s, x) => s + x, 0);
    if (sum < 80) return false; // dưới 0,8 giây có cao độ rõ: chưa đủ để kết luận
    let held = 0;
    for (let i = 0, j; i < n; i = j) {
      j = i + 1;
      while (on[i] && j < n && on[j] && Math.abs(pitch[j] - median(pitch.subarray(i, j))) < 0.7) j++;
      if (on[i] && j - i >= 18) held += j - i;
    }
    return held < 0.03 * sum;
  };
}

// ---------------------------------------------------------------- đoạn mở đầu, kết thúc dùng chung của chương trình

const PRINT = 60, MELS = 40;
let bank = null;
function melBank() { // giống librosa.filters.mel (thang Slaney) chưa chuẩn hoá
  const fSp = 200 / 3, m0 = 1000 / fSp, step = Math.log(6.4) / 27, top = m0 + Math.log(8000 / 1000) / step;
  const hz = Array.from({ length: MELS + 2 }, (_, i) => { const m = top * i / (MELS + 1); return m >= m0 ? 1000 * Math.exp(step * (m - m0)) : fSp * m; });
  return Array.from({ length: MELS }, (_, m) => Float64Array.from({ length: 513 }, (_, k) => { const f = 8000 * k / 512; return Math.max(0, Math.min((f - hz[m]) / (hz[m + 1] - hz[m]), (hz[m + 2] - f) / (hz[m + 2] - hz[m + 1]))); }));
}

/** Dấu vân tay của 60 giây đầu và 60 giây cuối (đảo ngược), 20 khung/giây, đã bỏ khoảng lặng ở mép. */
export function fingerprint(ch, rate) {
  bank ??= melBank();
  const out = {}, n = Math.trunc((PRINT + 30) * rate), re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (const side of ['head', 'tail']) {
    const y = resample(mono(ch.map((x) => (side === 'head' ? x.subarray(0, n) : x.subarray(Math.max(0, x.length - n))))), rate, 16000), T = 1 + Math.floor(y.length / 800);
    const at = (i) => y[i < 0 ? -i : i >= y.length ? 2 * y.length - 2 - i : i] ?? 0, rows = [];
    for (let f = 0; f < T; f++) {
      re.fill(0); im.fill(0);
      for (let i = 0; i < 1024; i++) re[i] = at(f * 800 - 512 + i) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / 1024));
      fft(re, im, false);
      rows.push(Float32Array.from(bank, (b) => { let s = 0; for (let k = 0; k < 513; k++) if (b[k]) s += b[k] * (re[2 * k] ** 2 + im[2 * k] ** 2); return 10 * Math.log10(s + 1e-8); }));
    }
    if (side === 'tail') rows.reverse();
    const lead = Math.max(0, rows.findIndex((r) => r.some((x) => x > -40)));
    out[side] = rows.slice(lead, lead + PRINT / HOP); out[side + 'Lead'] = lead * HOP;
  }
  return out;
}

function same(x, y) {
  const mx = x.reduce((a, b) => a + b, 0) / MELS, my = y.reduce((a, b) => a + b, 0) / MELS;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < MELS; i++) { const a = x[i] - mx, b = y[i] - my; xy += a * b; xx += a * a; yy += b * b; }
  return xy / Math.sqrt(xx * yy + 1e-6);
}

function common(a, b) { // số giây giống hệt nhau tính từ mép; 0 nếu không giống, hoặc giống gần hết (cùng một bản nhạc)
  let best = -1, d = 0;
  for (let k = -30; k <= 30; k++) {
    const x = a.slice(Math.max(0, k), Math.max(0, k) + 60), y = b.slice(Math.max(0, -k), Math.max(0, -k) + 60);
    if (x.length === 60 && y.length === 60) { const s = median(x.map((r, i) => same(r, y[i]))); if (s >= best) { best = s; d = k; } }
  }
  if (best < 0.95) return 0;
  const x = a.slice(Math.max(0, d)), y = b.slice(Math.max(0, -d)), n = Math.min(x.length, y.length), low = (r) => r.every((v) => v < -60);
  const s = Array.from({ length: n }, (_, i) => (low(x[i]) && low(y[i]) ? 1 : same(x[i], y[i])));
  if (n && s.filter((v) => v > 0.9).length / n > 0.7) return 0; // cùng một bản thu đăng ở hai video
  const bad = s.findIndex((_, i) => median(s.slice(Math.max(0, i - 2), i + 3)) < 0.9), run = ((bad < 0 ? n : bad) + Math.max(0, d)) * HOP;
  return run >= 2 && run <= 45 ? run : 0;
}

/** Đoạn đầu và đoạn cuối trùng với bài khác đã làm, tính bằng giây từ mép file. */
export function sharedEdges(mine, others) {
  const head = Math.max(0, ...others.map((o) => common(mine.head, o.head))), tail = Math.max(0, ...others.map((o) => common(mine.tail, o.tail)));
  return [head ? head + mine.headLead : 0, tail ? tail + mine.tailLead : 0];
}

// ---------------------------------------------------------------- quyết định

function splitHeard(lines, total, gap = 5) { // lời máy nghe có thể lẫn quảng cáo: tách nhóm câu ở hai đầu, cách phần còn lại một khoảng dài
  const n = lines.length, start = (k) => lines[k].words[0].start, end = (k) => lines[k].words.at(-1).end;
  let i = 0, j = n;
  for (let k = 0; k < Math.min(n - 1, 12); k++) if (end(k) < EDGE && start(k + 1) - end(k) >= gap) i = k + 1;
  for (let k = n - 1; k > Math.max(i, n - 12); k--) if (total - start(k) < EDGE && start(k) - end(k - 1) >= gap) j = k;
  return [i, j];
}

/** head/foot: có được tự cắt đầu/cuối không. shared: kết quả sharedEdges. talk: hàm isSpeech.
 *  Trả về { start, end, lines, why }. Giờ tính theo file gốc. */
export function decide({ mix: m, beat: b, voc: v, total, talk, lines, byMachine = false, head = true, foot = true, shared = [0, 0] }) {
  const n = Math.min(m.length, b.length, v.length), rev = (a) => a.slice().reverse();
  m = m.slice(0, n); b = b.slice(0, n); v = v.slice(0, n);
  let [start, end] = soundEdges(m);
  if (!head) start = 0;
  if (!(foot && total - end > 0.5)) end = total;
  const body = bodyLevel(b), on = voiceOn(v);
  const trusted = (sec, mm, vv) => { // hai bản hát lại trên cùng nền nhạc cũng có dạo đầu giống nhau: chỉ tin khi đoạn chung có tiếng người, hoặc kết thúc ở chỗ rất nhỏ tiếng
    const k = Math.trunc(sec / HOP);
    let voiced = 0, low = Infinity;
    for (let i = 0; i < Math.min(k, n); i++) voiced += vv[i];
    for (let i = Math.max(0, k - 6); i < Math.min(n, k + 7); i++) low = Math.min(low, mm[i]);
    return sec && (voiced * HOP >= 1 || low < body - 18) ? sec : 0;
  };
  const knowA = trusted(shared[0], m, on), knowB = trusted(shared[1], rev(m), rev(on));
  let why = start > 0 ? [`đầu 0:00-${fmt(start)} (khoảng lặng)`] : [], tail = end < total ? `cuối ${fmt(end)}-${fmt(total)} (khoảng lặng)` : null;
  const label = (k) => (k ? 'giống hệt bài khác bạn đã làm' : 'lời đọc, không phải bài hát');
  if (lines.length) {
    let [i, j] = byMachine ? splitHeard(lines, total) : [0, lines.length];
    if (byMachine) { // câu máy nghe được nằm trong đoạn chung thì chắc chắn là quảng cáo
      while (knowA && i < lines.length - 1 && lines[i].words.at(-1).end <= knowA + 0.5) i++;
      while (knowB && j > i + 1 && lines[j - 1].words[0].start >= total - knowB - 0.5) j--;
    }
    if (head) for (const g of new Set([i, 0])) {
      const first = lines[g].words[0].start, k = knowA < first ? knowA : 0, cut = adBefore(m, b, v, first, talk, k);
      if (cut !== null) { start = cut; lines = lines.slice(g); j -= g; why = [`đầu 0:00-${fmt(cut)} (${label(k)})`]; break; }
    }
    const size = n * HOP;
    if (foot) for (const g of new Set([j, lines.length])) {
      const first = size - lines[g - 1].words.at(-1).end, k = knowB < first ? knowB : 0, cut = adBefore(rev(m), rev(b), rev(v), first, (p, q) => talk(size - q, size - p), k);
      if (cut !== null) { end = size - cut; lines = lines.slice(0, g); tail = `cuối ${fmt(end)}-${fmt(total)} (${label(k)})`; break; }
    }
  }
  return { start, end, lines, why: tail ? [...why, tail] : why };
}

/** Đổi giờ các câu về mốc sau khi cắt; bỏ những chữ nằm ngoài phần giữ lại. */
export function shift(lines, start, length) {
  const out = [];
  for (const l of lines) {
    const words = l.words.map((w) => ({ ...w, start: w.start - start, end: w.end - start })).filter((w) => w.end > 0.02 && w.start < length - 0.02);
    for (const w of words) { w.start = Math.max(0, w.start); w.end = Math.min(length, w.end); }
    if (words.length) out.push({ ...l, words, start: words[0].start });
  }
  return out;
}
