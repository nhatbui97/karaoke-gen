// Từ những gì nghe được và lời bài hát: chọn lời, căn giờ, bù điệp khúc, quyết định cắt đầu cuối, viết báo cáo.
import { Heard, rate, align, dictate, report } from './align.js';
import { parse, isTimed, lineText, readOffset } from './lyrics.js';
import { decide, isSpeech, sharedEdges, shift } from './trim.js';
import { FRAME } from './audio.js';

export const MATCH = 0.22; // dưới mức này là lời của bài khác
export const grade = (s) => (s >= 0.42 ? 'khớp tốt' : s >= 0.32 ? 'khá khớp' : s >= MATCH ? 'khớp một phần' : 'không khớp');

/** Chấm từng bản lời theo tiếng hát thật, cao xuống thấp. */
export function judge(heard, found) {
  const H = heard instanceof Heard ? heard : new Heard(heard), out = [];
  for (const f of found) { try { out.push({ ...f, score: rate(H, parse(f.text)) }); } catch { /* lời dài hơn bài: chắc chắn không phải bài này */ } }
  return out.sort((a, b) => b.score - a.score);
}

/** p: words (ô lời), heard { lp, V, vocab } (bỏ trống nếu lời đã đủ giờ), x16, levels, total, cutA/cutB (giờ bạn đặt, null là tự động),
 *  autoCut, print, prints (dấu vân tay bài này và các bài khác), found/failed (kết quả tìm lời khi ô lời trống). */
export function arrange(p) {
  let lines = parse(p.words), byMachine = !lines.length, about = '', ranked = null, res;
  const head = p.cutA === null, foot = p.cutB === null;
  let a0 = head ? 0 : Math.round(p.cutA / FRAME) * FRAME, b0 = foot ? p.total : p.cutB;
  const base = readOffset(p.words);
  for (const l of lines) { // giờ trong LRC tính theo file gốc sau khi cắt; đổi về mốc của phần đang căn
    if (l.start !== undefined) l.start += base - a0;
    for (const w of l.words) if (w.start !== undefined) { w.start += base - a0; w.end += base - a0; }
  }
  if (lines.length && lines.every(isTimed)) res = { lines, filled: [], missing: [], bits: [] };
  else {
    const H = new Heard({ ...p.heard, x16: p.x16 }).slice(a0, b0);
    if (byMachine) {
      ranked = judge(H, p.found ?? []);
      const top = ranked[0];
      if (top && top.score >= MATCH) {
        lines = parse(top.text); byMachine = false;
        about = `Lời lấy từ ${top.source} (${grade(top.score)} với tiếng hát).${top.url ? ' ' + top.url : ''}`;
        if (top.score < 0.32) about += '\nBản này chỉ khớp một phần, hãy đọc lại hoặc chọn bản khác trong danh sách.';
      } else about = `${top ? 'Có tìm thấy lời nhưng không bản nào khớp với tiếng hát' : 'Không tìm thấy lời trên mạng'}, nên máy đã tự nghe. Lời này là bản nháp và sẽ sai nhiều chữ: hãy sửa trong ô lời rồi chạy lại.`;
      if (p.failed?.length) about += `\nNguồn không đọc được: ${p.failed.join(', ')}.`;
    }
    res = byMachine ? dictate(H) : align(H, lines);
  }
  const spans = (xs) => xs.map(([x, y]) => [x + a0, y + a0]), filled = spans(res.filled), missing = spans(res.missing), bits = spans(res.bits);
  lines = shift(res.lines, -a0, p.total + 1);
  let cuts = [];
  if (p.autoCut && (head || foot)) {
    const d = decide({ ...p.levels, total: p.total, talk: isSpeech(p.x16), lines, byMachine, head, foot, shared: p.print && p.prints?.length ? sharedEdges(p.print, p.prints) : [0, 0] });
    lines = d.lines; cuts = d.why;
    if (head) a0 = d.start;
    if (foot) b0 = d.end;
  }
  const words = ranked ? lines.map(lineText).join('\n') : null;
  lines = shift(lines, a0, b0 - a0);
  if (!lines.length) throw new Error('Không còn câu nào trong phần giữ lại. Hãy xem lại chỗ cắt.');
  const left = missing.map(([x, y]) => [Math.max(x, a0) - a0, Math.min(y, b0) - a0]).filter(([x, y]) => y - x > 2);
  const note = [];
  if (cuts.length) note.push(`Đã tự cắt ${cuts.join(' và ')}. Nếu cắt nhầm: đặt lại giờ ở thẻ Cắt bài rồi chạy lại.`);
  if (left.some(([x, y]) => x < 5 || y > b0 - a0 - 5)) note.push('Có tiếng nói ngoài lời ở sát đầu hoặc cuối. Nếu là quảng cáo, hãy đặt giờ ở thẻ Cắt bài rồi chạy lại.');
  if (about) note.push(about);
  note.push(report({ lines, missing: left, filled: filled.map(([x, y]) => [Math.max(0, x - a0), y - a0]), bits: bits.filter(([x, y]) => x >= a0 && y <= b0).map(([x, y]) => [x - a0, y - a0]) }));
  return { lines, start: a0, end: b0, words, ranked, note: note.join('\n\n') };
}
