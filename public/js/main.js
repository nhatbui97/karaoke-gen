// Điều khiển trang: nhận bài, tìm lời, chạy các bước, hiện kết quả. Không có phần nào chạy trên máy chủ.
import { makeBeat, addGuide, crop, wav24, resample } from './audio.js';
import { parse, isTimed, lineText, toLrc, tagOffset } from './lyrics.js';
import { parseTime, fmt } from './trim.js';
import { search, guessNames } from './find.js';
import { grade } from './arrange.js';
import { Renderer, exportVideo } from './render.js';
import { connect, videoId, HelperOff, ping, launch, downloads as helperLinks } from './helper.js';
import { REPO } from './repo.js';
import * as store from './store.js';
import * as folder from './folder.js';
import { MODELS, MODEL_CACHE, MAX_MINUTES } from './config.js';
import { Input, ALL_FORMATS, BlobSource } from '../vendor/mediabunny-1.66.8/mediabunny.min.mjs';

const $ = (id) => document.getElementById(id);
// ?backend=wasm và ?models=/thu-muc/ chỉ dùng khi chạy thử trên máy
const query = new URLSearchParams(['localhost', '127.0.0.1'].includes(location.hostname) ? location.search : '');
const backend = query.get('backend') || 'webgpu', local = query.get('models');
let song = null;        // { key, blob, ext, name, vid, rate, channels, duration, peaks, auto: {start,end}, title, artist }
let split = null;       // kết quả tách của bài đang mở: { key, vocals, x16, levels, print, lp?, V?, vocab? }
let image = null;       // { bitmap, blob, own }
let versions = [], filled = null; // các bản lời tìm được; lời do máy tự điền
let helper = null, busy = null, ownFont = null;

// ---------------------------------------------------------------- trạng thái

function say(text, part = null) {
  const s = $('status');
  if (s.textContent !== text) { s.textContent = text; s.dataset.text = text; }
  s.style.setProperty('--part', part ?? 0);
  if (part === null) $('bar').removeAttribute('value'); else $('bar').value = part;
}
const phase = (n) => [...$('phases').children].forEach((li, i) => { li.className = i < n ? 'done' : i === n ? 'on' : ''; });
const fail = (e) => { if (e.name !== 'AbortError') { console.error(e); $('error').textContent = e.message; } };

const lock4 = (on) => { for (const id of ['go', 'again', 'find', 'getLink', 'other', 'back']) $(id).disabled = on; document.body.classList.toggle('busy', on); };

/** Chạy một việc dài: khoá nút, hiện tiến độ, cho dừng giữa chừng. */
async function working(text, act) {
  if (busy) return;
  busy = { stopped: false, worker: null, reject: null };
  $('error').textContent = ''; $('running').hidden = false; lock4(true);
  $('video').pause(); $('beat').pause(); $('phases').hidden = true;
  say(text);
  let lock;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* máy không cho giữ màn hình sáng */ }
  try { await act(); } catch (e) { fail(e); } finally {
    busy = null; lock?.release?.();
    $('running').hidden = true; lock4(false);
  }
}
const alive = () => { if (busy?.stopped) throw new DOMException('Đã dừng.', 'AbortError'); };
$('stop').onclick = () => { if (!busy) return; busy.stopped = true; busy.worker?.terminate(); busy.reject?.(new DOMException('Đã dừng.', 'AbortError')); };

function work(file, data, transfer = []) {
  alive();
  return new Promise((ok, no) => {
    const w = new Worker(new URL(file, import.meta.url), { type: 'module' }), end = (f, v) => { w.terminate(); if (busy) busy.worker = busy.reject = null; f(v); };
    if (busy) { busy.worker = w; busy.reject = no; }
    w.onmessage = ({ data: m }) => { if (m.type === 'progress') say(m.text, m.part); else if (m.type === 'done') end(ok, m.result); else end(no, new Error(m.text)); };
    w.onerror = (e) => end(no, new Error(e.message || 'Phần tính toán bị dừng, có thể do thiếu bộ nhớ. Hãy đóng bớt tab rồi thử lại.'));
    w.postMessage(data, transfer);
  });
}
const ai = async (job, data) => work('./ai.worker.js', { job, backend, local, folder: await folder.sub('models'), ...data });
const brain = (data) => work('./brain.worker.js', data);

async function gpu() {
  const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return a ? { ok: true, name: [a.info?.vendor, a.info?.architecture, a.info?.description].filter(Boolean).join(' ') || 'không rõ tên' } : { ok: false, name: 'không có' };
}

// ---------------------------------------------------------------- bài hát

async function decode(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  let track, tags = {};
  try { track = await input.getPrimaryAudioTrack(); } catch { throw new Error('Không đọc được file này. Hãy dùng FLAC, WAV, MP3 hoặc M4A.'); }
  if (!track) throw new Error('File này không có âm thanh.');
  const length = await track.computeDuration();
  if (length > MAX_MINUTES * 60) throw new Error(`Bài dài hơn ${MAX_MINUTES} phút. Hãy chọn file chỉ có một bài hát.`);
  try { tags = await input.getMetadataTags(); } catch { /* file không có thông tin kèm theo */ }
  const bytes = await blob.arrayBuffer(), key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  let buf;
  try { buf = await new OfflineAudioContext(2, 1, track.sampleRate).decodeAudioData(bytes); } catch { throw new Error('Trình duyệt không giải mã được file này. Hãy đổi sang FLAC, WAV hoặc MP3.'); }
  return { key, tags, rate: buf.sampleRate, channels: [0, 1].map((c) => buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)).slice()) };
}

function peaksOf(channels, n = 1200) {
  const len = channels[0].length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) for (let k = Math.floor(i * len / n), b = Math.max(k + 1, Math.floor((i + 1) * len / n)); k < b; k++) out[i] = Math.max(out[i], Math.abs(channels[0][k]), Math.abs(channels[1][k]));
  return out;
}

const fill = (id, value, old) => { const el = $(id); if (value && (!el.value.trim() || el.value === old)) el.value = value; };

const EXT = { 'audio/flac': '.flac', 'audio/x-flac': '.flac', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/ogg': '.ogg', 'audio/webm': '.webm', 'video/webm': '.webm', 'video/mp4': '.mp4', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const extOf = (blob, other) => (blob.name?.match(/\.[A-Za-z0-9]{2,5}$/)?.[0] ?? EXT[blob.type.split(';')[0]] ?? other).toLowerCase();

async function openSong(blob, { name, vid = null, title, artist, cover, own }) {
  say('Đang đọc bài hát');
  const d = await decode(blob), tagCover = d.tags.images?.[0];
  alive();
  const [gTitle, gArtist] = title ? [title, artist] : d.tags.title ? [d.tags.title, d.tags.artist || ''] : guessNames(name.replace(/_+/g, ' '), d.tags.artist || '');
  fill('title', gTitle, song?.title); fill('artist', gArtist, song?.artist);
  if ($('words').value && $('words').value === filled) $('words').value = '';
  song = { ...d, blob, ext: extOf(blob, '.audio'), name, vid, title: gTitle, artist: gArtist, duration: d.channels[0].length / d.rate, peaks: peaksOf(d.channels), auto: {} };
  split = null; versions = []; filled = null;
  $('start').value = $('end').value = ''; $('picker').hidden = true; $('findNote').textContent = '';
  if (!image?.own || own !== undefined) { // own có giá trị khi mở lại bài cũ: dùng đúng ảnh của bài đó
     const c = cover ?? (tagCover && new Blob([tagCover.data], { type: tagCover.mimeType })), bitmap = c && await readImage(c, !!vid && !own).catch(() => null); image = bitmap ? { bitmap, blob: c, own: !!own } : null;
  }
  $('imageNote').textContent = image?.own ? 'Đang dùng ảnh bạn chọn.' : image ? `Đang dùng ảnh bìa của ${vid ? 'video' : 'file nhạc'}. Chọn file khác để thay.` : 'Bài này không có ảnh bìa nên đang dùng nền đèn màu.';
  showCover(); closeResult(); drawWave(); preview(); view('editing'); badges();
}

$('song').onchange = () => { if ($('song').files[0]) takeFile($('song').files[0]); };
const takeFile = (f) => working('Đang đọc bài hát', async () => { $('link').value = ''; await openSong(f, { name: f.name.replace(/\.[^.]+$/, '') }); });

/** Hai trạng thái của trang: đang chọn bài, hoặc đang chỉnh bài. */
function view(name) {
  if (!document.body.classList.contains(name)) scrollTo({ top: 0 });
  document.body.classList.remove('choosing', 'editing'); document.body.classList.add(name);
  $('back').hidden = name === 'editing' || !song;
}
$('other').onclick = () => { $('error').textContent = ''; $('song').value = ''; showScreen(false); view('choosing'); };
$('back').onclick = () => { $('error').textContent = ''; view('editing'); if (!$('result').hidden) showScreen(true); };
function showCover() { const c = $('cover'); if (c.src) URL.revokeObjectURL(c.src); c.hidden = !image; if (image) c.src = URL.createObjectURL(image.blob); }

// thả file vào bất cứ đâu trên trang
let over = 0;
const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
addEventListener('dragenter', (e) => { if (hasFile(e)) { over++; document.body.classList.add('over'); } });
addEventListener('dragleave', (e) => { if (hasFile(e) && --over <= 0) { over = 0; document.body.classList.remove('over'); } });
addEventListener('dragover', (e) => { if (hasFile(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFile(e)) return;
  e.preventDefault(); over = 0; document.body.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (!f || busy || $('where').open || $('welcome').open) return;
  if (f.type.startsWith('image/')) takeImage(f); else takeFile(f);
});

// ---------------------------------------------------------------- YouTube, qua trợ lý trên máy

let watcher = null;
/** Chưa cài trợ lý: chỉ cách cài, rồi chờ. Trợ lý vừa chạy là tự làm tiếp việc đang dở. */
async function showInstall(retry) {
  const links = await helperLinks(REPO), mac = /Macintosh/.test(navigator.userAgent);
  $('helperGet').replaceChildren(...links.map((l, i) => Object.assign(document.createElement('a'), { className: `button ${i ? '' : 'blue'}`, href: l.url, textContent: l.label })));
  const steps = !links.length ? ['Trang này chưa có bản tải Trợ lý. Chủ trang cần đẩy mã nguồn lên GitHub để bản Mac và Windows được tạo tự động (xem README).']
    : mac ? ['Mở file vừa tải, kéo Trợ lý Karaoke vào thư mục Applications (Ứng dụng).', 'Mở Trợ lý Karaoke từ Applications một lần. Nếu macOS chặn: vào Cài đặt hệ thống, mục Quyền riêng tư và bảo mật, bấm Vẫn mở.', 'Quay lại trang này. Lần sau, khi trình duyệt hỏi có mở Trợ lý Karaoke không, hãy chọn luôn cho phép rồi bấm Mở.']
      : ['Mở file vừa tải ở góc trên trình duyệt. Nếu Chrome báo file ít người tải, bấm Giữ lại.', 'Nếu Windows hiện màn hình xanh cảnh báo: bấm Thông tin thêm, rồi Vẫn chạy. Trang tự tải tiếp.'];
  $('helperSteps').replaceChildren(...steps.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  $('helperBox').hidden = false; $('helperBox').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  clearInterval(watcher);
  watcher = setInterval(async () => { if (busy || (await ping()) === 'off') return; clearInterval(watcher); $('helperBox').hidden = true; retry(); }, 2500);
}
$('helperRetry').onclick = () => launch(); // trình duyệt từng bị bấm huỷ hộp hỏi mở ứng dụng

/** Trợ lý đã chạy thì dùng luôn; chưa thì mở nó. retry: việc làm lại khi trợ lý vừa cài xong. */
async function needHelper(retry) {
  if (helper && (await ping()) === 'ok') return helper;
  helper = null;
  say('Đang kết nối Trợ lý Karaoke');
  try {
    helper = await connect({ launching: () => say('Đang mở Trợ lý Karaoke. Nếu trình duyệt hỏi, hãy bấm Mở'), waiting: () => say('Bấm Cho phép trong hộp thoại của Trợ lý Karaoke'), alive });
  } catch (e) {
    if (!(e instanceof HelperOff)) throw e;
    showInstall(retry);
    throw new DOMException('', 'AbortError');
  }
  clearInterval(watcher); $('helperBox').hidden = true;
  return helper;
}
const getLink = () => working('Đang lấy bài từ YouTube', async () => {
  const vid = videoId($('link').value);
  if (!vid) throw new Error('Link này không phải link video YouTube.');
  if (song?.vid === vid) return view('editing');
  const old = songs.find((s) => s.info.vid === vid);
  if (old) return openSaved(old); // đã tải về thư mục Karaoke rồi: không tải lại, không cần trợ lý
  const h = await needHelper(getLink);
  let d;
  try {
    d = await h.song(vid, (p, note) => { alive(); say(note ? `Trợ lý đang chuẩn bị lần đầu: ${note}` : 'Đang tải nhạc từ YouTube', note ? null : p); });
  } catch (e) { if (e instanceof HelperOff) { helper = null; throw new Error('Mất kết nối với Trợ lý Karaoke. Hãy dán lại link.'); } throw e; }
  $('song').value = '';
  await openSong(d.audio, { name: d.title, vid, title: d.title, artist: d.artist, cover: d.image });
  if (folder.state().mode === 'open') {
    say('Đang cất vào thư mục Karaoke');
    try { await folder.songFolder({ key: song.key, title: d.title, song: d.audio, ext: song.ext, image: d.image, imageExt: d.image && extOf(d.image, '.jpg'), extra: { vid, title: d.title, artist: d.artist } }); } catch (e) { throw folder.explain(e); }
    showLibrary();
  }
  h.done(vid);
});
$('getLink').onclick = () => { if (document.body.classList.contains('editing') && $('deep').checked) $('find').click(); else if ($('link').value.trim()) getLink(); else $('link').focus(); };
$('link').addEventListener('paste', () => setTimeout(() => { if (videoId($('link').value)) getLink(); }));
$('link').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); getLink(); } };

// ---------------------------------------------------------------- cắt đầu cuối

function bounds() { // giờ bạn đặt tay, null là tự động
  let a = parseTime($('start').value, 'Bắt đầu từ'), b = parseTime($('end').value, 'Kết thúc ở');
  if (b !== null) b = Math.min(b, song.duration);
  if ((b ?? song.duration) - (a ?? 0) < 5) throw new Error('Phần giữ lại quá ngắn. Hãy xem lại hai ô giờ.');
  return [a, b];
}
const shown = () => { const [a, b] = bounds(); return [a ?? song.auto.start ?? 0, b ?? song.auto.end ?? song.duration]; };

const tone = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
function drawWave(head = null) {
  if (!song) return;
  let a, b;
  try { [a, b] = shown(); } catch { return; }
  const c = $('wave'), g = c.getContext('2d'), W = c.width, H = 222, max = song.peaks.reduce((x, y) => Math.max(x, y), 1e-6), at = (t) => t / song.duration * W, x0 = at(a), x1 = at(b);
  g.fillStyle = tone('deep'); g.fillRect(0, 0, W, c.height);
  for (let i = 0; i < W; i += 5) { // cột tròn đầu, mỗi cột gộp 5 điểm
    let p = 0;
    for (let k = i; k < Math.min(W, i + 5); k++) p = Math.max(p, song.peaks[k]);
    const h = Math.max(2, p / max * (H / 2 - 12)), on = i + 2 >= x0 && i + 2 < x1;
    g.fillStyle = on ? (head !== null && i < at(head) && i >= at(listening.from) ? '#fff' : tone('accent')) : tone('faint');
    g.beginPath(); g.roundRect(i, H / 2 - h, 3.4, 2 * h, 1.7); g.fill();
  }
  const step = [5, 10, 15, 30, 60, 120, 300].find((s) => song.duration / s <= 7) ?? 600;
  g.font = '22px Giao, sans-serif'; g.fillStyle = tone('ice'); g.textAlign = 'left';
  for (let t = 0; t < song.duration; t += step) { const x = at(t); if (x < W - 54) g.fillText(`${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`, x + 4, H + 28); }
  for (const x of [Math.max(3, x0), Math.min(W - 3, x1)]) { g.fillStyle = '#fff'; g.fillRect(x - 3, 0, 6, H); g.beginPath(); g.arc(Math.min(W - 13, Math.max(13, x)), H / 2, 13, 0, 7); g.fill(); }
  badges();
}
{ // kéo vạch gần chỗ bấm nhất
  const wave = $('wave'), timeAt = (e) => { const r = wave.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * song.duration; };
  let side = null;
  const move = (e) => { const t = timeAt(e), [a, b] = shown(); $(side).value = side === 'start' ? fmt(Math.min(t, b - 5)) : fmt(Math.max(t, a + 5)); drawWave(); };
  wave.onpointerdown = (e) => { if (!song) return; try { const [a, b] = shown(), t = timeAt(e); side = Math.abs(t - a) <= Math.abs(t - b) ? 'start' : 'end'; } catch { side = timeAt(e) < song.duration / 2 ? 'start' : 'end'; $(side).value = ''; } wave.setPointerCapture(e.pointerId); move(e); };
  wave.onpointermove = (e) => { if (side) move(e); };
  wave.onpointerup = wave.onpointercancel = () => { side = null; };
}
$('start').oninput = $('end').oninput = () => drawWave();
$('autoCut').onchange = () => badges();

const listening = { from: 0 };
function listen(side) {
  try {
    const [a, b] = shown(), clip = $('clip');
    listening.from = side === 'start' ? a : Math.max(a, b - 8);
    if (clip.src) URL.revokeObjectURL(clip.src);
    clip.src = URL.createObjectURL(new Blob([wav24(side === 'start' ? crop(song.channels, song.rate, a, Math.min(b, a + 8)) : crop(song.channels, song.rate, Math.max(a, b - 8), b), song.rate)], { type: 'audio/wav' }));
    clip.play(); $('error').textContent = '';
  } catch (e) { fail(e); }
}
$('clip').ontimeupdate = () => drawWave(listening.from + $('clip').currentTime); $('clip').onended = () => drawWave();
$('hearStart').onclick = () => listen('start'); $('hearEnd').onclick = () => listen('end');

// ---------------------------------------------------------------- tách và nghe, có nhớ lại

async function separated(log) {
  if (split?.key === song.key) return split;
  say('Đang tìm bài này trong bộ nhớ');
  const old = await store.get('songs', song.key);
  if (old?.vocals?.[0]?.length === song.channels[0].length) split = { ...old, ...(await store.get('heard', song.key)), key: song.key };
  else {
    const { time, ...r } = await ai('separate', { channels: song.channels, rate: song.rate });
    log.push(['Tải và kiểm tra model tách beat', time.fetchMs], ['Nạp model tách beat', time.loadMs], ['Tách beat', time.ms]);
    split = { ...r, key: song.key };
    store.put('songs', song.key, r); store.put('edges', song.key, { print: r.print });
  }
  return split;
}
async function listened(log) {
  const s = await separated(log);
  if (s.lp) return s;
  phase(1);
  const { time, ...r } = await ai('hear', { x16: s.x16 });
  log.push(['Tải và kiểm tra model căn chữ', time.fetchMs], ['Nạp model căn chữ', time.loadMs], ['Nghe giọng hát', time.ms]);
  Object.assign(s, r); store.put('heard', song.key, r);
  return s;
}
const heardOf = (s) => ({ lp: s.lp, V: s.V, vocab: s.vocab });

// ---------------------------------------------------------------- tìm lời

function showVersions(list) {
  versions = list.slice(0, 12);
  $('versions').replaceChildren(...versions.map((f, i) => new Option(`${i + 1}. ${f.source}, ${f.count} câu${f.score !== undefined ? `, ${grade(f.score)}` : ''}: ${f.first.slice(0, 32)}`, i)));
  $('picker').hidden = !versions.length;
}
const use = (text) => { $('words').value = filled = text; preview(); badges(); };
$('versions').onchange = () => use(versions[$('versions').value].text);

async function findWords() {
  const title = $('title').value.trim(), artist = $('artist').value.trim();
  if (!title && !song?.vid) throw new Error('Hãy điền tên bài trước khi tìm lời.');
  const h = $('deep').checked ? await needHelper(() => $('find').click()) : helper;
  say('Đang tìm lời');
  return search({ vid: song?.vid, title, artist, helper: h });
}
$('find').onclick = () => working('Đang tìm lời', async () => {
  let { found, failed } = await findWords(), tail = failed.length ? ` Không đọc được: ${failed.join(', ')}.` : '';
  if (!found.length) { showVersions([]); $('findNote').textContent = `Không tìm thấy lời${$('deep').checked || helper ? '' : ' ở LRCLIB. Hãy thử tìm cả ở YouTube và các trang lời, hoặc tự dán lời vào'}.${tail}`; return; }
  let how = 'Bài này chưa được nghe nên chưa so được với tiếng hát, hãy đọc lướt lại.';
  if (song && split?.key === song.key && split.lp) {
    say('Đang so với tiếng hát');
    const ranked = await brain({ job: 'judge', heard: heardOf(split), x16: split.x16, found });
    if (ranked.length) { found = ranked; how = `Bản đầu danh sách ${grade(ranked[0].score)} với tiếng hát.`; }
  }
  showVersions(found); use(found[0].text);
  $('findNote').textContent = `Tìm được ${versions.length} bản lời. ${how}${tail}`;
});

// ---------------------------------------------------------------- hình và chữ

async function readImage(blob, fromVideo = false) {
  const b = await createImageBitmap(blob);
  if (!fromVideo || Math.abs(b.width / b.height - 4 / 3) > 0.02) return b;
  const h = Math.round(b.width * 9 / 16); // ảnh 4:3 của YouTube luôn có dải đen trên dưới
  return createImageBitmap(b, 0, Math.round((b.height - h) / 2), b.width, h);
}
$('image').onchange = () => { if ($('image').files[0]) takeImage($('image').files[0]); };
async function takeImage(f) {
  try { image = { bitmap: await readImage(f), blob: f, own: true }; $('imageNote').textContent = 'Đang dùng ảnh bạn chọn.'; $('error').textContent = ''; showCover(); if (!$('video').hidden) showScreen(false); preview(); badges(); } catch { fail(new Error('Không đọc được ảnh này. Hãy dùng JPG, PNG hoặc WebP.')); }
}
$('font').onchange = () => { $('fontFile').hidden = $('font').value !== 'own'; preview(); };
$('fontFile').onchange = async () => { const f = $('fontFile').files[0]; if (!f) return; try { const face = new FontFace('Phông riêng', await f.arrayBuffer()); document.fonts.add(await face.load()); ownFont = 'Phông riêng'; preview(); } catch { fail(new Error('Không đọc được file phông chữ này.')); } };

function style(scale = 1) {
  const [width, height] = $('size').value.split('x').map((x) => Math.round(+x * scale));
  return { width, height, font: $('font').value === 'own' ? ownFont || 'Karaoke' : $('font').value, fontSize: +$('fontSize').value, color: $('color').value, sung: $('sung').value, outline: $('outline').value, dim: $('dim').value / 100, layout: $('layout').value, offset: +$('offset').value };
}
const names = () => ({ title: $('title').value.trim(), artist: $('artist').value.trim() });

const SAMPLE = ['Dán lời bài hát vào đây', 'Chữ sẽ đổi màu theo tiếng hát'], calm = matchMedia('(prefers-reduced-motion: reduce)');
let show = null, showAt = 0, timer;
function preview() { clearTimeout(timer); timer = setTimeout(buildPreview, 120); }
async function buildPreview() {
  const size = Math.min(1, 960 / Math.max(...$('size').value.split('x').map(Number)));
  const st = style(size);
  await document.fonts.load(`20px "${st.font}"`, 'aắ').catch(() => {});
  let t = 0.6;
  let words = [];
  try { words = parse($('words').value).slice(0, 4).map(lineText); } catch { /* đang gõ dở */ }
  const lines = (words.length ? words : SAMPLE).map((s) => { const ws = s.split(' ').map((text) => { const w = { text, start: t, end: t + 0.36 }; t += 0.38; return w; }); t += 0.5; return { words: ws }; });
  show = { r: new Renderer(image?.bitmap ?? null, lines, t + 1, { ...st, offset: 0 }), length: t + 0.8 }; showAt = performance.now();
  const c = $('preview'); c.width = st.width; c.height = st.height;
  paint();
}
function paint() {
  if (!show) return;
  const t = calm.matches ? 2 : ((performance.now() - showAt) / 1000) % show.length;
  show.r.draw(t); $('preview').getContext('2d').drawImage(show.r.canvas, 0, 0);
}
// màn hình hắt màu ra phòng
let glowAt = 0;
function glow(now) {
  if (now - glowAt < 160) return;
  glowAt = now;
  const from = $('video').hidden ? $('preview') : $('video');
  if (from.width || from.videoWidth) $('glow').getContext('2d').drawImage(from, 0, 0, 48, 27);
}
let lastPaint = 0;
(function loop(now) { requestAnimationFrame(loop); if (now - lastPaint > 30 && !$('preview').hidden && !busy && !calm.matches) { lastPaint = now; paint(); } if (!document.hidden && !busy) glow(now); })(0);

const units = { dim: '%', offset: ' ms', guide: '%', fontSize: '' };
for (const id of Object.keys(units)) $(id).addEventListener('input', () => { document.querySelector(`output[for=${id}]`).textContent = $(id).value + units[id]; });
// biến danh sách chọn thành các nút bấm thấy ngay
for (const sel of document.querySelectorAll('select[data-chips]')) {
  const box = document.createElement('div'), label = document.querySelector(`label[for=${sel.id}]`), kind = sel.dataset.chips;
  box.className = 'chips'; box.dataset.kind = kind; box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', label.textContent);
  const all = [...sel.options].map((o) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = o.text; b.setAttribute('role', 'radio');
    if (kind === 'size') { const [w, h] = o.value.split('x').map(Number), k = (w === 3840 ? 34 : w === 1280 ? 22 : 28) / Math.max(w, h), i = document.createElement('i'); i.style.width = `${Math.round(w * k)}px`; i.style.height = `${Math.round(h * k)}px`; b.prepend(i); }
    if (kind === 'font' && o.value !== 'own') b.style.fontFamily = `"${o.value}"`;
    b.onclick = () => { sel.value = o.value; sel.dispatchEvent(new Event('input')); sel.dispatchEvent(new Event('change')); };
    b.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); const n = all[(all.indexOf(b) + d + all.length) % all.length]; n.click(); n.focus(); } };
    return b;
  });
  box.append(...all); sel.after(box); sel.hidden = true; label.removeAttribute('for');
  sel.sync = () => all.forEach((b, i) => { const on = i === sel.selectedIndex; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1; });
  sel.addEventListener('input', sel.sync); sel.sync();
}

const THEMES = [['Đào', '#ffffff', '#ff8f66', '#3a0a1e'], ['Cổ điển', '#ffffff', '#ffd21f', '#0b0f33'], ['Hồng', '#ffffff', '#ff6fb1', '#43092d'], ['Biển', '#ffffff', '#3fe3d2', '#06303f'], ['Cốm', '#ffffff', '#a5ea45', '#14360d'], ['Trăng', '#aeb8ff', '#ffffff', '#171240']];
const themeOn = () => [...$('themes').children].forEach((b, i) => b.setAttribute('aria-pressed', ['color', 'sung', 'outline'].every((id, k) => $(id).value === THEMES[i][k + 1])));
async function buildThemes() {
  await document.fonts.load('40px Karaoke', 'aắ').catch(() => {});
  $('themes').replaceChildren(...THEMES.map(([name, color, sung, outline]) => {
    const b = document.createElement('button'), c = document.createElement('canvas'), g = c.getContext('2d');
    c.width = 208; c.height = 92; g.fillStyle = tone('room'); g.fillRect(0, 0, 208, 92);
    Object.assign(g, { font: '46px Karaoke', textAlign: 'left', lineJoin: 'round', lineWidth: 9, strokeStyle: outline });
    const w = g.measureText('Em ơi').width, x = (208 - w) / 2;
    g.strokeText('Em ơi', x, 62); g.fillStyle = color; g.fillText('Em ơi', x, 62);
    g.save(); g.beginPath(); g.rect(0, 0, x + w * 0.55, 92); g.clip(); g.fillStyle = sung; g.fillText('Em ơi', x, 62); g.restore();
    b.type = 'button'; b.append(c, name);
    b.onclick = () => { $('color').value = color; $('sung').value = sung; $('outline').value = outline; $('sung').dispatchEvent(new Event('input')); };
    return b;
  }));
  themeOn();
}
buildThemes();

// bốn thẻ chỉnh, kèm dòng nhỏ cho biết phần đó đang ở đâu
const TABS = ['words', 'cut', 'look', 'sound'];
function tab(name, focus) { for (const t of TABS) { const on = t === name, b = $('t-' + t); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $('p-' + t).hidden = !on; if (on && focus) b.focus(); } if (name === 'cut') drawWave(); }
TABS.forEach((t, i) => { $('t-' + t).onclick = () => tab(t); $('t-' + t).onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) tab(TABS[(i + d + TABS.length) % TABS.length], true); }; });
function badges() {
  const n = parse($('words').value).length, cut = $('start').value.trim() || $('end').value.trim();
  $('s-words').textContent = n ? `${n} câu` : 'tự tìm';
  $('s-cut').textContent = cut ? 'đặt tay' : $('autoCut').checked ? 'tự động' : 'không cắt';
  $('s-look').textContent = image?.own ? 'ảnh của bạn' : image ? 'ảnh bìa' : 'nền đèn màu';
  $('s-sound').textContent = $('ownBeat').files[0] ? 'beat của bạn' : +$('guide').value ? `giọng ${$('guide').value}%` : 'chỉ có beat';
}
for (const id of ['words', 'guide', 'ownBeat']) $(id).addEventListener('input', () => badges());

for (const id of ['size', 'color', 'sung', 'outline', 'fontSize', 'dim', 'layout', 'words']) $(id).addEventListener('input', () => { if ($('result').hidden || id !== 'words') { if (!$('video').hidden) showScreen(false); preview(); } themeOn(); });

// ---------------------------------------------------------------- tạo video

let made = {}; // các địa chỉ tạm của kết quả
function showScreen(video) { $('video').hidden = !video; $('preview').hidden = video; }
function closeResult() { showScreen(false); $('result').hidden = true; $('go').textContent = 'Tạo video karaoke'; for (const u of Object.values(made)) URL.revokeObjectURL(u); made = {}; $('video').removeAttribute('src'); $('beat').removeAttribute('src'); }
function offer(id, blob, name) { made[id] = URL.createObjectURL(blob); $(id).href = made[id]; $(id).download = name; return made[id]; }

async function make(words) {
  if (!song) throw new Error('Hãy chọn file nhạc hoặc dán link YouTube trước.');
  const before = folder.state().mode;
  try { await folder.ready(); } finally { if (folder.state().mode !== before) await place(); }
  $('phases').hidden = false; phase(0);
  const [cutA, cutB] = bounds(), log = [], t0 = performance.now(), card = await gpu(), lines = parse(words), timed = lines.length && lines.every(isTimed);
  if (backend === 'webgpu' && !card.ok && !((await store.has('songs', song.key)) && (timed || (await store.has('heard', song.key))))) throw new Error(NO_GPU);
  if (folder.state().mode === 'browser') navigator.storage?.persist?.();
  let home = null;
  try { if (folder.state().mode === 'open') { say('Đang chép bài gốc vào thư mục'); home = await folder.songFolder({ key: song.key, title: names().title || song.name, song: song.blob, ext: song.ext, image: image?.blob, imageExt: image && extOf(image.blob, '.jpg') }); } } catch (e) { throw folder.explain(e); }
  // ô lời trống: đi tìm lời trong lúc tách beat
  const job = lines.length ? null : search({ vid: song.vid, ...names(), helper }).catch(() => ({ found: [], failed: ['mạng'] }));
  const s = timed ? await separated(log) : await listened(log), got = job && await job;
  alive();
  phase(2);
  say(job ? 'Đang so lời với tiếng hát' : 'Đang căn chữ theo nhịp');
  const t1 = performance.now(), prints = $('autoCut').checked ? (await store.all('edges')).filter((e) => e.key !== song.key).map((e) => e.print) : [];
  const r = await brain({ words, heard: timed ? null : heardOf(s), x16: s.x16, levels: s.levels, total: song.duration, cutA, cutB, autoCut: $('autoCut').checked, print: s.print, prints, ...got });
  log.push(['Căn chữ và tìm chỗ cắt', performance.now() - t1]);
  if (r.ranked) showVersions(r.ranked.map((f) => ({ ...f })));
  if (r.words !== null) use(r.words);
  song.auto = { start: r.start, end: r.end }; drawWave();

  phase(3);
  say('Đang ghép beat');
  let rate = song.rate, beat = crop(makeBeat(song.channels, s.vocals), rate, r.start, r.end), voice = null;
  const guide = $('guide').value / 100, mine = $('ownBeat').files[0];
  if (guide > 0) voice = crop(s.vocals, rate, r.start, r.end);
  if (mine) { const d = await decode(mine); if (voice) voice = voice.map((x) => resample(x, rate, d.rate)); beat = d.channels; rate = d.rate; }
  const mix = voice ? addGuide(beat, voice, guide) : beat, st = { ...style(), ...names() }, t2 = performance.now();
  await document.fonts.load(`20px "${st.font}"`, 'aắ');
  const out = await exportVideo(new Renderer(image?.bitmap ?? null, r.lines, beat[0].length / rate, st), mix, rate, { format: $('format').value, stop: () => busy?.stopped, progress: (p) => say('Đang xuất video', p) });
  log.push(['Xuất video', performance.now() - t2], ['Tổng cộng', performance.now() - t0]);

  closeResult();
  const name = folder.safeName(st.title || song.name), lrc = tagOffset(toLrc(r.lines), r.start);
  $('video').src = offer('saveVideo', out.blob, name + out.ext);
  $('beat').src = offer('saveBeat', new Blob([wav24(beat, rate)], { type: 'audio/wav' }), `${name} - beat.wav`);
  offer('saveLrc', new Blob([lrc], { type: 'text/plain' }), name + '.lrc');
  $('lrc').value = lrc; $('note').textContent = r.note;
  $('saved').hidden = false; $('saved').textContent = `Video đang tự tải về thư mục ${downloads} của trình duyệt. Nếu không thấy, bấm Tải video.`;
  if (home) {
    say('Đang lưu vào thư mục');
    try {
      const files = await folder.saveResults(home, {
        title: name, video: out.blob, ext: out.ext, beat: () => new Blob([wav24(beat, rate)], { type: 'audio/wav' }), beatId: [r.start, r.end, mine ? `${mine.name} ${mine.size}` : ''].join('|'), lrc, note: r.note,
        settings: { ...names(), vid: song.vid, ownImage: !!image?.own, words: r.words ?? (timed ? r.lines.map(lineText).join('\n') : words), form: Object.fromEntries(KEEP_FIELDS.map((id) => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value])) },
      });
      $('saved').textContent = `Đã cất vào ${folder.state().name} / ${folder.DIRS.songs} / ${home.name}: ${files.join(', ')}`;
    } catch (e) { $('saved').textContent = `Video đã xong nhưng chưa lưu được vào thư mục. ${folder.explain(e).message} Hãy dùng nút Tải video ở trên.`; }
    showLibrary();
  }
  $('report').textContent = [`Bài dài ${Math.round(song.duration)} giây, ${song.rate} Hz`, `GPU: ${card.name}, chạy bằng ${backend}, video ${out.codec}`, `Trình duyệt: ${navigator.userAgent}`, '', ...log.map(([k, v]) => `${k}: ${(v / 1000).toFixed(1)} giây`)].join('\n');
  window.__last = r;
  const look = (r.note.match(/(\d+) câu nên kiểm tra lại/) ?? [])[1], lost = /Thiếu lời:/.test(r.note);
  $('noteShort').textContent = lost ? 'có đoạn hát mà lời chưa có' : look ? `${look} câu nên nghe lại` : 'mọi câu đều khớp'; $('noteBox').open = lost;
  $('result').hidden = false; showScreen(true); $('firstTime').hidden = true; $('go').textContent = 'Tạo lại video';
  if (!home) $('saveVideo').click(); // không có thư mục riêng: video tự về Tải xuống
}
$('form').onsubmit = (e) => { e.preventDefault(); working('Đang chuẩn bị', () => make($('words').value)); };
$('again').onclick = () => working('Đang chuẩn bị', () => make($('lrc').value));

$('copy').onclick = async () => { await navigator.clipboard.writeText($('report').textContent); $('copy').textContent = 'Đã chép'; setTimeout(() => ($('copy').textContent = 'Chép'), 1500); };
$('wipe').onclick = async () => {
  const inside = folder.state().mode === 'browser' || folder.state().mode === 'none';
  if (busy || !confirm(inside ? 'Xoá model và bài đã nhớ trong trình duyệt? Lần sau phải tải lại 1,7 GB.' : 'Xoá model và dữ liệu tạm trong thư mục? Các bài đã làm được giữ nguyên. Lần sau phải tải lại 1,7 GB.')) return;
  try { if (!inside) { await folder.ready(); await folder.clean(); await place(); } await caches.delete(MODEL_CACHE); await store.clear(); split = null; $('wipe').textContent = 'Đã xoá'; } catch (e) { fail(folder.explain(e)); }
  firstTime();
};

// ---------------------------------------------------------------- nơi lưu

const windows = /Windows/.test(navigator.userAgent), mac = /Macintosh/.test(navigator.userAgent), downloads = windows ? 'Downloads' : 'Tải xuống';

// những ô được nhớ cùng bài, để mở lại là có đúng kiểu chữ cũ
const KEEP_FIELDS = ['size', 'format', 'color', 'sung', 'outline', 'layout', 'fontSize', 'dim', 'offset', 'guide', 'start', 'end', 'autoCut'];
let songs = [];

/** Nơi lưu ở góc trên, và lời nhắc khi thư mục cần người dùng xử lý. */
function placed() {
  const { mode, name } = folder.state(), trouble = mode === 'locked' || mode === 'lost';
  $('change').hidden = !folder.supported || mode === 'none' || trouble;
  $('placeText').textContent = mode === 'open' ? `Lưu ở ${name}` : 'Chọn nơi lưu';
  $('place').hidden = !trouble; $('unlock').hidden = mode !== 'locked';
  $('placeNote').textContent = mode === 'locked' ? `Trình duyệt cần bạn cho phép mở lại thư mục ${name}. Nếu có lựa chọn cho phép ở mọi lần truy cập, hãy chọn để lần sau không bị hỏi.` : `Không thấy thư mục ${name}. Nếu nó nằm ở ổ cắm ngoài, hãy cắm lại rồi tải lại trang. Nếu đã đổi tên hoặc chuyển chỗ, hãy chọn lại.`;
  $('wipe').textContent = mode === 'browser' || mode === 'none' ? 'Xoá model và bài đã lưu trong trình duyệt' : 'Xoá model và dữ liệu tạm, giữ các bài đã làm';
}
async function place() { placed(); store.use(await folder.sub('temp').catch(() => null)); await Promise.all([firstTime(), showLibrary()]); }

let covers = [];
async function showLibrary() {
  songs = await folder.library().catch(() => []);
  covers.forEach((u) => URL.revokeObjectURL(u)); covers = [];
  $('library').replaceChildren(...(await Promise.all(songs.map(async (s) => {
    const b = document.createElement('button'), pic = document.createElement(s.info.image ? 'img' : 'div'), t = document.createElement('b'), w = document.createElement('span');
    b.type = 'button'; pic.className = 'pic'; t.textContent = s.info.title || s.name; w.textContent = s.info.artist || 'Chưa ghi ca sĩ';
    if (s.info.image) { const f = await folder.readFile(s, s.info.image).catch(() => null); if (f) { pic.src = URL.createObjectURL(f); covers.push(pic.src); } pic.alt = ''; pic.loading = 'lazy'; }
    b.append(pic, t, w); b.onclick = () => reopen(s);
    return b;
  }))));
  $('book').hidden = !songs.length;
}
const reopen = (it) => working('Đang mở bài đã làm', () => openSaved(it));
async function openSaved(it) {
  try {
    await folder.ready();
    const file = await folder.readFile(it, it.info.source), cover = await folder.readFile(it, it.info.image), v = it.info;
    if (!file) throw new Error(`Không thấy bản gốc của “${it.name}” trong thư mục.`);
    $('song').value = $('link').value = '';
    $('title').value = $('artist').value = '';
    await openSong(file, { name: it.name, vid: v.vid ?? null, title: v.title || it.name, artist: v.artist || '', cover: cover ?? undefined, own: !!v.ownImage });
    for (const id of KEEP_FIELDS) if (v.form?.[id] !== undefined) { if ($(id).type === 'checkbox') $(id).checked = v.form[id]; else $(id).value = v.form[id]; if (units[id] !== undefined) document.querySelector(`output[for=${id}]`).textContent = $(id).value + units[id]; }
    for (const id of ['size', 'layout', 'format']) $(id).sync(); themeOn();
    $('words').value = v.words ?? ''; drawWave(); preview(); badges();
  } catch (e) { throw folder.explain(e); }
}

function askPlace() {
  if (!folder.supported || $('where').open) return;
  $('whereError').textContent = ''; $('whereClose').hidden = folder.state().mode === 'none';
  $('where').showModal();
}
$('change').onclick = $('change2').onclick = () => { if (!busy) askPlace(); };
$('whereDefault').textContent = downloads; $('pick').lastChild.textContent = `Dùng thư mục trong ${downloads}`;
if (mac) $('whereNew').innerHTML = 'Bấm <b>Thư mục mới</b> (New Folder) ở góc dưới bên trái, đặt tên <b>Karaoke</b>. Có sẵn rồi thì bỏ qua.';
$('whereClose').onclick = () => $('where').close();
$('where').oncancel = (e) => { if (folder.state().mode === 'none') e.preventDefault(); };
const choose = async (where) => {
  $('whereError').textContent = '';
  try {
    const got = await folder.pick(where);
    if (!got) { $('whereError').textContent = 'Chưa có thư mục nào được chọn. Khi trình duyệt hỏi quyền sửa file, hãy bấm Cho phép. Trình duyệt không nhận chính thư mục Tải xuống, chỉ nhận thư mục nằm trong đó.'; return; }
    $('where').close(); split = null; await place();
    if (got.hasModels) $('placeText').textContent += ', đã có sẵn model';
  } catch (e) { $('whereError').textContent = folder.explain(e).message; }
};
$('pick').onclick = () => choose('downloads'); $('pickOther').onclick = () => choose('other');
$('keepInside').onclick = async () => { await folder.useBrowser(); $('where').close(); split = null; await place(); };
$('unlock').onclick = async () => { try { await folder.ready(); $('error').textContent = ''; } catch (e) { fail(e); } await place(); };

// ---------------------------------------------------------------- lúc mở trang

const NO_GPU = 'Trình duyệt này không dùng được GPU (WebGPU) nên không chạy được. Hãy mở trang bằng Chrome hoặc Edge bản mới trên máy tính.';
async function firstTime() {
  let have = false;
  try { const dir = await folder.sub('models'), m = MODELS.aligner; have = !!(await (await caches.open(MODEL_CACHE)).match(m.url)) || (dir && (await (await dir.getFileHandle(m.url.split('/').pop())).getFile()).size === m.size); } catch { /* chưa có file đó */ }
  $('firstTime').hidden = have;
}

addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
gpu().then((c) => {
  const phone = navigator.userAgentData?.mobile ?? /Android|iPhone|iPad/.test(navigator.userAgent);
  $('unfit').textContent = !c.ok && backend === 'webgpu' ? NO_GPU : phone ? 'Điện thoại thường không đủ bộ nhớ cho việc này. Hãy mở trang trên máy tính.' : '';
  $('unfit').hidden = !$('unfit').textContent;
});
placed(); badges();
folder.restore().then(async (mode) => {
  if (mode === 'none') await folder.useBrowser(); // người mới: dùng ngay, không hỏi; muốn thư mục riêng thì chọn trong phần lưu
  await place();
  welcome();
});

// Lần đầu vào trang trên Windows: mời cài trợ lý ngay, một nút tải, cài xong tự đóng.
async function welcome() {
  const windows = /Windows/.test(navigator.userAgent), seen = (() => { try { return localStorage.getItem('karaoke-welcome'); } catch { return '1'; } })();
  if (!windows || seen || !REPO || (await ping()) !== 'off') return;
  const link = (await helperLinks(REPO))[0];
  if (!link) return;
  const box = $('welcome'), done = () => { try { localStorage.setItem('karaoke-welcome', '1'); } catch { /* trình duyệt không cho nhớ */ } clearInterval(wait); box.close(); };
  let wait = null;
  $('welcomeGet').href = link.url;
  $('welcomeGet').onclick = () => {
    $('welcomeSteps').hidden = $('welcomeWait').hidden = false; $('welcomeGet').textContent = 'Tải lại';
    clearInterval(wait);
    wait = setInterval(async () => { if ((await ping()) !== 'off') { done(); $('link').focus(); } }, 2500);
  };
  $('welcomeLater').onclick = done; box.oncancel = done;
  box.showModal();
}
buildPreview();
