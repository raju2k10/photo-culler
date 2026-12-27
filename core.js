// Pure image maths: no browser APIs, no network. Same method as web_ui_v2.py.
export const BLOWN_MAX = 0.25, BLACK_FRAME_P995 = 40;
export const STRICTNESS = { relaxed: 3.0, normal: 2.2, strict: 1.6 };
const GRAIN_GRADIENT = [0.1071, 0.0302];

export function percentile(values, p) {
  const a = Float32Array.from(values).sort();
  const i = (a.length - 1) * p / 100, lo = Math.floor(i);
  return a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (i - lo);
}

export function toGray(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++)
    out[j] = Math.round(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]);
  return out;
}

export function resizeArea(src, w, h, W, H) {
  const pass = (a, n, m, lines, get, put) => {
    const step = n / m;
    for (let x = 0; x < m; x++) {
      const from = x * step, to = Math.min(n, from + step);
      const first = Math.floor(from), last = Math.min(n - 1, Math.ceil(to) - 1);
      for (let y = 0; y < lines; y++) {
        let sum = 0;
        for (let k = first; k <= last; k++) sum += a[get(k, y)] * (Math.min(k + 1, to) - Math.max(k, from));
        put(x, y, sum / (to - from));
      }
    }
  };
  const mid = new Float32Array(W * h), out = new Float32Array(W * H);
  pass(src, w, W, h, (k, y) => y * w + k, (x, y, v) => { mid[y * W + x] = v; });
  pass(mid, h, H, W, (k, x) => k * W + x, (y, x, v) => { out[y * W + x] = v; });
  return out;
}

const mirror = (i, n) => { while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i; return i; };

function gaussian(src, w, h, sigma) {
  const r = Math.round(sigma * 8 + 1) >> 1, k = [];
  let total = 0;
  for (let i = -r; i <= r; i++) { k.push(Math.exp(-i * i / (2 * sigma * sigma))); total += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= total;
  const mid = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      if (x >= r && x < w - r) for (let i = -r; i <= r; i++) s += src[row + x + i] * k[i + r];
      else for (let i = -r; i <= r; i++) s += src[row + mirror(x + i, w)] * k[i + r];
      mid[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) for (let i = -r; i <= r; i++) {
    const from = mirror(y + i, h) * w, to = y * w, f = k[i + r];
    for (let x = 0; x < w; x++) out[to + x] += mid[from + x] * f;
  }
  return out;
}

function gradient(gray, w, h, sigma) {
  const s = gaussian(gray, w, h, sigma), gx = new Float32Array(s.length), gy = new Float32Array(s.length), mag = new Float32Array(s.length);
  for (let y = 0; y < h; y++) {
    const u = mirror(y - 1, h) * w, m = y * w, d = mirror(y + 1, h) * w;
    for (let x = 0; x < w; x++) {
      const l = mirror(x - 1, w), r = mirror(x + 1, w), i = m + x;
      gx[i] = (s[u + r] - s[u + l] + 2 * (s[m + r] - s[m + l]) + s[d + r] - s[d + l]) / 8;
      gy[i] = (s[d + l] - s[u + l] + 2 * (s[d + x] - s[u + x]) + s[d + r] - s[u + r]) / 8;
      mag[i] = Math.hypot(gx[i], gy[i]);
    }
  }
  return { gx, gy, mag };
}

function grainLevel(g, w, h, b = 16) {
  const valid = [];
  for (let by = 0; by + b <= h; by += b) for (let bx = 0; bx + b <= w; bx += b) {
    let level = 0, energy = 0;
    for (let y = by; y < by + b; y++) {
      const m = y * w, u = mirror(y - 1, h) * w, d = mirror(y + 1, h) * w;
      for (let x = bx; x < bx + b; x++) {
        const l = mirror(x - 1, w), r = mirror(x + 1, w);
        level += g[m + x];
        energy += Math.abs(g[u + l] + g[u + r] + g[d + l] + g[d + r] - 2 * (g[u + x] + g[d + x] + g[m + l] + g[m + r]) + 4 * g[m + x]);
      }
    }
    level /= b * b;
    if (level > 12 && level < 243) valid.push(energy / (b * b) * Math.sqrt(Math.PI / 2) / 6);
  }
  return valid.length >= 20 ? percentile(valid, 10) : 0;
}

// Blur radius in pixels of the sharpest area. `best` is the sharpest edge direction, `worst` the softest:
// focus blur raises both, camera shake raises only `worst`. null = no usable edges.
export function blurRadius(gray, w, h, grid = 4) {
  let grain = grainLevel(gray, w, h), pixel = 1;
  while (grain > 4 && Math.max(w, h) > 700) {
    const W = Math.max(1, Math.round(w / 2)), H = Math.max(1, Math.round(h / 2));
    gray = resizeArea(gray, w, h, W, H); w = W; h = H; pixel *= 2;
    grain = grainLevel(gray, w, h);
  }
  const s1 = 1.5, s2 = 3, fine = gradient(gray, w, h, s1).mag, { gx, gy, mag: coarse } = gradient(gray, w, h, s2);
  const gf = (grain * GRAIN_GRADIENT[0]) ** 2, gc = (grain * GRAIN_GRADIENT[1]) ** 2;
  const limit = Math.max(1.5, 8 * Math.sqrt(gc)), sharpest = {};
  for (let r = 0; r < grid; r++) for (let c = 0; c < grid; c++) {
    const ratios = [[], [], [], []];
    const y1 = Math.floor((r + 1) * h / grid), x1 = Math.floor((c + 1) * w / grid);
    for (let y = Math.floor(r * h / grid); y < y1; y++) for (let x = Math.floor(c * w / grid); x < x1; x++) {
      const i = y * w + x, v = coarse[i];
      if (v <= limit) continue;
      let peak = v;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) peak = Math.max(peak, coarse[yy * w + xx]);
      if (v < peak * 0.98) continue;
      const angle = (Math.atan2(gy[i], gx[i]) + Math.PI) % Math.PI;
      const ratio = Math.sqrt(Math.max(fine[i] ** 2 - gf, 0)) / Math.sqrt(v * v - gc);
      ratios[Math.round(angle / (Math.PI / 4)) % 4].push(Math.min(s2 / s1, Math.max(1.0001, ratio)));
    }
    ratios.forEach((list, d) => {
      if (list.length < 25) return;
      const t = percentile(list, 75), sigma = Math.sqrt(Math.max(0, (s2 ** 2 - (t * s1) ** 2) / (t * t - 1)));
      sharpest[d] = Math.min(sigma, sharpest[d] ?? sigma);
    });
  }
  const all = Object.values(sharpest);
  return all.length ? { best: Math.min(...all) * pixel, worst: Math.max(...all) * pixel } : null;
}

// ---- Bursts: frames taken within moments of each other that still show the same scene, even if the camera moved a little ----
const TINY = 32, MAX_SHIFT = 6;
export const tiny = (gray, w, h) => resizeArea(gray, w, h, TINY, TINY);

export function similarity(a, b) {
  let best = -1;
  for (let dy = -MAX_SHIFT; dy <= MAX_SHIFT; dy++) for (let dx = -MAX_SHIFT; dx <= MAX_SHIFT; dx++) {
    let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
    for (let y = Math.max(0, dy); y < TINY + Math.min(0, dy); y++) for (let x = Math.max(0, dx); x < TINY + Math.min(0, dx); x++) {
      const p = a[y * TINY + x], q = b[(y - dy) * TINY + x - dx];
      n++; sa += p; sb += q; aa += p * p; bb += q * q; ab += p * q;
    }
    const spread = Math.sqrt((aa - sa * sa / n) * (bb - sb * sb / n));
    if (spread > 1) best = Math.max(best, (ab - sa * sb / n) / spread);
  }
  return best;
}

const BURST_GAP = 3000, SAME_WITH_TIME = 0.85, SAME_WITHOUT_TIME = 0.95;
export function findBursts(rows) {
  const order = rows.filter(r => r.tiny).sort((a, b) =>
    (a.camera || '').localeCompare(b.camera || '') || (a.time ?? Infinity) - (b.time ?? Infinity) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const groups = [];
  let previous;
  for (const r of order) {
    const group = groups.at(-1), timed = previous && previous.time != null && r.time != null;
    const close = previous && previous.camera === r.camera && previous.wide === r.wide && (timed ? r.time - previous.time <= BURST_GAP : previous.time == null && r.time == null);
    const limit = timed ? SAME_WITH_TIME : SAME_WITHOUT_TIME;
    // Must also match the first frame, so a slow pan does not chain into one endless burst.
    if (close && similarity(previous.tiny, r.tiny) >= limit && similarity(group[0].tiny, r.tiny) >= limit) group.push(r); else groups.push([r]);
    previous = r;
  }
  return groups;
}

export function analyseGray(gray, w, h) {
  const histogram = new Uint32Array(256);
  let blown = 0, dark = 0;
  for (const v of gray) { histogram[v]++; if (v >= 250) blown++; if (v <= 5) dark++; }
  let p995 = 0;
  for (let seen = 0; p995 < 255 && (seen += histogram[p995]) < gray.length * 0.995;) p995++;
  return { blur: blurRadius(gray, w, h), tiny: tiny(gray, w, h), wide: w > h, blown: blown / gray.length, dark: dark / gray.length, p995 };
}

// ---- Faces ----
const CLOSED = 0.5, HALF = 0.38, DARK_FACE = 55;
export function judgeFaces(faces, strictness) {
  if (!faces.length) return { faces: 0, closed: 0, half: 0, soft: false, darkFace: false, smile: 0, talking: false };
  const largest = Math.max(...faces.map(f => f.size));
  const people = faces.filter(f => f.size >= largest * 0.4), main = faces.filter(f => f.size >= largest * 0.7);   // ignore passers-by
  const shut = f => Math.min(f.left, f.right) >= CLOSED;
  const half = f => f.size >= 110 && !shut(f) && ((f.left + f.right) / 2 >= HALF || (!f.turned && Math.max(f.left, f.right) >= 0.6));
  const measured = main.filter(f => f.blur != null);
  // Features of a large face are naturally softer in pixels, so the limit grows with the face.
  const soft = f => f.blur > Math.max(STRICTNESS[strictness] * 1.15, f.size * FACE_SOFTNESS);
  return {
    faces: people.length, closed: people.filter(shut).length, half: people.filter(half).length,
    soft: measured.length > 0 && measured.every(soft), faceBlur: measured.length ? Math.min(...measured.map(f => f.blur)) : null,
    darkFace: main.every(f => f.light < DARK_FACE),
    smile: main.reduce((t, f) => t + f.smile, 0) / main.length, talking: main.some(f => f.jaw > 0.3 && f.smile < 0.3),
  };
}
export const FACE_SOFTNESS = 0.0065;

// opts: blur, shake, blown, black, duplicates, eyes, focus, darkfaces (booleans), strictness, perBurst (1 to 3).
export function decide(rows, opts) {
  const max = STRICTNESS[opts.strictness];
  for (const r of rows) {
    if (r.verdict) continue;
    Object.assign(r, r.found ? judgeFaces(r.found, opts.strictness) : {});
    const why = [], doubt = [];
    if (r.p995 < BLACK_FRAME_P995) { if (opts.black) why.push('almost completely black'); }
    else if (r.blur && r.blur.worst > max) {
      const shaken = r.blur.best <= max / 2;
      if (shaken ? opts.shake : opts.blur) why.push(shaken ? 'camera shake or movement' : 'blurry');
    } else if (!r.blur && (opts.blur || opts.shake)) doubt.push('too soft, plain or grainy to judge sharpness');
    if (opts.blown && r.blown > BLOWN_MAX) why.push(`${Math.round(r.blown * 100)}% blown out`);
    const count = n => r.faces > 1 ? `${n} of ${r.faces} people: ` : '';
    if (opts.eyes && r.closed) doubt.push(`${count(r.closed)}eyes closed`);
    else if (opts.eyes && r.half) doubt.push(`${count(r.half)}eyes half closed`);
    if (opts.focus && r.soft) doubt.push('face out of focus');
    if (opts.darkfaces && r.darkFace) doubt.push('face very dark');
    if (why.length) { r.verdict = 'reject'; r.reason = why.join(', '); }
    else { r.verdict = doubt.length ? 'check' : 'keep'; r.reason = doubt.join(', '); }
    r.penalty = (opts.eyes ? (r.closed || 0) * 10 + (r.half || 0) * 4 : 0) + (opts.focus && r.soft ? 6 : 0) + (opts.darkfaces && r.darkFace ? 2 : 0)
      + (r.blur ? r.blur.worst / max : 3) + (r.faceBlur != null ? r.faceBlur / max : 0) + (r.talking ? 0.5 : 0) - (r.smile || 0) * 0.6;
  }
  if (!opts.duplicates) return;
  let number = 0;
  for (const group of findBursts(rows)) {
    if (group.length < 2) continue;
    number++;
    group.forEach(r => { r.burst = number; });
    const usable = group.filter(r => r.verdict !== 'reject').sort((a, b) => a.penalty - b.penalty);
    const good = usable.filter(r => r.verdict === 'keep'), chosen = (good.length ? good : usable).slice(0, opts.perBurst);
    for (const r of usable) if (!chosen.includes(r)) { r.reason = [r.reason, `better frame: ${chosen[0].name}`].filter(Boolean).join(', '); r.verdict = 'duplicate'; }
  }
}

// ---- Small exposure correction on lightness only, limited so highlights are not pushed into clipping ----
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const GAMMA = Uint8ClampedArray.from({ length: 4097 }, (_, i) => { const c = i / 4096; return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); });
const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
const inverse = t => t > 0.206893 ? t * t * t : (t - 16 / 116) / 7.787;
const encode = v => GAMMA[v <= 0 ? 0 : v >= 1 ? 4096 : Math.round(v * 4096)];
const lightness = y => (y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y) * 2.55;

export function exposureShift(rgba) {
  const sample = [], step = Math.max(1, Math.floor(rgba.length / 4 / 400000)) * 4;
  for (let i = 0; i < rgba.length; i += step)
    sample.push(lightness(0.212671 * LINEAR[rgba[i]] + 0.71516 * LINEAR[rgba[i + 1]] + 0.072169 * LINEAR[rgba[i + 2]]));
  const share = test => sample.filter(test).length / sample.length;
  const median = percentile(sample, 50), wanted = Math.log2(118 / Math.max(median, 1));
  if (median > 178 && share(v => v <= 5) < 0.03) return Math.max(-0.25, wanted);
  if (!(median < 82 && share(v => v >= 250) < 0.03)) return 0;
  const clip = share(v => v >= 254), top = Math.min(254, percentile(sample, 99.5) + 3), p = percentile(sample, 99.5);
  for (let ev = Math.min(0.25, wanted); ev > 0.005; ev /= 2)
    if (share(v => v * 2 ** ev >= 254) <= clip + 0.005 && Math.min(255, p * 2 ** ev) <= top) return ev;
  return 0;
}

export function applyExposure(rgba, ev) {
  const gain = 2 ** ev;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = LINEAR[rgba[i]], g = LINEAR[rgba[i + 1]], b = LINEAR[rgba[i + 2]];
    const fx = f((0.412453 * r + 0.35758 * g + 0.180423 * b) / 0.950456), Y = 0.212671 * r + 0.71516 * g + 0.072169 * b;
    const fy = f(Y), fz = f((0.019334 * r + 0.119193 * g + 0.950227 * b) / 1.088754);
    const y2 = (Math.min(255, lightness(Y) * gain) / 2.55 + 16) / 116, shift = y2 - fy;
    const x = inverse(fx + shift) * 0.950456, y = inverse(y2), z = inverse(fz + shift) * 1.088754;
    rgba[i] = encode(3.240479 * x - 1.53715 * y - 0.498535 * z);
    rgba[i + 1] = encode(-0.969256 * x + 1.875991 * y + 0.041556 * z);
    rgba[i + 2] = encode(0.055648 * x - 0.204043 * y + 1.057311 * z);
  }
}

// The browser has already turned the pixels upright, so the EXIF rotation must be reset to "normal".
function upright(segment) {
  if (segment[1] !== 0xe1) return segment;
  try {
    const v = new DataView(segment.buffer, 10), little = v.getUint16(0) === 0x4949, ifd = v.getUint32(4, little);
    for (let n = v.getUint16(ifd, little), at = ifd + 2; n--; at += 12) if (v.getUint16(at, little) === 0x0112) v.setUint16(at + 8, 1, little);
  } catch { /* damaged EXIF: keep as it is */ }
  return segment;
}

// EXIF and colour profile segments of a JPEG, so a corrected copy keeps its camera data.
export function jpegMetadata(bytes) {
  const parts = [];
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return parts;
  for (let i = 2; i + 4 < bytes.length && bytes[i] === 0xff && bytes[i + 1] !== 0xda;) {
    const size = 2 + (bytes[i + 2] << 8) + bytes[i + 3], tag = String.fromCharCode(...bytes.subarray(i + 4, i + 15));
    if ((bytes[i + 1] === 0xe1 && tag.startsWith('Exif')) || (bytes[i + 1] === 0xe2 && tag === 'ICC_PROFILE')) parts.push(upright(bytes.slice(i, i + size)));
    i += size;
  }
  return parts;
}

// Capture time (with fractions of a second when the camera wrote them) and camera model.
export function captureInfo(bytes) {
  try {
    const segment = jpegMetadata(bytes).find(p => p[1] === 0xe1);
    if (!segment) return {};
    const v = new DataView(segment.buffer, 10), little = v.getUint16(0) === 0x4949, u16 = o => v.getUint16(o, little), u32 = o => v.getUint32(o, little);
    const read = ifd => {
      const tags = {};
      for (let n = u16(ifd), at = ifd + 2; n--; at += 12) {
        const type = u16(at + 2), size = u32(at + 4);
        if (type === 2) { const from = size > 4 ? u32(at + 8) : at + 8; tags[u16(at)] = String.fromCharCode(...segment.subarray(10 + from, 10 + from + size)).replace(/\0.*$/s, '').trim(); }
        else if (type === 4) tags[u16(at)] = u32(at + 8);
      }
      return tags;
    };
    const main = read(u32(4)), exif = main[0x8769] ? read(main[0x8769]) : {};
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(exif[0x9003] || main[0x0132] || '');
    const time = m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) + Number(`0.${/^\d+/.exec(exif[0x9291] || '')?.[0] || 0}`) * 1000 : null;
    return { camera: main[0x0110] || '', time };
  } catch { return {}; }
}
export function withMetadata(jpeg, parts) {
  let start = 2;                                      // drop the encoder's own profile when we have the original
  const out = [jpeg.subarray(0, 2), ...parts];
  while (jpeg[start] === 0xff && jpeg[start + 1] >= 0xe0 && jpeg[start + 1] <= 0xef) {
    const size = 2 + (jpeg[start + 2] << 8) + jpeg[start + 3];
    if (jpeg[start + 1] !== 0xe2 && !(jpeg[start + 1] === 0xe0 && parts.length)) out.push(jpeg.subarray(start, start + size));
    start += size;
  }
  return [...out, jpeg.subarray(start)];
}
