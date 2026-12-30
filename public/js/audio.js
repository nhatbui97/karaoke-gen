// Tính toán trên âm thanh: đổi tần số, phổ, tách beat. Không phụ thuộc trình duyệt nên chạy thử được bằng Node.
export const CHUNK = 352800, N_FFT = 2048, HOP = 441, BINS = 1025, FRAMES = 801;
export const SR16 = 16000, STRIDE = 320, FRAME = 0.02;

// ---------------------------------------------------------------- âm thanh

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function bessel0(x) {
  let s = 1, t = 1;
  for (let k = 1; k < 60; k++) { t *= (x / (2 * k)) ** 2; s += t; if (t < 1e-14 * s) break; }
  return s;
}

/** Đổi tần số lấy mẫu bằng bộ lọc dài, giữ trọn dải tần tới sát 20 kHz. */
export function resample(x, src, dst) {
  if (src === dst) return x;
  const g = gcd(src, dst), up = dst / g, down = src / g, m = Math.max(up, down);
  const half = 48 * m, len = 2 * half + 1, fc = 0.965 / m, h = new Float64Array(len), d = bessel0(10);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const t = i - half, r = t / half;
    h[i] = (t === 0 ? fc : Math.sin(Math.PI * fc * t) / (Math.PI * t)) * bessel0(10 * Math.sqrt(1 - r * r)) / d;
    sum += h[i];
  }
  // sắp hệ số theo pha để vòng trong chạy liền mạch
  const taps = Math.ceil(len / up), bank = new Float32Array(up * taps);
  for (let p = 0; p < up; p++) for (let k = 0; k < taps; k++) if (p + k * up < len) bank[p * taps + k] = h[p + k * up] * up / sum;
  const n = Math.ceil(x.length * up / down), y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i * down + half, p = pos % up, base = (pos - p) / up;
    let a = 0;
    const k1 = Math.min(taps, base + 1), o = p * taps;
    for (let k = Math.max(0, base - x.length + 1); k < k1; k++) a += bank[o + k] * x[base - k];
    y[i] = a;
  }
  return y;
}

const COS = new Float64Array(N_FFT / 2), SIN = new Float64Array(N_FFT / 2), REV = new Uint16Array(N_FFT), WIN = new Float32Array(N_FFT);
for (let i = 0; i < N_FFT / 2; i++) { COS[i] = Math.cos(2 * Math.PI * i / N_FFT); SIN[i] = Math.sin(2 * Math.PI * i / N_FFT); }
for (let i = 0, b = Math.log2(N_FFT); i < N_FFT; i++) { let r = 0; for (let k = 0; k < b; k++) r |= ((i >> k) & 1) << (b - 1 - k); REV[i] = r; WIN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT); }

/** FFT 2048 điểm tại chỗ. Chiều ngược chưa chia cho 2048. */
export function fft(re, im, inv) {
  for (let i = 0; i < N_FFT; i++) { const j = REV[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let size = 2; size <= N_FFT; size <<= 1) {
    const half = size >> 1, step = N_FFT / size;
    for (let i = 0; i < N_FFT; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
      const c = COS[k], s = inv ? SIN[k] : -SIN[k], a = i + j, b = a + half;
      const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
}

/** Hai kênh 8 giây -> phổ [1,4,1025,801]: trái thực, trái ảo, phải thực, phải ảo. */
export function stft(L, R) {
  const out = new Float32Array(4 * BINS * FRAMES), re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  const P = BINS * FRAMES, n = L.length, at = (i) => (i < 0 ? -i : i >= n ? 2 * n - 2 - i : i);
  for (let f = 0; f < FRAMES; f++) {
    for (let i = 0, s = f * HOP - N_FFT / 2; i < N_FFT; i++, s++) { const j = at(s); re[i] = L[j] * WIN[i]; im[i] = R[j] * WIN[i]; }
    fft(re, im, false);
    for (let k = 0; k < BINS; k++) {
      const q = (N_FFT - k) % N_FFT, o = k * FRAMES + f;
      out[o] = (re[k] + re[q]) / 2; out[P + o] = (im[k] - im[q]) / 2;
      out[2 * P + o] = (im[k] + im[q]) / 2; out[3 * P + o] = (re[q] - re[k]) / 2;
    }
  }
  return out;
}

export function istft(S) {
  const P = BINS * FRAMES, n = CHUNK, pad = N_FFT / 2, L = new Float32Array(n + 2 * pad), R = new Float32Array(n + 2 * pad), W = new Float32Array(n + 2 * pad);
  const re = new Float64Array(N_FFT), im = new Float64Array(N_FFT);
  for (let f = 0; f < FRAMES; f++) {
    for (let k = 0; k < BINS; k++) {
      const o = k * FRAMES + f, edge = k === 0 || k === BINS - 1;
      const lr = S[o], li = edge ? 0 : S[P + o], rr = S[2 * P + o], ri = edge ? 0 : S[3 * P + o];
      re[k] = lr - ri; im[k] = li + rr;
      if (!edge) { re[N_FFT - k] = lr + ri; im[N_FFT - k] = rr - li; }
    }
    fft(re, im, true);
    for (let i = 0, s = f * HOP; i < N_FFT; i++, s++) { const w = WIN[i]; L[s] += re[i] * w / N_FFT; R[s] += im[i] * w / N_FFT; W[s] += w * w; }
  }
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { const w = W[i + pad] || 1; l[i] = L[i + pad] / w; r[i] = R[i + pad] / w; }
  return [l, r];
}

/** run(phổ) -> phổ giọng hát. Các khúc gối nhau một nửa, trộn bằng cửa sổ Hann. */
export async function separate44(ch, run, progress, overlap = 2) {
  const n = ch[0].length, step = CHUNK / overlap, pad = CHUNK - step, reflect = n > pad;
  const full = n + 2 * pad, count = Math.max(1, Math.ceil((full - CHUNK) / step) + 1), size = (count - 1) * step + CHUNK;
  const pick = (x, i) => { i -= pad; if (i < 0) return reflect ? x[-i] : 0; if (i >= n) { const j = 2 * n - 2 - i; return reflect && i < n + pad ? x[j] : 0; } return x[i]; };
  const win = new Float32Array(CHUNK);
  for (let i = 0; i < CHUNK; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / CHUNK) + 1e-4;
  const out = [new Float32Array(size), new Float32Array(size)], weight = new Float32Array(size);
  const a = new Float32Array(CHUNK), b = new Float32Array(CHUNK);
  for (let c = 0; c < count; c++) {
    const at = c * step;
    let peak = 0;
    for (let i = 0; i < CHUNK; i++) { a[i] = pick(ch[0], at + i); b[i] = pick(ch[1], at + i); peak = Math.max(peak, Math.abs(a[i]), Math.abs(b[i])); }
    if (peak > 1e-5) {
      const [l, r] = istft(await run(stft(a, b)));
      for (let i = 0; i < CHUNK; i++) { out[0][at + i] += l[i] * win[i]; out[1][at + i] += r[i] * win[i]; }
    }
    for (let i = 0; i < CHUNK; i++) weight[at + i] += win[i];
    progress?.(c + 1, count);
  }
  return out.map((x) => { const y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = x[i + pad] / weight[i + pad]; return y; });
}

export function percentile(a, p) {
  const s = Float64Array.from(a).sort(), k = (s.length - 1) * p / 100, i = Math.floor(k);
  return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (k - i);
}

export function boxSame(a, w) { // như np.convolve(a, ones(w), "same")
  const h = (w - 1) / 2, n = a.length, y = new Float64Array(n);
  let s = 0;
  for (let i = 0; i < Math.min(h, n); i++) s += a[i];
  for (let i = 0; i < n; i++) { if (i + h < n) s += a[i + h]; if (i - h - 1 >= 0) s -= a[i - h - 1]; y[i] = s; }
  return y;
}

/** Bằng 0 ở những đoạn không ai hát, để dạo đầu và gian tấu giữ nguyên bản gốc. */
export function voiceGate(v, rate) {
  const hop = Math.trunc(rate * 0.02), n = Math.floor(v[0].length / hop), out = new Float32Array(v[0].length).fill(1);
  if (n < 10) return out;
  const rms = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = i * hop; k < (i + 1) * hop; k++) s += v[0][k] ** 2 + v[1][k] ** 2; rms[i] = Math.sqrt(s / 2 / hop); }
  const lim = Math.max(percentile(rms, 95) * 10 ** (-42 / 20), 1e-4);
  const on = boxSame(rms.map((r) => (r > lim ? 1 : 0)), 61).map((x) => (x > 0.5 ? 1 : 0));
  const soft = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = -5; k <= 5; k++) s += on[Math.min(n - 1, Math.max(0, i + k))]; soft[i] = s / 11; }
  for (let i = 0; i < out.length; i++) {
    const p = i / hop - 0.5, k = Math.floor(p);
    out[i] = k < 0 ? soft[0] : k >= n - 1 ? soft[n - 1] : soft[k] + (soft[k + 1] - soft[k]) * (p - k);
  }
  return out;
}

/** Giọng hát ở tần số gốc, đã tắt hẳn ở những đoạn không ai hát. */
export async function extractVocals(orig, rate, run, progress) {
  const n = orig[0].length;
  let v = await separate44(orig.map((x) => resample(x, rate, 44100)), run, progress);
  v = v.map((x) => { const y = resample(x, 44100, rate); if (y.length === n) return y; const z = new Float32Array(n); z.set(y.subarray(0, n)); return z; });
  const g = voiceGate(v, rate);
  for (const x of v) for (let i = 0; i < n; i++) x[i] *= g[i];
  return v;
}

/** Beat = bản gốc trừ giọng hát, nên giữ trọn chất lượng và tần số của bản gốc. */
export function makeBeat(orig, vocals) {
  let peak = 1;
  const beat = orig.map((x, c) => { const v = vocals[c], y = new Float32Array(x.length); for (let i = 0; i < y.length; i++) { y[i] = x[i] - v[i]; const a = Math.abs(y[i]); if (a > peak) peak = a; } return y; });
  if (peak > 1) for (const y of beat) for (let i = 0; i < y.length; i++) y[i] /= peak;
  return beat;
}

export function mono(ch) {
  const y = new Float32Array(ch[0].length);
  for (const x of ch) for (let i = 0; i < y.length; i++) y[i] += x[i] / ch.length;
  return y;
}

/** Cộng giọng hát vào beat với âm lượng k (giọng dẫn). */
export function addGuide(beat, vocals, k) {
  if (!(k > 0)) return beat;
  let peak = 1;
  const out = beat.map((x, c) => { const y = x.slice(), v = vocals[c], n = Math.min(y.length, v.length); for (let i = 0; i < n; i++) y[i] += v[i] * k; for (const a of y) if (Math.abs(a) > peak) peak = Math.abs(a); return y; });
  if (peak > 1) for (const y of out) for (let i = 0; i < y.length; i++) y[i] /= peak;
  return out;
}

/** Cắt lấy [start, end] giây, làm mềm hai mép nếu có cắt thật. */
export function crop(ch, rate, start, end, fade = true) {
  return ch.map((x) => {
    const n = x.length, a = Math.max(0, Math.round(start * rate)), b = Math.min(n, Math.round(end * rate)), y = x.slice(a, b);
    if (fade && a > 0) { const k = Math.min(Math.floor(0.01 * rate), y.length); for (let i = 0; i < k; i++) y[i] *= i / (k - 1); }
    if (fade && b < n) { const k = Math.min(Math.floor(0.4 * rate), y.length); for (let i = 0; i < k; i++) y[y.length - k + i] *= 1 - i / (k - 1); }
    return y;
  });
}

export function wav24(ch, rate) {
  const n = ch[0].length, b = new DataView(new ArrayBuffer(44 + n * 6)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + n * 6, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 2, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 6, true); b.setUint16(32, 6, true); b.setUint16(34, 24, true); s(36, 'data'); b.setUint32(40, n * 6, true);
  for (let i = 0, o = 44; i < n; i++) for (const c of ch) { const x = Math.round(Math.max(-1, Math.min(1, c[i])) * 8388607); b.setUint16(o, x & 0xffff, true); b.setInt8(o + 2, x >> 16); o += 3; }
  return b.buffer;
}
