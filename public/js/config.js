// Nơi tải model. Muốn tự chứa model thì đổi HF sang địa chỉ của bạn (nhớ thêm tên miền đó vào connect-src trong vercel.json).
// sha là mã SHA-256: file tải về sai một byte cũng bị từ chối.
const HF = 'https://huggingface.co/phuongnse/';
export const MODELS = {
  separator: { url: HF + 'mel-roformer-kim-onnx/resolve/9151f81ee8e4f7dd96598dbeeb1b186b939911be/mel-roformer.fp16.onnx', size: 464050097, sha: 'adcbbb826f12453fbb86652b503242d565a9c81cdef1bca2fe0e54752eba91ef', name: 'model tách beat' },
  aligner: { url: HF + 'lyric-alignment-onnx/resolve/ec46b2179bfbe521e22c36d0c08bd3993c63fe71/model.onnx', size: 1275253998, sha: '02eda699db61269dc37620d3778fb8e8f88b67a95dbd1e0e60657dfc8afb6779', name: 'model căn chữ' },
  vocab: { url: HF + 'lyric-alignment-onnx/resolve/ec46b2179bfbe521e22c36d0c08bd3993c63fe71/vocab.json', size: 1169, sha: '4339e2cb5c97554f089fe317120e794efce3f7626ad205fb496d34bddd2c6ae7', name: 'bảng chữ' },
};
export const MODEL_CACHE = 'karaoke-models';
export const HELPER = 'http://127.0.0.1:8411';
export const SCHEME = 'karaoke-vn';
export const MAX_MINUTES = 20;
