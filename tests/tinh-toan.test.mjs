// Chạy: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Heard, rate, align, report, dictate } from '../public/js/align.js';
import { parse, lineText, toLrc, isTimed, isAdlib, spoken } from '../public/js/lyrics.js';
import { arrange } from '../public/js/arrange.js';
import { decide, parseTime, fmt, level, isSpeech, shift } from '../public/js/trim.js';
import { resample, stft, istft, crop, CHUNK } from '../public/js/audio.js';
import { tidy, merge, guessNames } from '../public/js/find.js';
import { videoId } from '../public/js/helper.js';

// tín hiệu giả với lời tự đặt; giờ đúng lấy từ bản Python đã chạy với nhạc thật
const m = JSON.parse(fs.readFileSync(new URL('mau.json', import.meta.url))), raw = gunzipSync(fs.readFileSync(new URL('mau.bin.gz', import.meta.url)));
const lp = Float32Array.from(new Int8Array(raw.buffer, raw.byteOffset, m.T * m.V), (x) => x / 8), env = raw.subarray(m.T * m.V);
const x16 = Float32Array.from({ length: m.n * 160 }, (_, i) => (env[Math.floor(i / 160)] ? 0.2 * Math.sin(i * 0.1) : 1e-4 * Math.sin(i)));
const heard = { lp, V: m.V, vocab: m.vocab }, H = new Heard({ ...heard, x16 });

test('căn chữ và bù điệp khúc giống bản Python', () => {
  const r = align(H, parse(m.text));
  assert.equal(r.lines.length, m.lines.length);
  r.lines.forEach((l, i) => { assert.equal(lineText(l), m.lines[i][0]); l.words.forEach((w, k) => assert.ok(Math.abs(w.start - m.lines[i][1][k][0]) < 0.06, `${lineText(l)} / ${w.text}`)); });
  assert.equal(r.filled.length, m.filled);
  assert.match(report(r), /Không có câu nào đáng ngờ/);
});

test('lời đúng được điểm cao hơn hẳn lời bài khác', () => {
  assert.ok(Math.abs(rate(H, parse(m.text)) - m.rate) < 0.03);
  assert.ok(rate(H, parse('Trăng treo đầu núi soi dòng suối bạc\nCon thuyền nan nhỏ trôi về bến xưa')) < 0.22);
});

test('LRC xuất ra đọc lại đúng giờ', () => {
  const a = align(H, parse(m.text)).lines, b = parse(toLrc(a));
  assert.ok(b.every(isTimed));
  b.forEach((l, i) => l.words.forEach((w, k) => assert.ok(Math.abs(w.start - a[i].words[k].start) < 0.006)));
});

test('cắt tay, tự chọn lời, tự nghe', () => {
  const quiet = { mix: new Float32Array(m.T * 0.4).fill(-20), beat: new Float32Array(m.T * 0.4).fill(-21), voc: new Float32Array(m.T * 0.4).fill(-60) };
  const p = { heard, x16, levels: quiet, total: m.T * 0.02, cutA: null, cutB: null, autoCut: true, print: null, prints: [], words: m.text };
  const whole = arrange(p), cut = arrange({ ...p, cutA: 20 });
  assert.equal(whole.start, 0);
  assert.equal(cut.start, 20);
  const w = whole.lines.at(-1).words[0].start, c = cut.lines.at(-1).words[0].start + 20;
  assert.ok(Math.abs(w - c) < 0.05);
  const auto = arrange({ ...p, words: '', found: [{ source: 'Sai', text: 'Trăng treo đầu núi soi dòng suối bạc\nCon thuyền nan nhỏ trôi về bến xưa' }, { source: 'Đúng', text: m.text }], failed: [] });
  assert.equal(auto.ranked[0].source, 'Đúng');
  assert.match(arrange({ ...p, words: '', found: [], failed: ['LRCLIB'] }).note, /bản nháp[\s\S]*LRCLIB/);
  assert.ok(dictate(H).lines.length > 5);
});

test('đọc lời: bỏ hợp âm, tên đoạn, ghi chú; hiểu x2 và số', () => {
  assert.deepEqual(parse('[Verse 1]\n[Am]Sáng nay [F]gió về\nAm F C G\nLên nửa tone\nĐK:\nNắng nghiêng (x2)').map(lineText), ['Sáng nay gió về', 'Nắng nghiêng', 'Nắng nghiêng']);
  assert.equal(spoken('1975,'), 'một nghìn chín trăm bảy mươi lăm');
  assert.ok(isAdlib('hoh-ooh-yeah') && isAdlib('eh-í-eh-em') && !isAdlib('yêu'));
  assert.equal(tidy('Verse 1\nCâu một\n\nCâu hai\nĐiệp khúc\nCâu ba'), 'Câu một\n\nCâu hai\n\nCâu ba');
});

test('tìm lời: gộp bản trùng', () => {
  const a = m.text, r = merge([{ source: 'A', text: a, weight: 1 }, { source: 'B', text: a + '\n', weight: 1.6 }]);
  assert.equal(r.length, 1); assert.equal(r[0].source, 'B');
  assert.deepEqual(guessNames('Bài Hát Hay (Official MV)'), ['Bài Hát Hay', '']);
});

test('cắt quảng cáo: có lời đọc không nhạc thì cắt, bài sạch thì không', () => {
  const n = 2400, rate0 = 20, beat = new Float32Array(n).fill(-18), voc = new Float32Array(n).fill(-70), lines = [];
  for (let t = 30; t < 110; t += 5) { lines.push({ words: [{ text: 'a', start: t, end: t + 3 }] }); voc.fill(-20, t * rate0, (t + 3) * rate0); }
  const clean = { mix: beat, beat, voc, total: n / rate0, talk: () => false, lines };
  assert.deepEqual(decide(clean).why, []);
  const b2 = beat.slice().fill(-70, 0, 160), v2 = voc.slice().fill(-20, 10, 140), m2 = beat.map((x, i) => Math.max(b2[i], v2[i]));
  const d = decide({ ...clean, mix: m2, beat: b2, voc: v2, talk: () => true });
  assert.ok(d.start >= 7 && d.start <= 8.5, String(d.start)); assert.equal(d.lines.length, lines.length);
  assert.equal(shift(lines, 31, 50)[0].words[0].start, 0);
});

test('tiếng ngân dài không bị coi là lời đọc', () => {
  const sung = Float32Array.from({ length: 80000 }, (_, i) => 0.2 * Math.sin(2 * Math.PI * 220 * i / 16000) + 0.1 * Math.sin(4 * Math.PI * 220 * i / 16000));
  assert.equal(isSpeech(sung)(0, 5), false);
});

test('âm thanh: phổ đi rồi về không đổi, đổi tần số giữ đúng nốt, cắt đúng mẫu', () => {
  const L = Float32Array.from({ length: CHUNK }, (_, i) => Math.sin(i * 0.05)), R = Float32Array.from({ length: CHUNK }, (_, i) => Math.cos(i * 0.11));
  const [l, r] = istft(stft(L, R));
  for (let i = 2000; i < CHUNK - 2000; i += 997) { assert.ok(Math.abs(l[i] - L[i]) < 1e-5); assert.ok(Math.abs(r[i] - R[i]) < 1e-5); }
  const y = resample(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(2 * Math.PI * 1000 * i / 48000)), 48000, 44100);
  for (let i = 5000; i < 40000; i += 991) assert.ok(Math.abs(y[i] - Math.sin(2 * Math.PI * 1000 * i / 44100)) < 1e-4);
  assert.equal(crop([L, R], 44100, 1, 3)[0].length, 88200);
  assert.ok(Math.abs(level([new Float32Array(4410).fill(0.1)], 44100)[0] + 20) < 1e-3);
});

test('giờ và link', () => {
  assert.equal(parseTime('1:02,5', 'x'), 62.5); assert.equal(parseTime('', 'x'), null); assert.throws(() => parseTime('1:75', 'x')); assert.equal(fmt(62.5), '1:02.5');
  for (const s of ['https://www.youtube.com/watch?v=abcdefghijk&list=1', 'youtu.be/abcdefghijk?si=2', 'https://music.youtube.com/watch?v=abcdefghijk', 'https://youtube.com/shorts/abcdefghijk']) assert.equal(videoId(s), 'abcdefghijk');
  for (const s of ['https://evil.com/watch?v=abcdefghijk', 'https://youtube.com.evil.com/watch?v=abcdefghijk', 'abc', '']) assert.equal(videoId(s), null);
});
