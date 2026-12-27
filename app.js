import { decide } from './core.js';
import { Zip } from './zip.js';

const $ = id => document.getElementById(id);
const CHECKS = ['blur', 'shake', 'blown', 'black', 'duplicates', 'eyes'];
const ZIP_LIMIT = 1.5e9;                            // start a new ZIP before one gets too big for the browser
const canUseFolders = 'showDirectoryPicker' in window;
const isPhoto = name => /\.(jpe?g|png)$/i.test(name) && !name.startsWith('.');
let photos = [], running = false, cancelled = false;

// ---- Choices, remembered in this browser only ----
try {
  const saved = JSON.parse(localStorage.getItem('culler') || '{}');
  for (const id of [...CHECKS, 'expose']) if (id in saved) $(id).checked = saved[id];
  if (saved.strictness) document.querySelector(`[name=strictness][value=${saved.strictness}]`).checked = true;
} catch {}
const options = () => ({
  ...Object.fromEntries([...CHECKS, 'expose'].map(id => [id, $(id).checked])),
  strictness: document.querySelector('[name=strictness]:checked').value,
});

function refresh() {
  const o = options();
  try { localStorage.setItem('culler', JSON.stringify(o)); } catch {}
  $('strictness').disabled = !(o.blur || o.shake);
  $('start').disabled = running || !photos.length || !CHECKS.some(id => o[id]);
  $('hint').textContent = !photos.length ? 'Choose a photo folder first.'
    : !CHECKS.some(id => o[id]) ? 'Tick at least one check.'
    : canUseFolders ? 'You choose the output folder next.' : 'The results download as a ZIP file.';
}
$('settings').addEventListener('change', refresh);

// ---- 1. Photos ----
function setPhotos(list, label) {
  photos = list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  $('folder').textContent = label;
  $('found').textContent = photos.length ? `${photos.length} photo${photos.length > 1 ? 's' : ''} ready` : 'No JPG or PNG photos in here. RAW files and subfolders are not read.';
  $('found').classList.toggle('problem', !photos.length);
  $('results').hidden = true;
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

$('start').onclick = async () => {
  showError('');
  let output;
  try { output = canUseFolders ? await folderOutput(await showDirectoryPicker({ id: 'output', mode: 'readwrite' })) : zipOutput(); }
  catch (e) { if (e.name !== 'AbortError') showError(`Could not use that output folder: ${e.message}`); return; }

  const o = options(), rows = photos.map(p => ({ name: p.name, open: p.open }));
  const size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  running = true; cancelled = false; refresh();
  $('settings').disabled = true; $('progress').hidden = false; $('results').hidden = true;
  const pool = workerPool(size);
  let eyes, lock, notes = [];
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    if (o.eyes) {
      progress('Loading the closed-eye check…');
      try { const { createEyeChecker } = await import('./eyes.js'); eyes = await createEyeChecker(); }
      catch (e) { console.error(e); notes.push('The closed-eye check could not start, so eyes were not checked.'); }
    }
    let done = 0;
    progress('Checking photos', 0, rows.length);
    await inParallel(rows, size, async row => {
      try {
        const { result, image } = await pool.run({ job: 'analyse', file: await row.open(), wantImage: !!eyes });
        Object.assign(row, result);
        if (image) { try { Object.assign(row, eyes.check(image)); } finally { image.close(); } }
      } catch (e) { row.verdict = 'error'; row.reason = `Could not read this photo: ${e.message}`; }
      progress('Checking photos', ++done, rows.length);
    });
    if (cancelled) return;
    decide(rows, o);

    const chosen = rows.filter(r => r.verdict === 'keep' || r.verdict === 'check'), used = new Set();
    for (const r of chosen) {                         // plan names first, so IMG.png and IMG.jpg cannot overwrite each other
      let name = r.name, n = 2;
      if (o.expose) name = name.replace(/\.png$/i, '.jpg');
      const [stem, ext] = [name.replace(/\.[^.]+$/, ''), name.match(/\.[^.]+$/)[0]];
      while (used.has(name.toLowerCase())) name = `${stem}_${n++}${ext}`;
      used.add(name.toLowerCase()); r.saveAs = name;
    }
    done = 0;
    progress('Saving photos', 0, chosen.length);
    await inParallel(chosen, size, async row => {
      try {
        const file = await row.open();
        let blob = file, name = row.saveAs;
        if (o.expose) {
          const fixed = (await pool.run({ job: 'correct', file })).blob;
          if (fixed) blob = fixed; else name = name.replace(/\.[^.]+$/, row.name.match(/\.[^.]+$/)[0]);
        }
        await output.save(row.verdict === 'keep' ? 'keepers' : 'check', name, blob);
      } catch (e) { row.verdict = 'error'; row.reason = `Could not save: ${e.message}`; }
      progress('Saving photos', ++done, chosen.length);
    });
    if (cancelled) notes.push('You stopped while photos were being saved, so this output is incomplete.');
    const cell = v => `"${String(v ?? '').replace(/"/g, '""').replace(/^[=+@-]/, "'$&")}"`;
    const report = [['file', 'result', 'reason', 'blur_px', 'shake_px', 'blown_percent', 'dark_percent', 'faces', 'closed_eyes', 'duplicate_group'],
      ...rows.map(r => [r.name, r.verdict, r.reason, r.blur?.best.toFixed(2), r.blur?.worst.toFixed(2), r.blown === undefined ? '' : (r.blown * 100).toFixed(1), r.dark === undefined ? '' : (r.dark * 100).toFixed(1), r.faces, r.closed, r.group])];
    await output.save('', 'cull_report.csv', new Blob(['\ufeff' + report.map(line => line.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    await output.finish();
    showResults(rows, output.place, notes);
  } catch (e) { console.error(e); showError(`Culling stopped: ${e.message}`); }
  finally {
    eyes?.close(); pool.close(); lock?.release?.();
    if (cancelled && $('results').hidden) showError('Stopped. No photos were saved.');
    running = false; $('settings').disabled = false; $('progress').hidden = true; $('stop').disabled = false; refresh();
  }
};
$('stop').onclick = () => { cancelled = true; $('stop').disabled = true; $('step').textContent = 'Stopping…'; };
addEventListener('beforeunload', e => { if (running) e.preventDefault(); });

// ---- 3. Results ----
function showResults(rows, place, notes) {
  const names = { keep: 'Keepers', check: 'Check yourself', duplicate: 'Duplicates', reject: 'Rejected', error: 'Errors' };
  $('totals').replaceChildren(...Object.entries(names).map(([key, label]) => {
    const item = document.createElement('div'); item.dataset.kind = key;
    item.append(Object.assign(document.createElement('dd'), { textContent: rows.filter(r => r.verdict === key).length }), Object.assign(document.createElement('dt'), { textContent: label }));
    return item;
  }));
  $('place').textContent = place;
  $('notes').textContent = notes.join(' '); $('notes').hidden = !notes.length;
  const left = rows.filter(r => !['keep'].includes(r.verdict));
  $('why').hidden = !left.length;
  $('list').replaceChildren(...left.map(r => {
    const tr = document.createElement('tr');
    tr.append(...[r.name, names[r.verdict], r.reason].map(t => Object.assign(document.createElement('td'), { textContent: t })));
    return tr;
  }));
  $('results').hidden = false; $('results').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
}

if (!canUseFolders) { $('choose').textContent = 'Choose photos'; $('browser').hidden = false; }
refresh();
