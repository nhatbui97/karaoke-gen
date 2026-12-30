// Nhớ kết quả trung gian: bài đã tách thì lần sau không phải tách lại. Cất trong thư mục người dùng chọn, hoặc trong
// trình duyệt (IndexedDB) nếu không chọn thư mục. Mọi lỗi ở đây đều bỏ qua: không nhớ được thì chỉ chạy lâu hơn.
const KEEP = { songs: 4, heard: 20, edges: 60 }, KEEP_FOLDER = { songs: 10, heard: 60, edges: 60 };

let opening;
const open = () => (opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('karaoke-vn', 2);
  r.onupgradeneeded = () => { for (const s of [...Object.keys(KEEP), 'settings']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null; }; ok(r.result); };
  r.onerror = () => { opening = null; no(r.error); };
}));
async function tx(store, mode, act) {
  const db = await open();
  return new Promise((ok, no) => { const t = db.transaction(store, mode), r = act(t.objectStore(store)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); });
}
const quiet = (p, other) => p.catch((e) => { console.warn('Không dùng được chỗ lưu:', e); return other; });

/** Đọc hoặc ghi một lựa chọn nhỏ của người dùng. */
export const setting = (key, value) => quiet(value === undefined ? tx('settings', 'readonly', (s) => s.get(key)) : tx('settings', 'readwrite', (s) => s.put(value, key)), undefined);

// Một mục trong IndexedDB không được quá khoảng 127 MB, nên mảng lớn được cất dưới dạng Blob (nằm riêng trên đĩa).
const big = (v) => v instanceof Float32Array && v.byteLength > 1e6;
const pack = (v) => (big(v) ? new Blob([v]) : Array.isArray(v) && v.some(big) ? v.map(pack) : v);
const unpack = async (v) => (v instanceof Blob ? new Float32Array(await v.arrayBuffer()) : Array.isArray(v) && v[0] instanceof Blob ? Promise.all(v.map(unpack)) : v);
const each = async (o, f) => Object.fromEntries(await Promise.all(Object.entries(o).map(async ([k, v]) => [k, await f(v)])));
const extra = (ages, keep) => ages.sort((a, b) => b[0] - a[0]).slice(keep).map((x) => x[1]);

const browser = {
  get: async (store, key) => { const o = await tx(store, 'readonly', (s) => s.get(key)); return o && each(o, unpack); },
  has: (store, key) => tx(store, 'readonly', (s) => s.count(key)),
  all: (store) => tx(store, 'readonly', (s) => s.getAll()),
  async put(store, key, value) {
    const item = { ...(await each(value, pack)), key, at: Date.now() };
    await tx(store, 'readwrite', (s) => s.put(item, key));
    // đọc lần lượt để không nạp cả kho vào bộ nhớ
    const ages = await tx(store, 'readonly', (s) => { const box = { result: [] }, c = s.openCursor(); c.onsuccess = () => { if (c.result) { box.result.push([c.result.value.at, c.result.key]); c.result.continue(); } }; return box; });
    const old = extra(ages, KEEP[store]);
    if (old.length) await tx(store, 'readwrite', (s) => { for (const k of old) s.delete(k); });
  },
  async clear() { for (const s of Object.keys(KEEP)) await tx(s, 'readwrite', (o) => o.clear()); },
};

/** Cùng các thao tác trên, nhưng mỗi mục là một file .bin (các mảng lớn nối nhau) và một file .json, ghi sau cùng. */
const inFolder = (dir) => {
  const file = (store, key, ext) => `${store}-${key}.${ext}`;
  const read = async (n) => { try { return await (await dir.getFileHandle(n)).getFile(); } catch (e) { if (e.name === 'NotFoundError') return null; throw e; } };
  const write = async (n, data) => { const w = await (await dir.getFileHandle(n, { create: true })).createWritable(); try { await w.write(data); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; } };
  const keys = async (store) => { const out = []; for await (const e of dir.values()) if (e.kind === 'file' && e.name.startsWith(store + '-') && e.name.endsWith('.json')) out.push(e.name.slice(store.length + 1, -5)); return out; };
  const self = {
    async get(store, key) {
      const meta = await read(file(store, key, 'json'));
      if (!meta) return undefined;
      const { at, size, value } = JSON.parse(await meta.text()), bin = size ? await read(file(store, key, 'bin')) : null;
      if (size && bin?.size !== size) return undefined; // file bị thiếu hoặc ghi dở: coi như chưa có
      const open2 = async (v) => (v?.$bin ? new Float32Array(await bin.slice(v.$bin[0], v.$bin[0] + v.$bin[1]).arrayBuffer()) : v?.$f32 ? Float32Array.from(v.$f32) : Array.isArray(v) && (v[0]?.$bin || v[0]?.$f32) ? Promise.all(v.map(open2)) : v && typeof v === 'object' && !Array.isArray(v) ? each(v, open2) : v);
      return { ...(await each(value, open2)), key, at };
    },
    has: async (store, key) => !!(await read(file(store, key, 'json'))),
    async all(store) { const out = []; for (const k of await keys(store)) { const v = await self.get(store, k).catch(() => null); if (v) out.push(v); } return out; },
    async put(store, key, value) {
      const parts = [];
      let size = 0;
      const shut = (v) => { if (big(v)) { parts.push(v); size += v.byteLength; return { $bin: [size - v.byteLength, v.byteLength] }; } if (v instanceof Float32Array) return { $f32: [...v] }; if (Array.isArray(v) && v[0] instanceof Float32Array) return v.map(shut); return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shut(x)])) : v; };
      const body = shut(value);
      if (size) await write(file(store, key, 'bin'), new Blob(parts));
      await write(file(store, key, 'json'), JSON.stringify({ at: Date.now(), size, value: body }));
      const ages = [];
      for (const k of await keys(store)) ages.push([(await read(file(store, k, 'json'))).lastModified, k]);
      for (const k of extra(ages, KEEP_FOLDER[store])) for (const x of ['json', 'bin']) await dir.removeEntry(file(store, k, x)).catch(() => {});
    },
  };
  return self;
};

let place = browser;
/** dir: thư mục “Dữ liệu tạm”, hoặc null để cất trong trình duyệt. */
export const use = (dir) => { place = dir ? inFolder(dir) : browser; };
export const get = (store, key) => quiet(place.get(store, key), undefined);
export const has = (store, key) => quiet(place.has(store, key), false);
export const all = (store) => quiet(place.all(store), []);
export const put = (store, key, value) => quiet(place.put(store, key, value));
export const clear = () => quiet(browser.clear());
