import { decide } from './core.js';
import { Zip } from './zip.js';

const $ = id => document.getElementById(id);
const CHECKS = ['blur', 'shake', 'eyes', 'focus', 'duplicates', 'darkfaces', 'blown', 'black'];
const ZIP_LIMIT = 1.5e9;                            // start a new ZIP before one gets too big for the browser
const canUseFolders = 'showDirectoryPicker' in window;
const isPhoto = name => /\.(jpe?g|png)$/i.test(name) && !name.startsWith('.');
let photos = [], rows = [], running = false, cancelled = false, unsaved = false;

// ---- Choices, remembered in this browser only ----
try {
  const saved = JSON.parse(localStorage.getItem('culler') || '{}');
  for (const id of [...CHECKS, 'expose']) if (id in saved) $(id).checked = saved[id];
  for (const name of ['strictness', 'perBurst']) { const box = document.querySelector(`[name=${name}][value="${saved[name]}"]`); if (box) box.checked = true; }
} catch {}
const options = () => ({
  ...Object.fromEntries([...CHECKS, 'expose'].map(id => [id, $(id).checked])),
  strictness: document.querySelector('[name=strictness]:checked').value,
  perBurst: Number(document.querySelector('[name=perBurst]:checked').value),
});

function refresh() {
  const o = options();
  try { localStorage.setItem('culler', JSON.stringify(o)); } catch {}
  $('strictness').disabled = !(o.blur || o.shake || o.focus);
  $('burst').disabled = !o.duplicates;
  $('start').disabled = running || !photos.length || !CHECKS.some(id => o[id]);
  $('hint').textContent = !photos.length ? 'Choose a photo folder first.'
    : !CHECKS.some(id => o[id]) ? 'Tick at least one check.'
    : 'You review the picks before anything is saved.';
}
$('settings').addEventListener('change', refresh);

// ---- 1. Photos ----
function setPhotos(list, label) {
  photos = list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  $('folder').textContent = label;
  $('found').textContent = photos.length ? `${photos.length} photo${photos.length > 1 ? 's' : ''} ready` : 'No JPG or PNG photos in here. RAW files and subfolders are not read.';
  $('found').classList.toggle('problem', !photos.length);
  clearReview();
  refresh();
}
$('choose').onclick = async () => {
  if (!canUseFolders) return $('files').click();
  let folder;
  try { folder = await showDirectoryPicker({ id: 'photos', mode: 'read' }); }
  catch (e) { if (e.name !== 'AbortError') showError(`Could not open that folder: ${e.message}`); return; }
  $('found').textContent = 'Reading the folder…';
  const list = [];
  for await (const entry of folder.values()) if (entry.kind === 'file' && isPhoto(entry.name)) list.push({ name: entry.name, open: () => entry.getFile() });
  setPhotos(list, folder.name);
};
$('files').onchange = ({ target }) => {
  if (target.files.length) setPhotos([...target.files].filter(f => isPhoto(f.name)).map(f => ({ name: f.name, open: async () => f })), 'Selected photos');
};

// ---- Workers ----
function workerPool(size) {
  const waiting = [], idle = [], active = new Map(), workers = [];
  let id = 0;
  const next = () => { while (idle.length && waiting.length) { const w = idle.pop(), t = waiting.shift(); active.set(w, t); w.postMessage({ ...t.data, id: ++id }); } };
  const add = () => {
    const w = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
    const done = (settle, value) => { const t = active.get(w); active.delete(w); if (t) t[settle](value); };
    w.onmessage = ({ data }) => { data.error ? done('reject', new Error(data.error)) : done('resolve', data.value); idle.push(w); next(); };
    w.onerror = e => { done('reject', new Error(e.message || 'This photo could not be processed')); w.terminate(); add(); next(); };
    workers.push(w); idle.push(w);
  };
  for (let i = 0; i < size; i++) add();
  return { run: data => new Promise((resolve, reject) => { waiting.push({ data, resolve, reject }); next(); }), close: () => workers.forEach(w => w.terminate()) };
}
async function inParallel(items, size, task) {
  let i = 0;
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length && !cancelled) await task(items[i++]); }));
}

// ---- Output: a real folder, or ZIP downloads ----
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `culled_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
async function folderOutput(root) {
  const name = stamp(), base = await root.getDirectoryHandle(name, { create: true });
  return {
    place: `${root.name} / ${name}`,
    async save(sub, file, blob) {
      const dir = sub ? await base.getDirectoryHandle(sub, { create: true }) : base;
      const writer = await (await dir.getFileHandle(file, { create: true })).createWritable();
      try { await writer.write(blob); await writer.close(); } catch (e) { await writer.abort().catch(() => {}); throw e; }
    },
    finish() {},
  };
}
function zipOutput() {
  const name = stamp(); let zip = new Zip(), part = 1, queue = Promise.resolve();
  const download = () => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(zip.finish()), download: `${name}${part > 1 ? `_part${part}` : ''}.zip` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  return {
    place: `${name}.zip in your downloads`,
    save: (sub, file, blob) => {
      const job = queue.then(async () => {
        if (zip.count && zip.size + blob.size > ZIP_LIMIT) { download(); zip = new Zip(); part++; }
        await zip.add(`${name}/${sub ? `${sub}/` : ''}${file}`, blob);
      });
      queue = job.catch(() => {}); return job;
    },
    finish: download,
  };
}

// ---- 2. Run ----
function progress(text, done, total) { $('step').textContent = text; $('count').textContent = total ? `${done} of ${total}` : ''; $('bar').max = total || 1; total ? $('bar').value = done : $('bar').removeAttribute('value'); }
function showError(text) { $('error').textContent = text; $('error').hidden = !text; }

const poolSize = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
async function busy(task) {
  running = true; cancelled = false; refresh(); showError('');
  $('settings').disabled = true; $('save').disabled = true; $('progress').hidden = false;
  const pool = workerPool(poolSize);
  let lock;
  try { lock = await navigator.wakeLock?.request('screen').catch(() => null); await task(pool); }
  catch (e) { console.error(e); showError(`Something went wrong: ${e.message}`); }
  finally {
    pool.close(); lock?.release?.();
    running = false; $('settings').disabled = false; $('save').disabled = false; $('progress').hidden = true; $('stop').disabled = false; refresh(); summarise();
  }
}

$('start').onclick = () => busy(async pool => {
  const o = options(), found = photos.map(p => ({ name: p.name, open: p.open })), notes = [];
  clearReview();
  let faces, done = 0;
  try {
    if (o.eyes || o.focus || o.darkfaces) {
      progress('Loading the face checks…');
      try { const { createFaceChecker } = await import('./faces.js'); faces = await createFaceChecker(); }
      catch (e) { console.error(e); notes.push('The face checks could not start, so eyes, face focus and dark faces were not checked.'); }
    }
    progress('Checking photos', 0, found.length);
    await inParallel(found, poolSize, async row => {
      try {
        const { result, image } = await pool.run({ job: 'analyse', file: await row.open(), wantImage: !!faces });
        Object.assign(row, result);
        if (image) { try { row.found = faces.check(image); } finally { image.close(); } }
      } catch (e) { row.verdict = 'error'; row.reason = `could not read this photo: ${e.message}`; }
      progress('Checking photos', ++done, found.length);
    });
  } finally { faces?.close(); }
  if (cancelled) return showError('Stopped. Nothing was saved.');
  decide(found, o);
  rows = found; unsaved = true;
  showReview(notes);
});

$('save').onclick = async () => {
  let output;
  showError('');
  try { output = canUseFolders ? await folderOutput(await showDirectoryPicker({ id: 'output', mode: 'readwrite' })) : zipOutput(); }
  catch (e) { if (e.name !== 'AbortError') showError(`Could not use that output folder: ${e.message}`); return; }
  await busy(async pool => {
    const o = options(), chosen = rows.filter(r => choice(r) !== 'out'), used = new Set(), failed = new Map();
    for (const r of chosen) {                         // plan names first, so IMG.png and IMG.jpg cannot overwrite each other
      let name = r.name, n = 2;
      if (o.expose) name = name.replace(/\.png$/i, '.jpg');
      const [stem, ext] = [name.replace(/\.[^.]+$/, ''), name.match(/\.[^.]+$/)[0]];
      while (used.has(name.toLowerCase())) name = `${stem}_${n++}${ext}`;
      used.add(name.toLowerCase()); r.saveAs = name;
    }
    let done = 0;
    progress('Saving photos', 0, chosen.length);
    await inParallel(chosen, poolSize, async row => {
      try {
        const file = await row.open();
        let blob = file, name = row.saveAs;
        if (o.expose) {
          const fixed = (await pool.run({ job: 'correct', file })).blob;
          if (fixed) blob = fixed; else name = name.replace(/\.[^.]+$/, row.name.match(/\.[^.]+$/)[0]);
        }
        await output.save(choice(row) === 'keep' ? 'keepers' : 'check', name, blob);
      } catch (e) { failed.set(row, e.message); }
      progress('Saving photos', ++done, chosen.length);
    });
    const cell = v => `"${String(v ?? '').replace(/"/g, '""').replace(/^[=+@-]/, "'$&")}"`, fixed = (v, d) => v == null ? '' : v.toFixed(d);
    const final = r => failed.has(r) ? `not saved: ${failed.get(r)}` : { keep: 'keeper', check: 'check', out: 'left out' }[choice(r)];
    const report = [['file', 'result', 'suggested', 'reason', 'changed_by_you', 'burst', 'blur_px', 'shake_px', 'face_blur_px', 'blown_percent', 'people', 'eyes_closed', 'eyes_half_closed'],
      ...rows.map(r => [r.name, final(r), r.verdict, r.reason, r.mine ? 'yes' : '', r.burst, fixed(r.blur?.best, 2), fixed(r.blur?.worst, 2), fixed(r.faceBlur, 2), r.blown == null ? '' : fixed(r.blown * 100, 1), r.faces, r.closed, r.half])];
    await output.save('', 'cull_report.csv', new Blob(['\ufeff' + report.map(line => line.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    await output.finish();
    if (failed.size) showError(`${failed.size} photo${failed.size > 1 ? 's' : ''} could not be saved. See cull_report.csv.`);
    else if (cancelled) showError('You stopped while saving, so this output is incomplete.');
    else unsaved = false;
    saved = `Saved in ${output.place}`;
  });
};
$('stop').onclick = () => { cancelled = true; $('stop').disabled = true; $('step').textContent = 'Stopping…'; };
addEventListener('beforeunload', e => { if (running || unsaved) e.preventDefault(); });

// ---- 3. Review ----
const TABS = { keep: 'Keepers', check: 'Check', duplicate: 'Burst extras', reject: 'Rejected', error: 'Errors', all: 'All' };
let tab = 'keep', shown = [], at = 0, saved = '', largeUrl;
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
// What will happen to a photo: your own choice first, otherwise the suggestion.
const choice = r => r.mine || (r.verdict === 'keep' ? 'keep' : r.verdict === 'check' ? 'check' : 'out');
// Which tab it is in: photos you moved follow your choice.
const place = r => r.mine === 'keep' ? 'keep' : r.mine === 'out' && ['keep', 'check'].includes(r.verdict) ? 'reject' : r.verdict;
const why = r => r.mine ? `You chose to ${r.mine === 'keep' ? 'keep this' : 'leave this out'}${r.reason ? ` (${r.reason})` : ''}` : r.reason ? r.reason[0].toUpperCase() + r.reason.slice(1) : 'Passed your checks';

function choiceButtons(r) {
  return [['keep', 'Keep'], ['out', 'Leave out']].map(([value, label]) => {
    const b = el('button', { type: 'button', textContent: label, onclick: () => choose(r, value) });
    b.setAttribute('aria-pressed', choice(r) === value); b.dataset.value = value;
    return b;
  });
}
function choose(r, value) {
  if (r.verdict === 'error' || running) return;
  r.mine = value; unsaved = true; saved = '';
  paint(r); summarise();
  if ($('viewer').open) paintViewer();
}
function paint(r) {
  if (!r.card) return;
  r.card.dataset.choice = choice(r);
  r.card.querySelector('.why').textContent = why(r);
  r.card.querySelectorAll('.choice button').forEach(b => b.setAttribute('aria-pressed', choice(r) === b.dataset.value));
}
function card(r) {
  if (r.card) return r.card;
  const picture = r.thumb ? el('img', { src: r.thumbUrl ??= URL.createObjectURL(r.thumb), alt: '', loading: 'lazy', decoding: 'async' }) : el('span', { className: 'broken', textContent: 'Cannot be shown' });
  const open = el('button', { type: 'button', className: 'open', disabled: !r.thumb, onclick: () => openViewer(r) }, picture);
  open.setAttribute('aria-label', `Open ${r.name}`);
  r.card = el('li', {}, open, el('p', {}, el('strong', { textContent: r.name }), el('span', { className: 'why' })));
  if (r.burst) open.append(el('span', { className: 'burst', textContent: `Burst ${r.burst}` }));
  if (r.verdict !== 'error') r.card.append(el('div', { className: 'choice' }, ...choiceButtons(r)));
  paint(r);
  return r.card;
}
function summarise() {
  if (!rows.length) return;
  const count = key => rows.filter(r => key === 'all' || place(r) === key).length;
  $('tabs').replaceChildren(...Object.entries(TABS).filter(([key]) => key !== 'error' || count(key)).map(([key, label]) => {
    const b = el('button', { type: 'button', onclick: () => { tab = key; showTab(); summarise(); } }, `${label} `, el('b', { textContent: count(key) }));
    b.setAttribute('aria-pressed', tab === key); b.dataset.key = key;
    return b;
  }));
  const keep = rows.filter(r => choice(r) === 'keep').length, check = rows.filter(r => choice(r) === 'check').length;
  $('save').textContent = keep ? `Save ${keep} keeper${keep > 1 ? 's' : ''}` : check ? 'Save photos to check' : 'Save keepers';
  $('save').disabled = running || !(keep || check);
  $('summary').textContent = saved || (check ? `${check} still to check. They go in a separate folder unless you decide.` : canUseFolders ? 'You choose the output folder next.' : 'Downloads as a ZIP file.');
}
function showTab() {
  shown = rows.filter(r => tab === 'all' || place(r) === tab);
  if (tab === 'duplicate' || tab === 'all') shown = [...shown].sort((a, b) => (a.burst || 1e9) - (b.burst || 1e9));
  $('grid').replaceChildren(...shown.map(card));
  $('empty').hidden = !!shown.length;
}
function showReview(notes) {
  $('notes').textContent = notes.join(' '); $('notes').hidden = !notes.length;
  tab = 'keep'; saved = '';
  $('review').hidden = false; showTab(); summarise();
  $('review').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
function clearReview() {
  for (const r of rows) if (r.thumbUrl) URL.revokeObjectURL(r.thumbUrl);
  rows = []; shown = []; unsaved = false; saved = ''; $('review').hidden = true; $('grid').replaceChildren();
}

// ---- Large view ----
const viewer = $('viewer'), stage = $('stage');
function setZoom(on, x = 0.5, y = 0.5) {
  stage.classList.toggle('zoomed', on); $('zoom').textContent = on ? 'Fit to screen' : 'Zoom to 100%';
  if (on) { stage.scrollLeft = $('large').offsetWidth * x - stage.clientWidth / 2; stage.scrollTop = $('large').offsetHeight * y - stage.clientHeight / 2; }
}
function paintViewer() {
  const r = shown[at];
  $('large-name').textContent = `${r.name} (${at + 1} of ${shown.length})`; $('large-why').textContent = why(r);
  $('large-choice').replaceChildren(...choiceButtons(r));
}
async function openViewer(r) {
  at = shown.indexOf(r); setZoom(false); paintViewer();
  if (!viewer.open) viewer.showModal();
  $('large').src = r.thumbUrl; $('large').alt = r.name;
  try {
    const url = URL.createObjectURL(await r.open());
    if (shown[at] !== r || !viewer.open) return URL.revokeObjectURL(url);
    if (largeUrl) URL.revokeObjectURL(largeUrl);
    $('large').src = largeUrl = url;
  } catch { $('large-why').textContent = 'The original photo can no longer be read.'; }
}
function step(by) {
  for (let i = at + by; i >= 0 && i < shown.length; i += by) if (shown[i].thumb) return openViewer(shown[i]);
}
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('close').onclick = () => viewer.close();
$('zoom').onclick = () => setZoom(!stage.classList.contains('zoomed'));
$('large').onclick = e => setZoom(!stage.classList.contains('zoomed'), e.offsetX / e.target.offsetWidth, e.offsetY / e.target.offsetHeight);
viewer.addEventListener('close', () => { if (largeUrl) URL.revokeObjectURL(largeUrl); largeUrl = null; $('large').removeAttribute('src'); shown[at]?.card?.querySelector('.open').focus(); });
viewer.addEventListener('keydown', e => {
  const act = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), k: () => choose(shown[at], 'keep'), x: () => choose(shown[at], 'out'), z: () => $('zoom').click() }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (act && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); act(); }
});

if (!canUseFolders) { $('choose').textContent = 'Choose photos'; $('browser').hidden = false; }
refresh();
