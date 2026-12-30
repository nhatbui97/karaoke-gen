// Việc tính toán không cần model, để trang không bị đứng.
import { arrange, judge } from './arrange.js';

onmessage = ({ data }) => {
  try { postMessage({ type: 'done', result: data.job === 'judge' ? judge({ ...data.heard, x16: data.x16 }, data.found) : arrange(data) }); }
  catch (e) { console.error(e); postMessage({ type: 'error', text: e.message || String(e) }); }
};
