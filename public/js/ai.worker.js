// Chạy model trên máy người dùng (GPU qua WebGPU). Mỗi việc dùng một worker riêng, xong thì đóng để trả lại bộ nhớ.
import * as ort from '../vendor/onnxruntime-web-1.31.1/ort.webgpu.bundle.min.mjs';
import { extractVocals, resample, mono, STRIDE, SR16 } from './audio.js';
import { level, fingerprint } from './trim.js';
import { MODELS, MODEL_CACHE } from './config.js';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('../vendor/onnxruntime-web-1.31.1/', import.meta.url).href;

let local = null;  // địa chỉ chứa model tự đặt (?models=...), dùng khi phát triển
let folder = null; // thư mục “Model” trên máy, hoặc null nếu để trình duyệt giữ
const say = (text, part) => postMessage({ type: 'progress', text, part });

const fileOf = (m) => m.url.split('/').pop();

/** Model nằm trong trình duyệt (Cache Storage). */
const inBrowser = {
  async get(m) { return (await (await caches.open(MODEL_CACHE)).match(m.url)) ?? null; },
  async put(m, stream) { await (await caches.open(MODEL_CACHE)).put(m.url, new Response(stream)); },
  async drop(m) { await (await caches.open(MODEL_CACHE)).delete(m.url); },
};
/** Model là file thường trong thư mục người dùng chọn. Ghi xong trọn vẹn thì file mới hiện ra với tên thật. */
const inFolder = (dir) => ({
  async get(m) { try { const f = await (await dir.getFileHandle(fileOf(m))).getFile(); return f.size ? f : null; } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } },
  async put(m, stream) { await stream.pipeTo(await (await dir.getFileHandle(fileOf(m), { create: true })).createWritable()); },
  async drop(m) { await dir.removeEntry(fileOf(m)).catch(() => {}); },
});

async function bytes(key) {
  const m = MODELS[key];
  if (local) return new Uint8Array(await (await fetch(local + fileOf(m))).arrayBuffer());
  const store = folder ? inFolder(folder) : inBrowser;
  let hit = await store.get(m), moved = false;
  if (!hit) {
    const old = folder ? await inBrowser.get(m).catch(() => null) : null; // đã tải vào trình duyệt từ trước: chuyển sang thư mục
    let stream = old?.body, verb = 'Đang chuyển';
    moved = !!old;
    if (!old) {
      verb = 'Đang tải';
      const res = await fetch(m.url).catch(() => { throw new Error(`Không tải được ${m.name}. Hãy kiểm tra mạng rồi thử lại.`); });
      if (!res.ok) throw new Error(`Không tải được ${m.name} (lỗi ${res.status}).`);
      stream = res.body;
    }
    let got = 0, shown = 0;
    const count = new TransformStream({ transform(c, ctl) {
      got += c.byteLength;
      if (got - shown > 4e6) { shown = got; say(`${verb} ${m.name}: ${(got / 1e6).toFixed(0)}/${(m.size / 1e6).toFixed(0)} MB (chỉ lần đầu)`, got / m.size); }
      ctl.enqueue(c);
    } });
    try { await store.put(m, stream.pipeThrough(count)); } catch (e) {
      await store.drop(m).catch(() => {});
      if (e.name === 'QuotaExceededError') throw new Error(folder ? 'Ổ đĩa chứa thư mục đã đầy. Model cần khoảng 2 GB trống.' : 'Trình duyệt không đủ chỗ lưu model (cần khoảng 2 GB trống).');
      if (e.name === 'NotAllowedError' || e.name === 'NotFoundError') throw new Error('Không ghi được model vào thư mục đã chọn. Hãy chọn lại thư mục ở đầu trang.');
      throw new Error(`Tải ${m.name} bị gián đoạn. Hãy thử lại.`);
    }
    hit = await store.get(m);
  }
  say(`Đang kiểm tra ${m.name}`, null);
  const buf = await hit.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== m.sha) { await store.drop(m); throw new Error(`File ${m.name} bị hỏng nên đã xoá. Hãy thử lại để tải bản mới.`); }
  if (moved) await inBrowser.drop(m);
  return new Uint8Array(buf);
}

async function open(key, backend) {
  const t0 = performance.now(), data = await bytes(key), t1 = performance.now();
  say(`Đang nạp ${MODELS[key].name} vào GPU`, null);
  const session = await ort.InferenceSession.create(data, { executionProviders: [backend] });
  return { session, fetchMs: t1 - t0, loadMs: performance.now() - t1 };
}

async function run(session, name, data, dims) {
  const out = await session.run({ [name]: new ort.Tensor('float32', data, dims) });
  const t = out[session.outputNames[0]], copy = Float32Array.from(t.data);
  t.dispose();
  return { data: copy, dims: t.dims };
}

const jobs = {
  /** Tách giọng hát, kèm những số liệu cần cho việc cắt đầu cuối. */
  async separate({ channels, rate, backend }) {
    const m = await open('separator', backend), t = performance.now();
    let first = 0;
    const vocals = await extractVocals(channels, rate, async (spec) => {
      const t1 = performance.now(), o = await run(m.session, 'mix_spec', spec, [1, 4, 1025, 801]);
      first ||= performance.now() - t1;
      return o.data;
    }, (i, n) => {
      const left = i > 1 ? ((performance.now() - t - first) / (i - 1)) * (n - i) / 1000 : 0;
      say(`Đang tách beat${left > 2 ? `, còn khoảng ${Math.ceil(left)} giây` : ''}`, i / n);
    });
    const ms = performance.now() - t;
    await m.session.release();
    const beat = channels.map((x, c) => { const y = x.slice(), v = vocals[c]; for (let i = 0; i < y.length; i++) y[i] -= v[i]; return y; });
    const levels = { mix: level(channels, rate), beat: level(beat, rate), voc: level(vocals, rate) };
    const x16 = Float32Array.from(resample(mono(vocals), rate, SR16));
    return { vocals, x16, levels, print: fingerprint(channels, rate), time: { ms, fetchMs: m.fetchMs, loadMs: m.loadMs } };
  },
  /** Nghe giọng hát: xác suất từng ký tự, 50 khung mỗi giây. */
  async hear({ x16: x, backend }) {
    let loud = 0;
    for (const v of x) loud = Math.max(loud, Math.abs(v));
    if (loud < 1e-4) throw new Error('Không thấy giọng hát trong bài này.');
    const vocab = Object.fromEntries(Object.entries(JSON.parse(new TextDecoder().decode(await bytes('vocab')))).map(([k, v]) => [k.normalize('NFC'), v]));
    const m = await open('aligner', backend), t = performance.now(), total = Math.max(1, Math.floor(x.length / STRIDE)), step = 1300, ctx = 100;
    let lp = null, V = 0;
    for (let a = 0; a < total; a += step) {
      const b = Math.min(a + step, total), i0 = Math.max(0, a - ctx), i1 = Math.min(total, b + ctx), seg = new Float32Array(Math.max(400, (i1 - i0) * STRIDE + 80));
      seg.set(x.subarray(i0 * STRIDE, Math.min(x.length, i0 * STRIDE + seg.length)));
      const o = await run(m.session, 'input_values', seg, [1, seg.length]);
      V = o.dims[2]; lp ||= new Float32Array(total * V).fill(-20);
      lp.set(o.data.subarray((a - i0) * V, Math.min(o.data.length, (b - i0) * V)), a * V);
      say('Đang nghe giọng hát', b / total);
    }
    await m.session.release();
    return { lp, V, vocab, time: { ms: performance.now() - t, fetchMs: m.fetchMs, loadMs: m.loadMs } };
  },
};

onmessage = async ({ data }) => {
  try { ({ local, folder } = data); const result = await jobs[data.job](data), move = [...(result.vocals ?? []), result.x16, result.lp].filter(Boolean).map((a) => a.buffer); postMessage({ type: 'done', result }, move); }
  catch (e) { console.error(e); postMessage({ type: 'error', text: e.message || String(e) }); }
};
