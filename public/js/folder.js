// Thư mục trên máy do người dùng chọn: model, bài gốc, video, beat, lời đều nằm trong đó như file thường.
// Trình duyệt chỉ cho trang đụng tới đúng thư mục này, và chỉ sau khi người dùng đồng ý.
import { setting } from './store.js';

export const DIRS = { models: 'Model', songs: 'Bài hát', temp: 'Dữ liệu tạm' };
const MARK = 'karaoke.json', INFO = 'cai dat.json';
export const supported = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

let root = null, name = '', mode = 'none'; // none: chưa chọn; browser: để trình duyệt giữ; locked: chờ cho phép lại; lost: không còn thấy thư mục; open: dùng được
export const state = () => ({ mode, name });

const RIGHTS = { mode: 'readwrite' };
const entries = async (dir) => { const out = []; for await (const e of dir.values()) if (!/^\.|^(?:desktop\.ini|thumbs\.db)$/i.test(e.name)) out.push(e); return out; };
const find = async (dir, file) => { try { return await dir.getFileHandle(file); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } };
export async function write(dir, file, data) {
  const w = await (await dir.getFileHandle(file, { create: true })).createWritable();
  try { await w.write(data); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
}
const readJson = async (dir, file) => { const h = await find(dir, file); if (!h) return null; try { return JSON.parse(await (await h.getFile()).text()); } catch { return null; } };
const same = (s) => s.normalize('NFC');

/** Đổi lỗi của trình duyệt thành lời chỉ dẫn. */
export function explain(e) {
  const text = { NotFoundError: `Không thấy thư mục “${name}”. Có thể nó đã bị đổi tên, chuyển chỗ, hoặc ổ đĩa chưa cắm. Hãy chọn lại ở đầu trang.`, NotAllowedError: `Trình duyệt chưa được phép ghi vào thư mục “${name}”.`, QuotaExceededError: 'Ổ đĩa đã đầy. Hãy dọn bớt rồi thử lại.', NoModificationAllowedError: `Không ghi được vào thư mục “${name}” vì file đang được chương trình khác dùng.` }[e.name];
  return text ? Object.assign(new Error(text), { cause: e, folder: true }) : e;
}

/** Lúc mở trang: nhớ lại lựa chọn lần trước. */
export async function restore() {
  const s = await setting('place');
  if (s?.handle && supported) { root = s.handle; name = s.name; mode = (await root.queryPermission(RIGHTS).catch(() => 'prompt')) === 'granted' ? ((await entries(root).catch(() => null)) ? 'open' : 'lost') : 'locked'; }
  else if (s || !supported) mode = 'browser';
  return mode;
}

/** Mở hộp chọn thư mục, mặc định mở sẵn ở Tải xuống (Chrome không cho chọn chính Tải xuống, chỉ nhận thư mục con). Thư mục đang chứa thứ khác thì tạo thư mục con “Karaoke” để không lẫn. Trả về { hasModels } hoặc null nếu bấm huỷ. */
export async function pick(where = 'downloads') {
  let dir;
  try { dir = await window.showDirectoryPicker(where === 'downloads' ? { startIn: 'downloads', ...RIGHTS } : { id: 'karaoke', ...RIGHTS }); } catch (e) { if (e.name === 'AbortError') return null; throw e; }
  if ((await dir.queryPermission(RIGHTS)) !== 'granted' && (await dir.requestPermission(RIGHTS)) !== 'granted') throw explain(Object.assign(new Error(), { name: 'NotAllowedError' }));
  let label = dir.name;
  const inside = await entries(dir);
  if (inside.length && !inside.some((e) => e.name === MARK)) { dir = await dir.getDirectoryHandle('Karaoke', { create: true }); label += ' / Karaoke'; }
  for (const d of Object.values(DIRS)) await dir.getDirectoryHandle(d, { create: true });
  if (!(await find(dir, MARK))) await write(dir, MARK, JSON.stringify({ app: 'karaoke-tieng-viet', version: 1 }));
  root = dir; name = label; mode = 'open';
  await setting('place', { handle: dir, name: label });
  return { hasModels: (await entries(await dir.getDirectoryHandle(DIRS.models))).some((e) => e.name.endsWith('.onnx')) };
}
export async function useBrowser() { root = null; name = ''; mode = 'browser'; navigator.storage?.persist?.().catch(() => {}); await setting('place', { handle: null }); } // xin giữ lâu dài để 1,7 GB model không bị trình duyệt tự dọn

/** Gọi trong lúc người dùng vừa bấm: xin lại quyền nếu cần, và kiểm tra thư mục còn đó. */
export async function ready() {
  if (mode === 'none' || mode === 'browser') return;
  try {
    if ((await root.queryPermission(RIGHTS)) !== 'granted' && (await root.requestPermission(RIGHTS)) !== 'granted') { mode = 'locked'; throw Object.assign(new Error(), { name: 'NotAllowedError' }); }
    await root.getDirectoryHandle(DIRS.songs); // thư mục còn ở chỗ cũ không
    mode = 'open';
  } catch (e) {
    if (e.name === 'NotFoundError') { try { await entries(root); await root.getDirectoryHandle(DIRS.songs, { create: true }); mode = 'open'; return; } catch { /* mất hẳn thư mục */ } }
    if (e.name === 'NotFoundError') mode = 'lost';
    throw explain(e);
  }
}
export const sub = async (which) => (mode === 'open' ? root.getDirectoryHandle(DIRS[which], { create: true }) : null);

// ---------------------------------------------------------------- kho bài hát

/** Tên dùng được trên cả Mac lẫn Windows. */
export function safeName(s) {
  s = same(s || '').replace(/[\\/<>:"|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '').replace(/^\.+/, '');
  return !s ? 'Bài hát' : /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? s + ' _' : s;
}

/** Các bài đã làm, mới nhất trước. */
export async function library() {
  const dir = await sub('songs'), out = [];
  if (dir) for (const e of await entries(dir)) if (e.kind === 'directory') { const info = await readJson(e, INFO); if (info?.key && info.source) out.push({ dir: e, name: e.name, info }); }
  return out.sort((a, b) => (b.info.at || 0) - (a.info.at || 0));
}

/** Thư mục của một bài: cùng bản nhạc thì dùng lại, bài khác trùng tên thì thêm số. Ghi luôn bài gốc và ảnh nền. */
export async function songFolder({ key, title, song, ext, image, imageExt, extra = {} }) {
  const lib = await library(), home = await sub('songs');
  let it = lib.find((x) => x.info.key === key);
  if (!it) {
    const base = safeName(title), taken = new Set((await entries(home)).map((e) => same(e.name).toLowerCase()));
    let dirName = base;
    for (let k = 2; taken.has(dirName.toLowerCase()); k++) dirName = `${base} ${k}`;
    it = { dir: await home.getDirectoryHandle(dirName, { create: true }), name: dirName, info: { key, at: Date.now() } };
  }
  const put = async (file, blob) => { const h = await find(it.dir, file); if (!h || (await h.getFile()).size !== blob.size) await write(it.dir, file, blob); return file; };
  it.info.source = await put('Bản gốc' + ext, song);
  it.info.image = image ? await put('Ảnh nền' + imageExt, image) : null;
  Object.assign(it.info, extra);
  await write(it.dir, INFO, JSON.stringify(it.info, null, 1));
  return it;
}

/** Ghi kết quả. Không đè video cũ: lần sau thành “Tên 2.mp4”. Beat không đổi thì không ghi lại. */
export async function saveResults(it, { title, video, ext, beat, beatId, lrc, note, settings }) {
  const taken = new Set((await entries(it.dir)).map((e) => same(e.name).toLowerCase())), base = safeName(title);
  let stem = base;
  for (let k = 2; ['.mp4', '.mov', '.lrc'].some((x) => taken.has((stem + x).toLowerCase())); k++) stem = `${base} ${k}`;
  const files = [stem + ext, stem + '.lrc'];
  await write(it.dir, files[0], video);
  await write(it.dir, files[1], lrc);
  await write(it.dir, 'Báo cáo.txt', note);
  if (it.info.beatId !== beatId || !taken.has(same(it.info.beat || '').toLowerCase())) {
    let file = `${stem} - beat.wav`;
    await write(it.dir, file, beat()); files.push(file);
    Object.assign(it.info, { beat: file, beatId });
  }
  Object.assign(it.info, settings, { at: Date.now() });
  await write(it.dir, INFO, JSON.stringify(it.info, null, 1));
  return files;
}

export const readFile = async (it, file) => { const h = file && (await find(it.dir, file)); return h ? h.getFile() : null; };

/** Dọn chỗ: xoá model và dữ liệu tạm, giữ nguyên các bài đã làm. */
export async function clean() { for (const d of [DIRS.models, DIRS.temp]) { await root.removeEntry(d, { recursive: true }).catch((e) => { if (e.name !== 'NotFoundError') throw e; }); await root.getDirectoryHandle(d, { create: true }); } }
