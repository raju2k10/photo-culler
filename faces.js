// Finds faces and measures eyes, focus, light and smile. The model runs inside this page.
import { blurRadius, percentile, toGray } from './core.js';
import { FaceLandmarker } from './vendor/mediapipe/vision_bundle.mjs';

const MIN_FACE = 0.035;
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

export async function createFaceChecker() {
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
      const at = n => ({ x: xs[n], y: ys[n] }), eyeA = at(33), eyeB = at(263), nose = at(1), mouth = at(17), brows = [at(105), at(334)];
      const half = Math.hypot(eyeA.x - nose.x, eyeA.y - nose.y) / Math.max(1, Math.hypot(eyeB.x - nose.x, eyeB.y - nose.y));
      const ix = [eyeA.x, eyeB.x, mouth.x], iy = [eyeA.y, eyeB.y, mouth.y, brows[0].y, brows[1].y];
      return { cx: (left + right) / 2, cy: (top + bottom) / 2, size: Math.max(right - left, bottom - top),
               left: score.eyeBlinkLeft || 0, right: score.eyeBlinkRight || 0, turned: half < 0.6 || half > 1.67,
               smile: ((score.mouthSmileLeft || 0) + (score.mouthSmileRight || 0)) / 2, jaw: score.jawOpen || 0,
               inner: [Math.min(...ix), Math.min(...iy), Math.max(...ix), Math.max(...iy)] };
    });
  };

  // Focus and light, measured only between brows and mouth so hair and background cannot influence it.
  const measure = (image, face) => {
    const [x1, y1, x2, y2] = face.inner.map(Math.round), x = Math.max(0, x1), y = Math.max(0, y1);
    const w = Math.min(image.width, x2) - x, h = Math.min(image.height, y2) - y;
    if (w < 8 || h < 8) return { light: 255, blur: null };
    canvas.width = w; canvas.height = h;
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
    const gray = toGray(ctx.getImageData(0, 0, w, h).data);
    return { light: percentile(gray, 90), blur: face.size >= 110 ? blurRadius(gray, w, h, 2)?.best ?? null : null };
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
        if (close) faces.push({ ...close, cx: face.cx, cy: face.cy, size: face.size, ...measure(image, close) });       // a face must be confirmed in close-up
      }
      return faces;
    },
    close: () => model.close(),
  };
}
