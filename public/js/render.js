// Vẽ chữ chạy lên ảnh cố định và xuất video, tất cả trong trình duyệt.
import { resample } from './audio.js';
import { Output, Mp4OutputFormat, MovOutputFormat, BufferTarget, CanvasSource, AudioBufferSource, canEncodeAudio, canEncodeVideo } from '../vendor/mediabunny-1.66.8/mediabunny.min.mjs';

function schedule(items, duration, gap = 5, lead = 4) {
  const blocks = [];
  for (const it of items) { const b = blocks.at(-1); if (b && it.start - b.at(-1).end < gap) b.push(it); else blocks.push([it]); }
  let prev = 0;
  for (const bl of blocks) {
    const t0 = Math.max(prev, bl[0].start - lead);
    bl[0].lead = bl[0].start - t0 > 2.6;
    bl.forEach((it, k) => {
      it.slot = k % 2;
      it.show = k < 2 ? t0 : Math.min(bl[k - 2].end + 0.25, Math.max(bl[k - 2].end, it.start - 0.3));
      it.hide = Math.min(it.end + (k + 2 < bl.length ? 0.25 : 1.2), duration);
    });
    prev = Math.min(Math.max(...bl.map((i) => i.end)) + 1.25, duration);
  }
  for (let i = 0; i + 1 < blocks.length; i++) for (const it of blocks[i]) it.hide = Math.min(it.hide, Math.max(it.end, blocks[i + 1][0].show));
  return items;
}

function splitLong(words, width, max) {
  for (let n = 1; n < words.length; n++) {
    const total = width(words), target = total / n, parts = [];
    let cur = [];
    for (const w of words) {
      if (cur.length && parts.length < n - 1 && width([...cur, w]) - target > target - width(cur)) { parts.push(cur); cur = []; }
      cur.push(w);
    }
    parts.push(cur);
    if (parts.every((p) => width(p) <= max)) return parts;
  }
  return words.map((w) => [w]);
}

const join = (ws) => ws.map((w) => w.text).join(' ');

/** Nền mặc định khi không có ảnh: phòng karaoke, đèn màu hắt từ các góc. Mỗi đèn: x, y, bán kính, màu, độ sáng. */
const ROOM = { base: '#4a0d2c', lights: [[0.08, 0.02, 0.62, '255,64,112', 0.95], [0.97, 0.08, 0.55, '255,142,74', 0.9], [0.6, 1.12, 0.6, '214,44,140', 0.7], [0.08, 1.05, 0.5, '120,30,110', 0.9]] };
function plainBackground(g, W, H) {
  const pool = (x, y, r, rgb, a) => { const c = g.createRadialGradient(x * W, y * H, 0, x * W, y * H, r * Math.max(W, H)); for (let k = 0; k <= 8; k++) c.addColorStop(k / 8, `rgba(${rgb},${a * (1 - k / 8) ** 2})`); g.fillStyle = c; g.fillRect(0, 0, W, H); };
  g.fillStyle = ROOM.base; g.fillRect(0, 0, W, H);
  for (const l of ROOM.lights) pool(...l);
  // ánh đèn cầu gương: những đốm tròn mờ, vị trí cố định
  for (let k = 0; k < 34; k++) { const f = (n) => { const v = Math.sin(k * n + 1.7) * 43758.5; return v - Math.floor(v); }; g.fillStyle = `rgba(255,255,255,${0.05 + 0.1 * f(7.3)})`; g.beginPath(); g.ellipse(f(12.9) * W, f(78.2) * H * 0.62, (0.006 + 0.014 * f(3.1)) * W, (0.004 + 0.009 * f(3.1)) * W, -0.35, 0, 7); g.fill(); }
}

/** opt: width, height, font (tên font đã nạp), fontSize, color, sung, outline, dim, layout ('so-le' hoặc 'giua'), offset (ms), title, artist. */
export class Renderer {
  constructor(image, lines, duration, opt) {
    const { width: W, height: H } = opt;
    Object.assign(this, { W, H, opt });
    this.canvas = new OffscreenCanvas(W, H);
    this.g = this.canvas.getContext('2d', { alpha: false });
    this.unit = Math.min(W, H) / 1080;
    const size = this.size = Math.floor(opt.fontSize * this.unit), stroke = this.stroke = Math.max(2, Math.round(size * 0.065)), margin = W * 0.06;
    this.family = opt.font || 'Karaoke';
    this.font = `${size}px "${this.family}"`;
    this.bg = new OffscreenCanvas(W, H);
    const b = this.bg.getContext('2d');
    if (image) {
      const k = Math.max(W / image.width, H / image.height);
      b.imageSmoothingQuality = 'high';
      b.drawImage(image, (W - image.width * k) / 2, (H - image.height * k) / 2, image.width * k, image.height * k);
      b.fillStyle = `rgba(0,0,0,${opt.dim})`; b.fillRect(0, 0, W, H);
    } else plainBackground(b, W, H);
    // đo chữ ở một khung riêng: khung vẽ còn đổi cỡ chữ khi vẽ tên bài
    const ruler = new OffscreenCanvas(1, 1).getContext('2d');
    ruler.font = this.font;
    const len = this.len = (s) => ruler.measureText(s).width;
    const items = lines.flatMap((l) => splitLong(l.words, (ws) => len(join(ws)) + 2 * stroke, W - 2 * margin)).map((words) => ({ words, text: join(words), start: words[0].start, end: words.at(-1).end }));
    this.items = schedule(items, duration);
    const base2 = H - H * (W > H ? 0.1 : 0.2), row = size * 1.62;
    this.items.forEach((it, i) => {
      const solo = opt.layout === 'giua' || it.slot === 0 && !this.items.slice(Math.max(0, i - 2), i + 3).some((o) => o.slot === 1 && o.show < it.hide && o.hide > it.show);
      const w = len(it.text);
      it.x = solo ? (W - w) / 2 : it.slot === 0 ? margin + stroke : W - margin - stroke - w;
      it.y = it.slot === 0 ? base2 - row : base2;
      it.ts = []; it.xs = [];
      let done = '';
      it.words.forEach((q, j) => {
        const a = len(done); done += q.text; const e = len(done); done += ' ';
        it.ts.push(q.start, Math.max(q.end, q.start + 0.01)); it.xs.push(a - (j ? 0 : stroke), e + (j + 1 === it.words.length ? stroke : 0));
      });
    });
    const first = this.items[0]?.show ?? duration;
    this.titleEnd = (opt.title || opt.artist) && first >= 1.5 ? Math.max(1, Math.min(first - 0.3, 8)) : 0;
    this.cache = new Map();
  }
  sprite(it) { // hai ảnh chữ: chưa hát và đã hát
    let s = this.cache.get(it);
    if (s) return s;
    const { opt } = this, pad = this.stroke * 3 + 6, w = Math.ceil(this.len(it.text)) + 2 * pad, h = Math.ceil(this.size * 1.75);
    s = [opt.color, opt.sung].map((fill) => {
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
      Object.assign(g, { font: this.font, lineJoin: 'round', lineWidth: this.stroke * 2, strokeStyle: opt.outline, fillStyle: fill });
      g.shadowColor = 'rgba(0,0,0,.75)'; g.shadowBlur = this.stroke * 2; g.shadowOffsetY = this.stroke * 0.6;
      g.strokeText(it.text, pad, this.size * 1.25);
      g.shadowColor = 'transparent';
      g.fillText(it.text, pad, this.size * 1.25);
      return c;
    });
    s.pad = pad;
    this.cache.set(it, s);
    if (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value);
    return s;
  }
  wipe(it, t) {
    const { ts, xs } = it;
    if (t < ts[0]) return -1e9;
    for (let i = 1; i < ts.length; i++) if (t < ts[i]) return xs[i - 1] + (xs[i] - xs[i - 1]) * Math.max(0, t - ts[i - 1]) / Math.max(1e-6, ts[i] - ts[i - 1]);
    return 1e9;
  }
  draw(t) {
    const { g, W, H, opt } = this;
    t -= (opt.offset || 0) / 1000;
    g.globalAlpha = 1;
    g.drawImage(this.bg, 0, 0);
    if (t < this.titleEnd) {
      g.globalAlpha = Math.max(0, Math.min(1, t / 0.6, (this.titleEnd - t) / 0.5));
      g.textAlign = 'center'; g.lineJoin = 'round'; g.strokeStyle = opt.outline;
      let y = H * 0.42;
      for (const [text, k, color] of [[opt.title, 1.5, opt.sung], [opt.artist, 0.72, opt.color]]) {
        if (!text) continue;
        let size = this.size * k;
        do g.font = `${size}px "${this.family}"`; while (g.measureText(text).width > W * 0.88 && (size *= 0.93) > 12);
        g.lineWidth = Math.max(2, size * 0.05) * 2; g.fillStyle = color;
        g.strokeText(text, W / 2, y); g.fillText(text, W / 2, y);
        y += size * 1.15;
      }
      g.textAlign = 'left';
    }
    for (const it of this.items) {
      if (t < it.show || t >= it.hide) continue;
      g.globalAlpha = Math.max(0, Math.min(1, (t - it.show) / 0.2 + 0.05, (it.hide - t) / 0.2));
      const [off, on] = this.sprite(it), pad = this.sprite(it).pad, x = it.x - pad, y = it.y - this.size * 1.25;
      const cut = Math.max(0, Math.min(off.width, this.wipe(it, t) + pad));
      if (cut < off.width) g.drawImage(off, cut, 0, off.width - cut, off.height, x + cut, y, off.width - cut, off.height);
      if (cut > 0) g.drawImage(on, 0, 0, cut, on.height, x, y, cut, on.height);
      const left = it.start - t;
      if (it.lead && left > 0 && left <= 3) {
        const r = 13 * this.unit;
        for (let i = 0; i < Math.ceil(left); i++) for (const [q, c] of [[r, opt.outline], [r * 0.72, opt.sung]]) { g.beginPath(); g.arc(it.x + r + i * r * 3.4, y - r * 0.4, q, 0, 7); g.fillStyle = c; g.fill(); }
      }
    }
    g.globalAlpha = 1;
  }
}

/** format 'mp4': tiếng AAC 320 kbps. 'mov': tiếng 24-bit không nén. Âm thanh chỉ nén đúng một lần ở đây.
 *  stop(): trả về true thì dừng giữa chừng. */
export async function exportVideo(renderer, audio, rate, { fps = 30, format = 'mp4', stop, progress }) {
  const { W, H, canvas } = renderer, bitrate = Math.min(W * H * 4, 24e6), lossless = format === 'mov';
  if (!lossless && rate > 48000) { audio = audio.map((x) => resample(x, rate, 48000)); rate = 48000; }
  if (!lossless && !(await canEncodeAudio('aac', { bitrate: 320000, numberOfChannels: 2, sampleRate: rate }))) {
    const { registerAacEncoder } = await import('../vendor/mediabunny-1.66.8/mediabunny-aac-encoder.min.mjs'); // Firefox, Linux
    registerAacEncoder();
  }
  const codec = (await canEncodeVideo('avc', { width: W, height: H, bitrate })) ? 'avc' : (await canEncodeVideo('vp9', { width: W, height: H, bitrate })) ? 'vp9' : null;
  if (!codec) throw new Error('Trình duyệt này không nén được video. Hãy dùng Chrome, Edge hoặc Safari mới.');
  const kind = lossless ? new MovOutputFormat({ fastStart: 'in-memory' }) : new Mp4OutputFormat({ fastStart: 'in-memory' });
  const out = new Output({ format: kind, target: new BufferTarget() });
  const video = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 4 }), sound = new AudioBufferSource(lossless ? { codec: 'pcm-s24' } : { codec: 'aac', bitrate: 320000 });
  out.addVideoTrack(video, { frameRate: fps });
  out.addAudioTrack(sound);
  await out.start();
  const n = audio[0].length, total = Math.ceil(n / rate * fps), part = rate * 5;
  for (let i = 0, at = 0; i < total; i++) {
    if (i / fps * rate >= at && at < n) {
      const len = Math.min(part, n - at), buf = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: rate });
      audio.forEach((x, c) => buf.copyToChannel(x.subarray(at, at + len), c));
      await sound.add(buf);
      at += len;
    }
    if (stop?.()) { await out.cancel(); throw new DOMException('Đã dừng.', 'AbortError'); }
    renderer.draw(i / fps);
    await video.add(i / fps, 1 / fps);
    if (i % fps === 0) progress(i / total);
  }
  await out.finalize();
  return { blob: new Blob([out.target.buffer], { type: lossless ? 'video/quicktime' : 'video/mp4' }), codec, ext: lossless ? '.mov' : '.mp4' };
}
