// Closed-eye check. The model runs inside this page.
import { FaceLandmarker } from './vendor/mediapipe/vision_bundle.mjs';

const CLOSED = 0.5, MIN_FACE = 0.035;
const url = path => new URL(path, import.meta.url).href;

// The 14 MB engine is stored compressed; unpack it here.
async function engine() {
  const response = await fetch(url('vendor/mediapipe/vision_wasm_internal.wasm.gz'));
  if (!response.ok) throw new Error(`Face engine missing (${response.status})`);
  let file = await response.blob();
  const [a, b] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (a === 0x1f && b === 0x8b) file = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  return URL.createObjectURL(new Blob([file], { type: 'application/wasm' }));
}

export async function createEyeChecker() {
  const wasmBinaryPath = await engine();
  const model = await FaceLandmarker.createFromOptions(
    { wasmLoaderPath: url('vendor/mediapipe/vision_wasm_internal.js'), wasmBinaryPath },
    { baseOptions: { modelAssetPath: url('models/face_landmarker.task'), delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 10, outputFaceBlendshapes: true });
  URL.revokeObjectURL(wasmBinaryPath);
  const canvas = new OffscreenCanvas(1, 1), ctx = canvas.getContext('2d', { willReadFrequently: true });

  const look = (image, x, y, w, h, side) => {
    const zoom = side / Math.max(w, h);
    canvas.width = Math.round(w * zoom); canvas.height = Math.round(h * zoom);
    ctx.drawImage(image, x, y, w, h, 0, 0, canvas.width, canvas.height);
    const found = model.detect(ctx.getImageData(0, 0, canvas.width, canvas.height));
    return found.faceLandmarks.map((marks, i) => {
      const xs = marks.map(m => x + m.x * w), ys = marks.map(m => y + m.y * h);
      const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
      const score = Object.fromEntries(found.faceBlendshapes[i].categories.map(c => [c.categoryName, c.score]));
      return { cx: (left + right) / 2, cy: (top + bottom) / 2, size: Math.max(right - left, bottom - top),
               closed: Math.min(score.eyeBlinkLeft || 0, score.eyeBlinkRight || 0) };
    });
  };

  return {
    check(image) {
      const { width: W, height: H } = image, long = Math.max(W, H), cols = W >= H ? 3 : 2, rows = W >= H ? 2 : 3;
      const seen = look(image, 0, 0, W, H, 1024), w = W / (cols - (cols - 1) * 0.3), h = H / (rows - (rows - 1) * 0.3);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) seen.push(...look(image, c * w * 0.7, r * h * 0.7, w, h, 768));
      const faces = [];
      for (const face of seen) {
        if (face.size < MIN_FACE * long || faces.some(f => Math.hypot(f.cx - face.cx, f.cy - face.cy) < Math.max(f.size, face.size) * 0.5)) continue;
        const side = face.size * 2, x = Math.max(0, face.cx - side / 2), y = Math.max(0, face.cy - side / 2);
        const close = look(image, x, y, Math.min(side, W - x), Math.min(side, H - y), 512)
          .sort((a, b) => Math.hypot(a.cx - face.cx, a.cy - face.cy) - Math.hypot(b.cx - face.cx, b.cy - face.cy))[0];
        if (close) faces.push({ ...face, closed: close.closed });       // a face must be confirmed in close-up
      }
      return { faces: faces.length, closed: faces.filter(f => f.closed >= CLOSED).length };
    },
    close: () => model.close(),
  };
}
