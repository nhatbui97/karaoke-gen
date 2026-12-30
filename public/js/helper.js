// Nói chuyện với Trợ lý Karaoke chạy trên chính máy người dùng: tải nhạc YouTube và đọc các trang lời,
// hai việc trang web không được phép làm. Trợ lý chưa chạy thì trang mở nó qua link karaoke-vn://
// (người dùng bấm hoặc dán link mới mở, vì trình duyệt chỉ cho mở ứng dụng ngay sau một thao tác của người dùng).
import { HELPER, SCHEME } from './config.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export class HelperOff extends Error {}

async function ask(path, ms = 0) {
  let r;
  try { r = await fetch(HELPER + path, { cache: 'no-store', ...(ms ? { signal: AbortSignal.timeout(ms) } : {}) }); } catch {
    if (await blocked()) throw new Error('Trình duyệt đang chặn trang này nói chuyện với Trợ lý Karaoke trên máy bạn. Bấm biểu tượng ở đầu thanh địa chỉ, bật quyền truy cập mạng cục bộ hoặc ứng dụng trên thiết bị, rồi thử lại.');
    throw new HelperOff('Trợ lý Karaoke chưa chạy.');
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `Trợ lý báo lỗi ${r.status}.`), { waiting: d.waiting });
  return d;
}

/** Chrome hỏi quyền trước khi cho trang web nói chuyện với máy này; tên quyền khác nhau giữa các bản. */
async function blocked() {
  for (const name of ['loopback-network', 'local-network-access']) { try { if ((await navigator.permissions.query({ name })).state === 'denied') return true; } catch { /* bản này không có quyền đó */ } }
  return false;
}

/** 'ok', 'waiting' (chờ người dùng cho phép), 'off' (chưa chạy), hoặc lời báo lỗi. */
export async function ping() {
  try { await ask('/hello', 2000); return 'ok'; } catch (e) { return e.waiting ? 'waiting' : e instanceof HelperOff ? 'off' : e.message; }
}

/** Mở trợ lý. Chưa cài thì trình duyệt lặng lẽ bỏ qua. */
export function launch() { location.href = `${SCHEME}://mo`; }

let beat = null;
/** Trợ lý tự tắt khi lâu không ai hỏi tới: trang còn mở thì cứ ít lâu chào nó một lần. */
function keepAlive() { if (!beat) beat = setInterval(() => ping().then((s) => { if (s === 'off') { clearInterval(beat); beat = null; } }), 20000); }

/** Kết nối, mở trợ lý nếu cần. on.launching/on.waiting: báo cho người dùng; on.alive: ném lỗi nếu người dùng bấm Dừng. */
export async function connect(on = {}) {
  let s = await ping(), launched = false, until = Date.now() + 25000;
  if (s === 'off') { launch(); launched = true; on.launching?.(); }
  for (;;) {
    if (s === 'ok') { keepAlive(); return helper; }
    if (s === 'waiting') { on.waiting?.(); until = Math.max(until, Date.now() + 5000); }
    else if (s !== 'off') throw new Error(s);
    if (Date.now() > until) throw new HelperOff(launched ? 'Không mở được Trợ lý Karaoke.' : 'Trợ lý Karaoke chưa chạy.');
    on.alive?.();
    await wait(700);
    s = await ping();
  }
}

async function poll(path, progress) {
  for (;;) {
    const d = await ask(path);
    if (d.state === 'error') throw new Error(d.error);
    if (d.state === 'done') return d;
    progress?.(d.progress ?? null, d.note);
    await wait(600);
  }
}

const helper = {
  async song(vid, progress) {
    const d = await poll(`/song?v=${vid}`, progress), file = async (kind) => { const r = await fetch(`${HELPER}/file?v=${vid}&kind=${kind}`); if (!r.ok) throw new Error('Không đọc được file từ trợ lý.'); return r.blob(); };
    return { title: d.title, artist: d.artist, audio: await file('audio'), image: d.image ? await file('image') : null };
  },
  /** Trang đã cất bài vào thư mục Karaoke: trợ lý xoá bản tạm của nó. */
  done: (vid) => ask(`/done?v=${vid}`).catch(() => {}),
  async lyrics(vid, title, artist) { const d = await poll('/lyrics?' + new URLSearchParams({ v: vid || '', title: title || '', artist: artist || '' })); return { found: d.found, failed: d.failed }; },
};

/** Mã video 11 ký tự, hoặc null nếu không phải link YouTube. */
export function videoId(link) {
  link = (link || '').trim();
  let u;
  try { u = new URL(link.includes('://') ? link : 'https://' + link); } catch { return null; }
  const host = u.hostname.toLowerCase(), parts = u.pathname.split('/').filter(Boolean);
  if (!/^https?:$/.test(u.protocol) || !/^(?:(?:www|m|music)\.)?youtube\.com$|^(?:www\.)?youtu\.be$/.test(host)) return null;
  const id = host.endsWith('youtu.be') ? parts[0] : ['shorts', 'live', 'embed', 'v'].includes(parts[0]) ? parts[1] : u.searchParams.get('v');
  return /^[\w-]{11}$/.test(id || '') ? id : null;
}

/** Link tải trợ lý từ mục Releases của repo GitHub chứa trang này. */
export async function downloads(repo) {
  if (!repo) return [];
  const base = `https://github.com/${repo}/releases/latest/download/`, ua = navigator.userAgent;
  if (/Windows/.test(ua)) return [{ label: 'Tải Trợ lý cho Windows', url: base + 'Tro-ly-Karaoke-Windows.exe', os: 'win' }];
  if (/Macintosh/.test(ua)) {
    let arm = true;
    try { arm = (await navigator.userAgentData?.getHighEntropyValues(['architecture']))?.architecture !== 'x86'; } catch { /* không rõ: đa số máy Mac mới là chip Apple */ }
    const apple = { label: 'Tải Trợ lý cho Mac chip Apple (M1 trở lên)', url: base + 'Tro-ly-Karaoke-Mac-Apple-Silicon.zip', os: 'mac' }, intel = { label: 'Mac chip Intel', url: base + 'Tro-ly-Karaoke-Mac-Intel.zip', os: 'mac' };
    return arm ? [apple, intel] : [{ ...intel, label: 'Tải Trợ lý cho Mac chip Intel' }, { ...apple, label: 'Mac chip Apple' }];
  }
  return [];
}
