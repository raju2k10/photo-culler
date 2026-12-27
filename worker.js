import { analyseGray, captureInfo, toGray, exposureShift, applyExposure, jpegMetadata, withMetadata } from './core.js';

const SIDE = 2000;
const draw = (image, w, h) => {
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, w, h);
  return ctx;
};

const jobs = {
  async analyse({ file, wantImage }) {
    const full = await createImageBitmap(file);
    const scale = Math.min(1, SIDE / Math.max(full.width, full.height));
    const w = Math.max(1, Math.round(full.width * scale)), h = Math.max(1, Math.round(full.height * scale));
    const ctx = draw(full, w, h);
    full.close();
    const result = analyseGray(toGray(ctx.getImageData(0, 0, w, h).data), w, h);
    const info = captureInfo(new Uint8Array(await file.slice(0, 262144).arrayBuffer()));
    const small = Math.min(1, 480 / Math.max(w, h));
    const thumb = await draw(ctx.canvas, Math.max(1, Math.round(w * small)), Math.max(1, Math.round(h * small))).canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    return { result: { ...result, ...info, thumb }, image: wantImage ? ctx.canvas.transferToImageBitmap() : null };
  },
  // Returns null when no correction is needed: the page then saves an exact copy of the original.
  async correct({ file }) {
    const raw = await createImageBitmap(file, { colorSpaceConversion: 'none' });
    const { width: w, height: h } = raw, ctx = draw(raw, w, h);
    raw.close();
    const pixels = ctx.getImageData(0, 0, w, h), ev = exposureShift(pixels.data);
    if (Math.abs(ev) <= 0.005) return { blob: null };
    applyExposure(pixels.data, ev);
    ctx.putImageData(pixels, 0, 0);
    const jpeg = new Uint8Array(await (await ctx.canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 })).arrayBuffer());
    const parts = jpegMetadata(new Uint8Array(await file.arrayBuffer()));
    return { blob: new Blob(withMetadata(jpeg, parts), { type: 'image/jpeg' }) };
  },
};

onmessage = async ({ data }) => {
  try {
    const value = await jobs[data.job](data);
    postMessage({ id: data.id, value }, value.image ? [value.image] : []);
  } catch (error) {
    postMessage({ id: data.id, error: error.message || String(error) });
  }
};
