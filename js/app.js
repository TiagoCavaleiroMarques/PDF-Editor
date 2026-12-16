// Redact PDF app: open a PDF, draw black boxes over what must disappear, and save a new PDF.
// Every page with a box is re-drawn as a flat image with the boxes burned in, so the covered
// text, images and form data are gone from the file (not just hidden). Pages without boxes are
// copied unchanged. After saving, the new file is re-opened and checked for leftover text.
import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

const vendor = (p) => new URL('../vendor/pdfjs/' + p, import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = vendor('pdf.worker.min.mjs');
const PDFJS_OPTS = {
  cMapUrl: vendor('cmaps/'),
  cMapPacked: true,
  standardFontDataUrl: vendor('standard_fonts/'),
  wasmUrl: vendor('wasm/'),
  isEvalSupported: false,
  enableScripting: false,
};

const EXPORT_DPI = 200;          // sharpness of redacted pages
const MAX_EXPORT_PIXELS = 14e6;  // keeps phone memory in check on huge pages
const ZOOMS = [1, 1.5, 2, 3];

const $ = (id) => document.getElementById(id);
const state = {
  name: '', bytes: null, doc: null, task: null, pages: [], history: [],
  zoomIdx: 0, mode: 'scroll', lastOutput: null, observer: null,
};

// ---------- Opening a file ----------

function onFilePicked(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (file) openFile(file);
}
$('fileInput').addEventListener('change', onFilePicked);
$('fileInput2').addEventListener('change', (e) => { $('done').hidden = true; onFilePicked(e); });

async function openFile(file) {
  showBusy('Opening…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const task = pdfjsLib.getDocument({ ...PDFJS_OPTS, data: bytes.slice() });
    task.onPassword = (giveTo, reason) => {
      const pw = prompt(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD
        ? 'Wrong password. Try again:' : 'This PDF has a password:');
      if (pw === null) task.destroy(); else giveTo(pw);
    };
    const doc = await task.promise;
    if (state.task) state.task.destroy();
    state.task = task;
    state.name = file.name.replace(/\.pdf$/i, '') || 'document';
    state.bytes = bytes;
    state.doc = doc;
    state.history = [];
    state.pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      state.pages.push({ num: n, w: vp.width, h: vp.height, boxes: [], removed: false });
    }
    $('docTitle').textContent = file.name;
    $('welcome').hidden = true;
    $('toolbar').hidden = false;
    $('zoomCtl').hidden = false;
    setMode('scroll');
    buildPages();
    updateUndo();
    hideBusy();
    showHint('Tap “Mark”, then drag over anything you want removed.', 4000);
  } catch (err) {
    hideBusy();
    console.error(err);
    toast(err && err.name === 'PasswordException' ? 'No password given.' : 'Could not open this file as a PDF.');
  }
}

// ---------- Showing pages ----------

function pageCssWidth() {
  const avail = Math.min(document.documentElement.clientWidth, 900) - 16;
  return Math.floor(avail * ZOOMS[state.zoomIdx]);
}

function buildPages() {
  const container = $('pages');
  container.textContent = '';
  if (state.observer) state.observer.disconnect();
  state.observer = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) renderPreview(en.target._page);
  }, { rootMargin: '600px 0px' });

  const total = state.pages.length;
  for (const p of state.pages) {
    const wrap = document.createElement('div');
    wrap.className = 'pagewrap';
    const head = document.createElement('div');
    head.className = 'pagehead';
    head.innerHTML = `<span class="num"></span>
      <button data-act="all">Black out page</button>
      <button data-act="remove">Remove page</button>`;
    head.querySelector('[data-act=all]').onclick = () => addBox(p, { x: 0, y: 0, w: 1, h: 1 });
    head.querySelector('[data-act=remove]').onclick = () => toggleRemoved(p);
    const el = document.createElement('div');
    el.className = 'page';
    const canvas = document.createElement('canvas');
    const layer = document.createElement('div');
    layer.className = 'overlay-layer';
    el.append(canvas, layer);
    wrap.append(head, el);
    container.append(wrap);
    Object.assign(p, { wrap, head, el, canvas, layer, renderedAt: 0, rendering: null });
    el._page = p;
    p.head.querySelector('.num').textContent = `Page ${p.num} of ${total}`;
    attachDrawing(p);
    drawBoxes(p);
    refreshPageState(p);
  }
  layoutPages();
}

function layoutPages() {
  const cssW = pageCssWidth();
  $('zoomLabel').textContent = Math.round(ZOOMS[state.zoomIdx] * 100) + '%';
  for (const p of state.pages) {
    const cssH = Math.round(cssW * p.h / p.w);
    p.wrap.style.width = (cssW + 16) + 'px';
    p.el.style.width = cssW + 'px';
    p.el.style.height = cssH + 'px';
    state.observer.unobserve(p.el);
    state.observer.observe(p.el);
  }
}

async function renderPreview(p) {
  const cssW = pageCssWidth();
  if (p.renderedAt === cssW || p.rendering) return;
  p.rendering = (async () => {
    try {
      const page = await state.doc.getPage(p.num);
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      let scale = (cssW / p.w) * dpr;
      const maxPx = 8e6;
      if (p.w * p.h * scale * scale > maxPx) scale = Math.sqrt(maxPx / (p.w * p.h));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), canvas: c, viewport: vp }).promise;
      p.canvas.width = c.width;
      p.canvas.height = c.height;
      p.canvas.getContext('2d').drawImage(c, 0, 0);
      c.width = c.height = 0;
      p.renderedAt = cssW;
    } catch (err) {
      console.error('Preview failed for page', p.num, err);
    } finally {
      p.rendering = null;
    }
    if (p.renderedAt !== pageCssWidth()) renderPreview(p); // zoom changed meanwhile
  })();
}

$('zoomIn').onclick = () => setZoom(state.zoomIdx + 1);
$('zoomOut').onclick = () => setZoom(state.zoomIdx - 1);
function setZoom(i) {
  if (i < 0 || i >= ZOOMS.length || !state.doc) return;
  // keep roughly the same spot in view
  const sc = document.scrollingElement;
  const ratio = sc.scrollTop / Math.max(1, sc.scrollHeight);
  state.zoomIdx = i;
  layoutPages();
  sc.scrollTop = ratio * sc.scrollHeight;
}
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.doc && layoutPages(), 200);
});

// ---------- Marking ----------

$('modeScroll').onclick = () => setMode('scroll');
$('modeMark').onclick = () => setMode('mark');
function setMode(m) {
  state.mode = m;
  document.body.classList.toggle('mode-mark', m === 'mark');
  $('modeScroll').classList.toggle('active', m === 'scroll');
  $('modeMark').classList.toggle('active', m === 'mark');
  if (m === 'mark') showHint('Drag to cover. Tap a box to remove it. Switch to Scroll to move around.', 3500);
}

function attachDrawing(p) {
  let start = null, draft = null, pid = null;
  const pos = (e) => {
    const r = p.layer.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  p.layer.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'mark' || pid !== null) return;
    const hit = e.target.closest('.box');
    if (hit && !hit.classList.contains('draft')) {
      removeBox(p, Number(hit.dataset.i));
      return;
    }
    e.preventDefault();
    pid = e.pointerId;
    p.layer.setPointerCapture(pid);
    start = pos(e);
    draft = document.createElement('div');
    draft.className = 'box draft';
    p.layer.append(draft);
    place(draft, { x: start.x, y: start.y, w: 0, h: 0 });
  });
  p.layer.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    place(draft, rectFrom(start, pos(e)));
  });
  const end = (e) => {
    if (e.pointerId !== pid) return;
    const box = rectFrom(start, pos(e));
    draft.remove();
    pid = null; draft = null;
    const r = p.layer.getBoundingClientRect();
    if (e.type === 'pointerup' && box.w * r.width >= 6 && box.h * r.height >= 6) addBox(p, box);
  };
  p.layer.addEventListener('pointerup', end);
  p.layer.addEventListener('pointercancel', end);
}

function rectFrom(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
function place(div, b) {
  div.style.left = b.x * 100 + '%';
  div.style.top = b.y * 100 + '%';
  div.style.width = b.w * 100 + '%';
  div.style.height = b.h * 100 + '%';
}

function drawBoxes(p) {
  p.layer.querySelectorAll('.box:not(.draft)').forEach((d) => d.remove());
  p.boxes.forEach((b, i) => {
    const d = document.createElement('div');
    d.className = 'box';
    d.dataset.i = i;
    place(d, b);
    p.layer.append(d);
  });
}

function addBox(p, box) {
  p.boxes.push(box);
  state.history.push({ type: 'add', p });
  drawBoxes(p);
  updateUndo();
}
function removeBox(p, i) {
  const [box] = p.boxes.splice(i, 1);
  state.history.push({ type: 'del', p, box, i });
  drawBoxes(p);
  updateUndo();
  toast('Box removed. Tap Undo to bring it back.');
}
function toggleRemoved(p) {
  p.removed = !p.removed;
  state.history.push({ type: 'removed', p });
  refreshPageState(p);
  updateUndo();
}
function refreshPageState(p) {
  p.wrap.classList.toggle('removed', p.removed);
  p.el.classList.toggle('removed', p.removed);
  p.head.querySelector('[data-act=remove]').textContent = p.removed ? 'Keep page' : 'Remove page';
  p.head.querySelector('.num').textContent =
    `Page ${p.num} of ${state.pages.length}` + (p.removed ? ' — will be removed' : '');
}

$('undoBtn').onclick = () => {
  const h = state.history.pop();
  if (!h) return;
  if (h.type === 'add') h.p.boxes.pop();
  if (h.type === 'del') h.p.boxes.splice(h.i, 0, h.box);
  if (h.type === 'removed') { h.p.removed = !h.p.removed; refreshPageState(h.p); }
  drawBoxes(h.p);
  updateUndo();
};
function updateUndo() { $('undoBtn').disabled = state.history.length === 0; }

// ---------- Saving ----------

$('saveBtn').onclick = save;

async function save() {
  const kept = state.pages.filter((p) => !p.removed);
  const marked = kept.filter((p) => p.boxes.length);
  if (!kept.length) return toast('All pages are set to be removed. Keep at least one.');
  if (!marked.length && kept.length === state.pages.length) {
    return toast('Nothing marked yet. Tap “Mark” and drag over what to remove.');
  }
  const { PDFDocument } = window.PDFLib;
  showBusy('Preparing…');
  try {
    // Pages without boxes are copied as-is. If the original can't be copied (e.g. it is
    // encrypted), every page is flattened instead, which is always safe.
    let src = null;
    try {
      src = await PDFDocument.load(state.bytes, { updateMetadata: false });
    } catch (err) {
      console.warn('Original cannot be copied page by page; flattening all pages.', err);
    }
    const out = await PDFDocument.create();
    const flattenedIdx = [];
    let i = 0;
    for (const p of kept) {
      busyText(`Page ${i + 1} of ${kept.length}…`);
      if (p.boxes.length || !src) {
        const jpg = await rasterize(p);
        const img = await out.embedJpg(jpg);
        const page = out.addPage([p.w, p.h]);
        page.drawImage(img, { x: 0, y: 0, width: p.w, height: p.h });
        flattenedIdx.push(i);
      } else {
        const [copy] = await out.copyPages(src, [p.num - 1]);
        out.addPage(copy);
      }
      i++;
    }
    // Don't carry over the original's title, author, keywords etc.
    out.setTitle(state.name + ' (redacted)');
    out.setAuthor(''); out.setSubject(''); out.setKeywords([]);
    out.setCreator('Redact PDF'); out.setProducer('Redact PDF');
    busyText('Saving…');
    const bytes = await out.save();

    busyText('Checking the result…');
    const check = await verify(bytes, flattenedIdx, marked.length);

    const fileName = state.name + '-redacted.pdf';
    state.lastOutput = new File([bytes], fileName, { type: 'application/pdf' });
    download(state.lastOutput);
    hideBusy();

    const removedCount = state.pages.length - kept.length;
    $('doneText').textContent = `“${fileName}” was downloaded. ` +
      `${kept.length} page${kept.length === 1 ? '' : 's'}` +
      (removedCount ? `, ${removedCount} removed` : '') + '. ' +
      (src ? 'Pages you didn’t mark are unchanged.' : 'This file was protected, so every page was flattened.');
    $('checkText').textContent = check.message;
    $('checkText').classList.toggle('bad', !check.ok);
    $('shareBtn').hidden = !(navigator.canShare && navigator.canShare({ files: [state.lastOutput] }));
    $('done').hidden = false;
  } catch (err) {
    console.error(err);
    hideBusy();
    toast('Something went wrong while saving. Nothing was downloaded.');
  }
}

// Draws one page as a picture, paints the boxes on it, and returns JPEG bytes.
async function rasterize(p) {
  const page = await state.doc.getPage(p.num);
  let scale = EXPORT_DPI / 72;
  if (p.w * p.h * scale * scale > MAX_EXPORT_PIXELS) scale = Math.sqrt(MAX_EXPORT_PIXELS / (p.w * p.h));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width);
  c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, canvas: c, viewport: vp, intent: 'print' }).promise;
  ctx.fillStyle = '#000';
  for (const b of p.boxes) {
    // 1 px extra on every side so no anti-aliased edge of the text peeks out
    const x = Math.floor(b.x * c.width) - 1, y = Math.floor(b.y * c.height) - 1;
    ctx.fillRect(x, y, Math.ceil(b.w * c.width) + 3, Math.ceil(b.h * c.height) + 3);
  }
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
  c.width = c.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

// Re-opens the saved file and confirms the flattened pages hold no text, links or form fields.
async function verify(bytes, flattenedIdx, markedCount) {
  try {
    const task = pdfjsLib.getDocument({ ...PDFJS_OPTS, data: bytes.slice() });
    const doc = await task.promise;
    for (const idx of flattenedIdx) {
      const page = await doc.getPage(idx + 1);
      const text = await page.getTextContent();
      const annots = await page.getAnnotations();
      if (text.items.some((t) => t.str && t.str.trim()) || annots.length) {
        task.destroy();
        return { ok: false, message: `Warning: page ${idx + 1} still contains text. Don't share this file.` };
      }
    }
    task.destroy();
    if (!markedCount) return { ok: true, message: '✓ Checked: the file opens correctly.' };
    return {
      ok: true,
      message: `✓ Checked: the ${markedCount} marked page${markedCount === 1 ? '' : 's'} ${markedCount === 1 ? 'contains' : 'contain'} no text at all, ` +
        'so the covered information can’t be selected, copied or recovered.',
    };
  } catch (err) {
    console.error(err);
    return { ok: false, message: 'Warning: the saved file could not be checked. Open it to make sure it looks right.' };
  }
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
$('downloadAgain').onclick = () => state.lastOutput && download(state.lastOutput);
$('shareBtn').onclick = () => navigator.share({ files: [state.lastOutput] }).catch(() => {});
$('closeDone').onclick = () => { $('done').hidden = true; };

// ---------- Little UI helpers ----------

function showBusy(t) { busyText(t); $('busy').hidden = false; }
function busyText(t) { $('busyText').textContent = t; }
function hideBusy() { $('busy').hidden = true; }
let toastTimer, hintTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}
function showHint(msg, ms) {
  $('hint').textContent = msg;
  $('hint').hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { $('hint').hidden = true; }, ms);
}

// ---------- Offline support ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('No offline support:', e));
}
