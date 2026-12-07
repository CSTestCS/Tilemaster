'use strict';
/* Tilemaster renderer – UI, document model, Tile Maker and Tile Up modes. */
(function () {
  const I = window.Imaging;
  const { mod, makeCanvas, ctx2d } = I;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const native = window.tilemaster || null; // Electron bridge (absent in a plain browser)

  // ---------------------------------------------------------------- state
  const state = {
    mode: 'tilemaker',
    doc: null, // { width, height, name, layers: [Layer], activeId }
    tool: 'move',
    zoom: 1, panX: 0, panY: 0,
    showPreviews: true, dimPreviews: true, showBorder: true,
    brush: { color: '#ffffff', size: 8, hardness: 100, opacity: 100, shape: 'round' },
    tu: { x: 2, y: 2, scaleX: 1, scaleY: 1, lock: true, method: 'smooth' }, // smooth | nearest | center
    spaceDown: false,
  };
  let nextLayerId = 1;
  const undoStack = [], redoStack = [];
  const UNDO_LIMIT = 100;

  // composite cache
  let compositeCanvas = null, compositeDirty = true;
  let wrapTemp = null;
  // tile-up cache
  let tuResult = null, tuDirty = true, tuError = '';

  // ---------------------------------------------------------------- helpers
  function status(msg, isError) {
    const el = $('#statusMsg');
    el.textContent = msg || '';
    el.style.color = isError ? 'var(--danger)' : '';
    clearTimeout(status._t);
    if (msg) status._t = setTimeout(() => { el.textContent = ''; }, 5000);
  }
  const clampInt = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  const baseName = (n) => (n || 'texture').replace(/\.[^.]+$/, '');

  function makeLayer(canvas, name, x = 0, y = 0) {
    return { id: nextLayerId++, name, canvas, x, y, visible: true, opacity: 1, blend: 'source-over' };
  }
  const activeLayer = () => state.doc && state.doc.layers.find((l) => l.id === state.doc.activeId);
  const activeIndex = () => state.doc ? state.doc.layers.findIndex((l) => l.id === state.doc.activeId) : -1;

  // ---------------------------------------------------------------- undo
  // Layer canvases are never mutated in place once they might be referenced by
  // a snapshot – pixel edits always swap in a new canvas – so snapshots can
  // share canvas objects cheaply.
  function snapshot() {
    const d = state.doc;
    return d && {
      width: d.width, height: d.height, name: d.name, activeId: d.activeId,
      layers: d.layers.map((l) => ({ ...l })),
    };
  }
  function pushUndo() {
    if (!state.doc) return;
    undoStack.push(snapshot());
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
    updateUndoButtons();
  }
  function restore(s) {
    state.doc = { ...s, layers: s.layers.map((l) => ({ ...l })) };
    docChanged(true);
  }
  function undo() {
    if (!undoStack.length) return;
    redoStack.push(snapshot());
    restore(undoStack.pop());
    status('Undo');
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
    status('Redo');
  }
  function updateUndoButtons() {
    $('#btnUndo').disabled = !undoStack.length;
    $('#btnRedo').disabled = !redoStack.length;
  }

  // ---------------------------------------------------------------- document
  function setDocument(canvas, name) {
    nextLayerId = 1;
    const layer = makeLayer(canvas, 'Background');
    state.doc = { width: canvas.width, height: canvas.height, name: name || 'texture', layers: [layer], activeId: layer.id };
    undoStack.length = 0; redoStack.length = 0;
    docChanged(true);
    fitView();
  }

  /** Call after any change to the document. structural=true re-renders the layer list. */
  function docChanged(structural) {
    compositeDirty = true;
    tuDirty = true;
    if (structural) renderLayerList(); else updateThumbs();
    updateLayerProps();
    updateCanvasInfo();
    updateTileUpPanel();
    updateUndoButtons();
    document.body.classList.toggle('no-doc', !state.doc);
    requestRender();
  }

  function getComposite() {
    const d = state.doc;
    if (!d) return null;
    if (!compositeDirty && compositeCanvas) return compositeCanvas;
    if (!compositeCanvas || compositeCanvas.width !== d.width || compositeCanvas.height !== d.height) {
      compositeCanvas = makeCanvas(d.width, d.height);
      wrapTemp = makeCanvas(d.width, d.height);
    }
    const g = ctx2d(compositeCanvas);
    const t = ctx2d(wrapTemp);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, d.width, d.height);
    g.imageSmoothingEnabled = false;
    t.imageSmoothingEnabled = false;
    for (const l of d.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      // Render the layer wrapped onto a canvas-sized buffer, then blend it once.
      t.globalCompositeOperation = 'source-over';
      t.globalAlpha = 1;
      t.clearRect(0, 0, d.width, d.height);
      I.drawWrapped(t, l.canvas, l.x, l.y, d.width, d.height);
      g.globalAlpha = l.opacity;
      g.globalCompositeOperation = l.blend;
      g.drawImage(wrapTemp, 0, 0);
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    compositeDirty = false;
    return compositeCanvas;
  }

  // ---------------------------------------------------------------- tile up
  function tiledSize() {
    const d = state.doc;
    return d ? [d.width * state.tu.x, d.height * state.tu.y] : [0, 0];
  }
  function outSize() {
    const [tw, th] = tiledSize();
    return [Math.max(1, Math.round(tw * state.tu.scaleX)), Math.max(1, Math.round(th * state.tu.scaleY))];
  }
  function validateTileUp() {
    const [tw, th] = tiledSize();
    const [ow, oh] = outSize();
    if (tw > I.MAX_DIM || th > I.MAX_DIM) return `Tiled size ${tw}×${th} exceeds the ${I.MAX_DIM}px limit per side. Lower X/Y.`;
    if (ow > I.MAX_DIM || oh > I.MAX_DIM) return `Output ${ow}×${oh} exceeds the ${I.MAX_DIM}px limit per side.`;
    if (ow * oh > I.MAX_PIXELS) return 'Output has too many pixels.';
    return '';
  }
  function getTileUpResult() {
    if (!state.doc) return null;
    if (!tuDirty && tuResult) return tuResult;
    tuError = validateTileUp();
    $('#tuError').textContent = tuError;
    if (tuError) { tuResult = null; tuDirty = false; return null; }
    const comp = getComposite();
    const tiled = I.tile(comp, state.tu.x, state.tu.y);
    const [ow, oh] = outSize();
    if (ow === tiled.width && oh === tiled.height) tuResult = tiled;
    else if (state.tu.method === 'center') tuResult = I.resampleCenter(tiled, ow, oh);
    else tuResult = I.resample(tiled, ow, oh, state.tu.method === 'smooth', true);
    tuDirty = false;
    return tuResult;
  }

  function updateTileUpPanel() {
    const d = state.doc;
    const [tw, th] = tiledSize();
    const [ow, oh] = outSize();
    $('#tuX').value = state.tu.x;
    $('#tuY').value = state.tu.y;
    if (document.activeElement !== $('#tuW')) $('#tuW').value = d ? ow : '';
    if (document.activeElement !== $('#tuH')) $('#tuH').value = d ? oh : '';
    $('#tuLock').checked = state.tu.lock;
    $$('input[name=tuMethod]').forEach((r) => { r.checked = r.value === state.tu.method; });
    $('#tuTiledInfo').textContent = d
      ? `${d.width}×${d.height} texture × (${state.tu.x}, ${state.tu.y}) = ${tw}×${th} px`
      : 'Open a texture first.';
    const pct = (s) => `${Math.round(s * 1000) / 10}%`;
    $('#tuOutInfo').textContent = d
      ? `Output ${ow}×${oh} px  (scale ${state.tu.scaleX === state.tu.scaleY ? pct(state.tu.scaleX) : pct(state.tu.scaleX) + ' × ' + pct(state.tu.scaleY)})`
      : '';
    $('#tuError').textContent = d ? validateTileUp() : '';
    ['#btnTuApply', '#btnTuExport'].forEach((s) => { $(s).disabled = !d || !!validateTileUp(); });
  }

  function tuChanged() {
    tuDirty = true;
    updateTileUpPanel();
    requestRender();
  }

  // ---------------------------------------------------------------- view
  const view = $('#view');
  const vctx = view.getContext('2d');
  let renderQueued = false;
  let checker = null;

  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function viewSize() {
    const r = view.getBoundingClientRect();
    return [r.width, r.height];
  }
  function contentSize() {
    const d = state.doc;
    if (!d) return [1, 1];
    if (state.mode === 'tileup') return outSize();
    return [d.width, d.height];
  }
  function contentOrigin() {
    const [vw, vh] = viewSize();
    const [cw, ch] = contentSize();
    return [Math.round(vw / 2 - (cw * state.zoom) / 2 + state.panX), Math.round(vh / 2 - (ch * state.zoom) / 2 + state.panY)];
  }
  function screenToDoc(sx, sy) {
    const [ox, oy] = contentOrigin();
    return [(sx - ox) / state.zoom, (sy - oy) / state.zoom];
  }

  function fitView() {
    if (!state.doc) return;
    const [vw, vh] = viewSize();
    const [cw, ch] = contentSize();
    const n = state.mode === 'tilemaker' && state.showPreviews ? 3 : 1;
    let z = Math.min((vw - 40) / (cw * n), (vh - 40) / (ch * n));
    if (!isFinite(z) || z <= 0) z = 1;
    // Snap to integer zoom when magnifying so pixels stay crisp
    if (z > 1) z = Math.floor(z);
    state.zoom = Math.min(64, Math.max(0.01, z));
    state.panX = 0; state.panY = 0;
    updateZoomLabel();
    requestRender();
  }
  function setZoom(z, sx, sy) {
    z = Math.min(64, Math.max(0.01, z));
    const [vw, vh] = viewSize();
    if (sx === undefined) { sx = vw / 2; sy = vh / 2; }
    const [dx, dy] = screenToDoc(sx, sy);
    state.zoom = z;
    // keep (dx,dy) under the cursor
    const [cw, ch] = contentSize();
    state.panX = sx - dx * z - (vw / 2 - (cw * z) / 2);
    state.panY = sy - dy * z - (vh / 2 - (ch * z) / 2);
    updateZoomLabel();
    requestRender();
  }
  function zoomStep(dir, sx, sy) {
    const steps = [0.01, 0.02, 0.03, 0.05, 0.0625, 0.083, 0.125, 0.167, 0.25, 0.333, 0.5, 0.667, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64];
    const z = state.zoom;
    let next = dir > 0 ? steps.find((s) => s > z * 1.001) : [...steps].reverse().find((s) => s < z / 1.001);
    if (next === undefined) next = dir > 0 ? 64 : 0.01;
    setZoom(next, sx, sy);
  }
  function updateZoomLabel() {
    $('#zoomLabel').textContent = `${Math.round(state.zoom * 1000) / 10}%`;
  }

  function getChecker() {
    if (checker) return checker;
    const c = makeCanvas(16, 16);
    const g = ctx2d(c);
    g.fillStyle = '#8a8a8a'; g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#5c5c5c'; g.fillRect(0, 0, 8, 8); g.fillRect(8, 8, 8, 8);
    checker = vctx.createPattern(c, 'repeat');
    return checker;
  }

  function render() {
    const dpr = window.devicePixelRatio || 1;
    const [vw, vh] = viewSize();
    const W = Math.round(vw * dpr), H = Math.round(vh * dpr);
    if (view.width !== W || view.height !== H) { view.width = W; view.height = H; }
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.clearRect(0, 0, W, H);
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!state.doc) return;

    const z = state.zoom;
    const [ox, oy] = contentOrigin();
    vctx.imageSmoothingEnabled = z < 1;
    vctx.imageSmoothingQuality = 'high';

    if (state.mode === 'tilemaker') {
      const comp = getComposite();
      const tw = comp.width * z, th = comp.height * z;
      const range = state.showPreviews ? [-1, 0, 1] : [0];
      for (const j of range) {
        for (const i of range) {
          const x = ox + i * tw, y = oy + j * th;
          if (x > vw || y > vh || x + tw < 0 || y + th < 0) continue;
          vctx.fillStyle = getChecker();
          vctx.fillRect(x, y, tw, th);
          vctx.drawImage(comp, x, y, tw, th);
          if ((i || j) && state.dimPreviews) {
            vctx.fillStyle = 'rgba(21,23,27,0.45)';
            vctx.fillRect(x, y, tw, th);
          }
        }
      }
      if (state.showBorder) {
        vctx.strokeStyle = '#4f9cff';
        vctx.lineWidth = 1;
        vctx.strokeRect(ox - 0.5, oy - 0.5, tw + 1, th + 1);
      }
    } else {
      const res = getTileUpResult();
      const [cw, ch] = contentSize();
      const w = cw * z, h = ch * z;
      vctx.fillStyle = getChecker();
      vctx.fillRect(ox, oy, w, h);
      if (res) vctx.drawImage(res, ox, oy, w, h);
      vctx.strokeStyle = '#3a3f49';
      vctx.lineWidth = 1;
      vctx.strokeRect(ox - 0.5, oy - 0.5, w + 1, h + 1);
      if (!res && tuError) {
        vctx.fillStyle = '#ff6b6b';
        vctx.font = '14px Segoe UI, sans-serif';
        vctx.fillText(tuError, 20, 30);
      }
    }
  }

  // ---------------------------------------------------------------- panels
  function renderLayerList() {
    const ul = $('#layerList');
    ul.innerHTML = '';
    const d = state.doc;
    if (!d) return;
    // top-most layer first
    for (let i = d.layers.length - 1; i >= 0; i--) {
      const l = d.layers[i];
      const li = document.createElement('li');
      li.dataset.id = l.id;
      if (l.id === d.activeId) li.classList.add('active');
      const vis = document.createElement('button');
      vis.className = 'vis' + (l.visible ? '' : ' off');
      vis.textContent = '👁';
      vis.title = 'Toggle visibility';
      vis.addEventListener('click', (e) => {
        e.stopPropagation();
        pushUndo();
        l.visible = !l.visible;
        docChanged(true);
      });
      const thumb = document.createElement('canvas');
      thumb.className = 'thumb';
      thumb.width = 36; thumb.height = 36;
      const name = document.createElement('span');
      name.className = 'lname';
      name.textContent = l.name;
      li.append(vis, thumb, name);
      li.addEventListener('click', () => {
        if (d.activeId !== l.id) { d.activeId = l.id; renderLayerList(); updateLayerProps(); }
      });
      name.addEventListener('dblclick', () => startRename(li, l));
      ul.appendChild(li);
    }
    updateThumbs();
  }
  function startRename(li, l) {
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'rename'; input.value = l.name;
    li.querySelector('.lname').replaceWith(input);
    input.focus(); input.select();
    const done = (commit) => {
      if (commit && input.value.trim() && input.value !== l.name) { pushUndo(); l.name = input.value.trim(); }
      docChanged(true);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(true);
      else if (e.key === 'Escape') done(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => done(true), { once: true });
  }
  let thumbTimer = 0;
  function updateThumbs() {
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(() => {
      const d = state.doc;
      if (!d) return;
      $$('#layerList li').forEach((li) => {
        const l = d.layers.find((x) => x.id === Number(li.dataset.id));
        const c = li.querySelector('canvas.thumb');
        if (!l || !c) return;
        const g = c.getContext('2d');
        g.clearRect(0, 0, 36, 36);
        const s = Math.min(36 / l.canvas.width, 36 / l.canvas.height);
        g.imageSmoothingEnabled = s < 1;
        const w = l.canvas.width * s, h = l.canvas.height * s;
        g.drawImage(l.canvas, (36 - w) / 2, (36 - h) / 2, w, h);
      });
    }, 60);
  }
  function updateLayerProps() {
    const l = activeLayer();
    const has = !!l;
    $$('#layerProps input, #layerProps select, #layerProps button').forEach((el) => { el.disabled = !has; });
    const d = state.doc;
    const idx = activeIndex();
    $('#btnDupLayer').disabled = !has;
    $('#btnDelLayer').disabled = !has || d.layers.length <= 1;
    $('#btnLayerUp').disabled = !has || idx >= d.layers.length - 1;
    $('#btnLayerDown').disabled = !has || idx <= 0;
    $('#btnMergeDown').disabled = !has || idx <= 0;
    $('#btnFlatten').disabled = !d || d.layers.length <= 1;
    ['#btnAddImageLayer', '#btnAddEmptyLayer', '#btnOffsetHalf', '#btnExport'].forEach((s) => { $(s).disabled = !d; });
    if (!has) {
      $('#layerName').value = ''; $('#layerX').value = ''; $('#layerY').value = ''; $('#layerSize').textContent = '';
      return;
    }
    if (document.activeElement !== $('#layerName')) $('#layerName').value = l.name;
    $('#layerOpacity').value = Math.round(l.opacity * 100);
    $('#layerOpacityVal').textContent = `${Math.round(l.opacity * 100)}%`;
    $('#layerBlend').value = l.blend;
    if (document.activeElement !== $('#layerX')) $('#layerX').value = l.x;
    if (document.activeElement !== $('#layerY')) $('#layerY').value = l.y;
    $('#layerSize').textContent = `Layer size ${l.canvas.width}×${l.canvas.height} px`;
  }
  function updateCanvasInfo() {
    const d = state.doc;
    $('#canvasInfo').textContent = d ? `${d.width}×${d.height} px · ${d.layers.length} layer${d.layers.length > 1 ? 's' : ''}` : '—';
    $('#statusDoc').textContent = d ? `${d.name} — ${d.width}×${d.height}` : 'No texture';
  }

  // ---------------------------------------------------------------- modes & tools
  function setMode(mode) {
    state.mode = mode;
    document.body.classList.remove('mode-tilemaker', 'mode-tileup');
    document.body.classList.add('mode-' + mode);
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
    if (mode === 'tileup') tuDirty = true;
    updateTileUpPanel();
    fitView();
    requestRender();
  }
  function setTool(tool) {
    state.tool = tool;
    $$('.tool').forEach((t) => t.classList.toggle('active', t.dataset.tool === tool));
    document.body.className = document.body.className.replace(/\btool-\S+/g, '').trim();
    document.body.classList.add('tool-' + tool);
    updateCursor();
  }
  function updateCursor() {
    let c = 'default';
    if (state.spaceDown || state.tool === 'pan' || state.mode === 'tileup') c = drag && drag.type === 'pan' ? 'grabbing' : 'grab';
    else if (state.tool === 'move') c = 'move';
    else if (state.tool === 'brush' || state.tool === 'eraser' || state.tool === 'picker') c = 'crosshair';
    view.style.cursor = c;
  }

  // ---------------------------------------------------------------- painting
  let stroke = null; // { layer, before, mask, last:[x,y] }

  function beginStroke(x, y, erase) {
    const l = activeLayer();
    if (!l) return;
    if (!l.visible) { status('The selected layer is hidden.', true); return; }
    pushUndo();
    const before = l.canvas;
    l.canvas = I.cloneCanvas(before); // never mutate a canvas a snapshot may hold
    stroke = { layer: l, before, mask: makeCanvas(before.width, before.height), last: [x, y], erase };
    stampAt(x, y);
    applyStroke();
  }
  function continueStroke(x, y) {
    if (!stroke) return;
    const [lx, ly] = stroke.last;
    const dist = Math.hypot(x - lx, y - ly);
    const spacing = Math.max(0.5, state.brush.size * (state.brush.shape === 'square' ? 0.25 : 0.15));
    const n = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 1; i <= n; i++) stampAt(lx + ((x - lx) * i) / n, ly + ((y - ly) * i) / n);
    stroke.last = [x, y];
    applyStroke();
  }
  function endStroke() {
    if (!stroke) return;
    stroke = null;
    docChanged(false);
  }
  /** Stamp the brush on the stroke mask at document point (x,y), in every wrapped copy of the layer. */
  function stampAt(x, y) {
    const { layer, mask } = stroke;
    const d = state.doc;
    const g = ctx2d(mask);
    const b = state.brush;
    const r = b.size / 2;
    const lw = mask.width, lh = mask.height;
    let bx = mod(x - layer.x, d.width);
    while (bx > -r) bx -= d.width;
    bx += d.width;
    let by0 = mod(y - layer.y, d.height);
    while (by0 > -r) by0 -= d.height;
    by0 += d.height;
    for (let px = bx; px < lw + r; px += d.width) {
      for (let py = by0; py < lh + r; py += d.height) {
        if (b.shape === 'square') {
          const s = Math.max(1, Math.round(b.size));
          g.fillStyle = '#000';
          g.fillRect(Math.floor(px - s / 2 + 0.5), Math.floor(py - s / 2 + 0.5), s, s);
        } else {
          const hard = b.hardness / 100;
          if (hard >= 0.999) {
            g.fillStyle = '#000';
          } else {
            const grad = g.createRadialGradient(px, py, r * hard, px, py, r);
            grad.addColorStop(0, 'rgba(0,0,0,1)');
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            g.fillStyle = grad;
          }
          g.beginPath();
          g.arc(px, py, Math.max(0.5, r), 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }
  let strokeTint = null;
  function applyStroke() {
    const { layer, before, mask, erase } = stroke;
    const g = ctx2d(layer.canvas);
    g.globalCompositeOperation = 'copy';
    g.globalAlpha = 1;
    g.drawImage(before, 0, 0);
    if (erase) {
      g.globalCompositeOperation = 'destination-out';
      g.globalAlpha = state.brush.opacity / 100;
      g.drawImage(mask, 0, 0);
    } else {
      // colourise the mask
      if (!strokeTint || strokeTint.width !== mask.width || strokeTint.height !== mask.height) strokeTint = makeCanvas(mask.width, mask.height);
      const t = ctx2d(strokeTint);
      t.globalCompositeOperation = 'copy';
      t.drawImage(mask, 0, 0);
      t.globalCompositeOperation = 'source-in';
      t.fillStyle = state.brush.color;
      t.fillRect(0, 0, mask.width, mask.height);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = state.brush.opacity / 100;
      g.drawImage(strokeTint, 0, 0);
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    compositeDirty = true; tuDirty = true;
    requestRender();
  }
  function pickColor(x, y) {
    const comp = getComposite();
    const px = mod(Math.floor(x), comp.width), py = mod(Math.floor(y), comp.height);
    const p = comp.getContext('2d').getImageData(px, py, 1, 1).data;
    if (p[3] === 0) { status('Transparent pixel'); return; }
    const hex = '#' + [p[0], p[1], p[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    state.brush.color = hex;
    $('#brushColor').value = hex;
    status(`Picked ${hex}`);
  }

  // ---------------------------------------------------------------- pointer input
  let drag = null;
  view.addEventListener('pointerdown', (e) => {
    if (!state.doc || drag) return;
    view.setPointerCapture(e.pointerId);
    const r = view.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const panning = e.button === 1 || state.spaceDown || state.mode === 'tileup' || state.tool === 'pan';
    if (panning) {
      drag = { type: 'pan', sx, sy, px: state.panX, py: state.panY };
      updateCursor();
      return;
    }
    if (e.button !== 0) return;
    const [dx, dy] = screenToDoc(sx, sy);
    if (state.tool === 'picker' || (e.altKey && (state.tool === 'brush' || state.tool === 'eraser'))) {
      pickColor(dx, dy);
      return;
    }
    if (state.tool === 'move') {
      const l = activeLayer();
      if (!l) return;
      pushUndo();
      drag = { type: 'move', dx, dy, lx: l.x, ly: l.y, layer: l };
    } else if (state.tool === 'brush' || state.tool === 'eraser') {
      beginStroke(dx, dy, state.tool === 'eraser');
      if (stroke) drag = { type: 'paint' };
    }
  });
  view.addEventListener('pointermove', (e) => {
    const r = view.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (state.doc) {
      const [dx, dy] = screenToDoc(sx, sy);
      const [cw, ch] = contentSize();
      if (state.mode === 'tilemaker') {
        $('#statusPos').textContent = `x ${mod(Math.floor(dx), cw)}, y ${mod(Math.floor(dy), ch)}`;
      } else {
        const inside = dx >= 0 && dy >= 0 && dx < cw && dy < ch;
        $('#statusPos').textContent = inside ? `x ${Math.floor(dx)}, y ${Math.floor(dy)}` : '';
      }
    }
    if (!drag) return;
    if (drag.type === 'pan') {
      state.panX = drag.px + (sx - drag.sx);
      state.panY = drag.py + (sy - drag.sy);
      requestRender();
    } else if (drag.type === 'move') {
      const [dx, dy] = screenToDoc(sx, sy);
      let mx = dx - drag.dx, my = dy - drag.dy;
      if (e.shiftKey) { if (Math.abs(mx) > Math.abs(my)) my = 0; else mx = 0; }
      drag.layer.x = Math.round(drag.lx + mx);
      drag.layer.y = Math.round(drag.ly + my);
      compositeDirty = true; tuDirty = true;
      updateLayerProps();
      requestRender();
    } else if (drag.type === 'paint') {
      const [dx, dy] = screenToDoc(sx, sy);
      continueStroke(dx, dy);
    }
  });
  function endDrag() {
    if (!drag) return;
    if (drag.type === 'move') {
      const l = drag.layer, d = state.doc;
      // keep positions normalised – rendering is periodic so this changes nothing visually
      l.x = mod(l.x, d.width); l.y = mod(l.y, d.height);
      docChanged(false);
    } else if (drag.type === 'paint') {
      endStroke();
    }
    drag = null;
    updateCursor();
  }
  view.addEventListener('pointerup', endDrag);
  view.addEventListener('pointercancel', endDrag);
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!state.doc) return;
    const r = view.getBoundingClientRect();
    zoomStep(e.deltaY < 0 ? 1 : -1, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  view.addEventListener('auxclick', (e) => e.preventDefault());

  // ---------------------------------------------------------------- layer ops
  function addLayer(layer, aboveActive = true) {
    const d = state.doc;
    const idx = aboveActive ? activeIndex() + 1 : d.layers.length;
    d.layers.splice(idx, 0, layer);
    d.activeId = layer.id;
  }
  function replaceLayerCanvas(fn, label) {
    const l = activeLayer();
    if (!l) return;
    pushUndo();
    const oldW = l.canvas.width, oldH = l.canvas.height;
    l.canvas = fn(l.canvas);
    // keep the layer centred where it was
    l.x = Math.round(l.x + (oldW - l.canvas.width) / 2);
    l.y = Math.round(l.y + (oldH - l.canvas.height) / 2);
    docChanged(true);
    if (label) status(label);
  }
  function mergeDown() {
    const d = state.doc, idx = activeIndex();
    if (idx <= 0) return;
    pushUndo();
    const top = d.layers[idx], bottom = d.layers[idx - 1];
    // Merge both (wrapped) into a canvas-sized layer.
    const c = makeCanvas(d.width, d.height);
    const g = ctx2d(c);
    const tmp = makeCanvas(d.width, d.height);
    const t = ctx2d(tmp);
    for (const l of [bottom, top]) {
      if (!l.visible) continue;
      t.clearRect(0, 0, d.width, d.height);
      I.drawWrapped(t, l.canvas, l.x, l.y, d.width, d.height);
      g.globalAlpha = l === bottom ? 1 : l.opacity;
      g.globalCompositeOperation = l === bottom ? 'source-over' : l.blend;
      g.drawImage(tmp, 0, 0);
    }
    const merged = { ...bottom, canvas: c, x: 0, y: 0, visible: true };
    d.layers.splice(idx - 1, 2, merged);
    d.activeId = merged.id;
    docChanged(true);
    status('Merged down');
  }
  function flatten() {
    const d = state.doc;
    if (!d || d.layers.length <= 1) return;
    pushUndo();
    const c = I.cloneCanvas(getComposite());
    const l = makeLayer(c, 'Background');
    d.layers = [l];
    d.activeId = l.id;
    docChanged(true);
    status('Flattened');
  }

  // ---------------------------------------------------------------- file I/O
  async function pickImages(multi) {
    if (native) return native.openImages({ multi });
    return new Promise((resolve) => {
      const input = $('#fileInput');
      input.multiple = !!multi;
      input.value = '';
      input.onchange = async () => resolve(await filesToEntries(Array.from(input.files)));
      input.click();
    });
  }
  function filesToEntries(files) {
    return Promise.all(files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|bmp|gif|webp|ico|avif)$/i.test(f.name)).map((f) => new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res({ name: f.name || 'pasted.png', dataUrl: fr.result });
      fr.onerror = () => res(null);
      fr.readAsDataURL(f);
    }))).then((a) => a.filter(Boolean));
  }
  async function entryToCanvas(entry) {
    const c = await I.imageToCanvas(entry.dataUrl);
    if (c.width > I.MAX_DIM || c.height > I.MAX_DIM) throw new Error(`${entry.name} is larger than ${I.MAX_DIM}px`);
    return c;
  }
  async function openTexture(entries) {
    if (!entries || !entries.length) return;
    try {
      const c = await entryToCanvas(entries[0]);
      setDocument(c, baseName(entries[0].name));
      status(`Opened ${entries[0].name} (${c.width}×${c.height})`);
      if (entries.length > 1) await addImageLayers(entries.slice(1));
    } catch (err) { status(err.message, true); }
  }
  async function addImageLayers(entries) {
    if (!state.doc || !entries || !entries.length) return;
    try {
      const canvases = [];
      for (const e of entries) canvases.push([e, await entryToCanvas(e)]);
      pushUndo();
      const d = state.doc;
      for (const [e, c] of canvases) {
        const l = makeLayer(c, baseName(e.name), Math.round((d.width - c.width) / 2), Math.round((d.height - c.height) / 2));
        addLayer(l);
      }
      docChanged(true);
      status(`Added ${canvases.length} layer${canvases.length > 1 ? 's' : ''}`);
    } catch (err) { status(err.message, true); }
  }
  async function handleIncoming(entries) {
    if (!entries.length) return;
    if (!state.doc) await openTexture(entries);
    else await addImageLayers(entries);
  }

  async function exportPng() {
    const d = state.doc;
    if (!d) return;
    let canvas, name;
    if (state.mode === 'tileup') {
      canvas = getTileUpResult();
      if (!canvas) { status(tuError || 'Nothing to export', true); return; }
      name = `${d.name}_${state.tu.x}x${state.tu.y}_${canvas.width}x${canvas.height}.png`;
    } else {
      canvas = getComposite(); // all visible layers merged
      name = `${d.name}_tile.png`;
    }
    try {
      status('Encoding PNG…');
      const bytes = await I.canvasToPngBytes(canvas);
      if (native) {
        const path = await native.savePng(name, bytes);
        status(path ? `Exported ${path}` : 'Export cancelled');
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        const a = document.createElement('a');
        a.href = url; a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        status(`Exported ${name}`);
      }
    } catch (err) { status(err.message, true); }
  }

  // ---------------------------------------------------------------- modal
  function modal(title, fields) {
    return new Promise((resolve) => {
      $('#modalTitle').textContent = title;
      const body = $('#modalBody');
      body.innerHTML = '';
      const inputs = {};
      for (const f of fields) {
        const label = document.createElement('label');
        label.textContent = f.label;
        const input = document.createElement(f.type === 'select' ? 'select' : 'input');
        if (f.type === 'select') {
          for (const [v, t] of f.options) { const o = document.createElement('option'); o.value = v; o.textContent = t; input.appendChild(o); }
          input.value = f.value;
        } else {
          input.type = f.type || 'number';
          if (input.type === 'checkbox') input.checked = !!f.value; else input.value = f.value;
          if (f.min !== undefined) input.min = f.min;
          if (f.max !== undefined) input.max = f.max;
          if (input.type === 'number') input.className = 'num wide';
        }
        if (f.onInput) input.addEventListener('input', () => f.onInput(inputs));
        inputs[f.key] = input;
        label.appendChild(input);
        body.appendChild(label);
      }
      const m = $('#modal');
      m.classList.remove('hidden');
      const first = body.querySelector('input,select');
      if (first) { first.focus(); if (first.select) first.select(); }
      const close = (ok) => {
        m.classList.add('hidden');
        $('#modalForm').onsubmit = null;
        $('#modalCancel').onclick = null;
        document.removeEventListener('keydown', esc, true);
        if (!ok) return resolve(null);
        const out = {};
        for (const [k, el] of Object.entries(inputs)) out[k] = el.type === 'checkbox' ? el.checked : el.value;
        resolve(out);
      };
      const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(false); } };
      document.addEventListener('keydown', esc, true);
      $('#modalForm').onsubmit = (e) => { e.preventDefault(); close(true); };
      $('#modalCancel').onclick = () => close(false);
    });
  }
  const modalOpen = () => !$('#modal').classList.contains('hidden');

  async function newCanvasDialog() {
    const r = await modal('New blank canvas', [
      { key: 'w', label: 'Width (px)', value: state.doc ? state.doc.width : 256, min: 1, max: I.MAX_DIM },
      { key: 'h', label: 'Height (px)', value: state.doc ? state.doc.height : 256, min: 1, max: I.MAX_DIM },
      { key: 'fill', label: 'Background', type: 'select', value: 'transparent', options: [['transparent', 'Transparent'], ['white', 'White'], ['black', 'Black']] },
    ]);
    if (!r) return;
    const w = clampInt(r.w, 1, I.MAX_DIM), h = clampInt(r.h, 1, I.MAX_DIM);
    const c = makeCanvas(w, h);
    if (r.fill !== 'transparent') { const g = ctx2d(c); g.fillStyle = r.fill; g.fillRect(0, 0, w, h); }
    setDocument(c, 'untitled');
    status(`New canvas ${w}×${h}`);
  }

  async function resizeLayerDialog() {
    const l = activeLayer();
    if (!l) return;
    const ow = l.canvas.width, oh = l.canvas.height;
    const r = await modal(`Resize layer “${l.name}”`, [
      { key: 'w', label: 'Width (px)', value: ow, min: 1, max: I.MAX_DIM, onInput: (f) => { if (f.lock.checked) f.h.value = Math.max(1, Math.round((f.w.value * oh) / ow)); } },
      { key: 'h', label: 'Height (px)', value: oh, min: 1, max: I.MAX_DIM, onInput: (f) => { if (f.lock.checked) f.w.value = Math.max(1, Math.round((f.h.value * ow) / oh)); } },
      { key: 'lock', label: 'Lock aspect ratio', type: 'checkbox', value: true },
      { key: 'smooth', label: 'Resampling', type: 'select', value: '1', options: [['1', 'Smooth (antialiased)'], ['0', 'Nearest neighbor (sharp)']] },
    ]);
    if (!r) return;
    const w = clampInt(r.w, 1, I.MAX_DIM), h = clampInt(r.h, 1, I.MAX_DIM);
    replaceLayerCanvas((c) => I.resample(c, w, h, r.smooth === '1', false), `Layer resized to ${w}×${h}`);
  }

  // ---------------------------------------------------------------- wiring
  $$('.tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  $$('.tool').forEach((t) => t.addEventListener('click', () => setTool(t.dataset.tool)));

  $('#btnNew').addEventListener('click', newCanvasDialog);
  $('#emptyNew').addEventListener('click', newCanvasDialog);
  $('#btnOpen').addEventListener('click', async () => openTexture(await pickImages(false)));
  $('#emptyOpen').addEventListener('click', async () => openTexture(await pickImages(false)));
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  $('#btnExport').addEventListener('click', exportPng);
  $('#btnTuExport').addEventListener('click', exportPng);

  $('#btnZoomIn').addEventListener('click', () => zoomStep(1));
  $('#btnZoomOut').addEventListener('click', () => zoomStep(-1));
  $('#btnFit').addEventListener('click', fitView);
  $('#btnActual').addEventListener('click', () => { state.panX = 0; state.panY = 0; setZoom(1); });

  // view options
  $('#optPreviews').addEventListener('change', (e) => { state.showPreviews = e.target.checked; fitView(); });
  $('#optDim').addEventListener('change', (e) => { state.dimPreviews = e.target.checked; requestRender(); });
  $('#optBorder').addEventListener('change', (e) => { state.showBorder = e.target.checked; requestRender(); });

  // brush options
  const syncBrushSize = (v) => { state.brush.size = clampInt(v, 1, 256); $('#brushSize').value = state.brush.size; $('#brushSizeNum').value = state.brush.size; };
  $('#brushSize').addEventListener('input', (e) => syncBrushSize(e.target.value));
  $('#brushSizeNum').addEventListener('change', (e) => syncBrushSize(e.target.value));
  $('#brushColor').addEventListener('input', (e) => { state.brush.color = e.target.value; });
  $('#brushHardness').addEventListener('input', (e) => { state.brush.hardness = Number(e.target.value); });
  $('#brushOpacity').addEventListener('input', (e) => { state.brush.opacity = Number(e.target.value); });
  $('#brushShape').addEventListener('change', (e) => { state.brush.shape = e.target.value; });

  // layer buttons
  $('#btnAddImageLayer').addEventListener('click', async () => addImageLayers(await pickImages(true)));
  $('#btnAddEmptyLayer').addEventListener('click', () => {
    if (!state.doc) return;
    pushUndo();
    addLayer(makeLayer(makeCanvas(state.doc.width, state.doc.height), `Layer ${nextLayerId}`));
    docChanged(true);
  });
  $('#btnDupLayer').addEventListener('click', () => {
    const l = activeLayer();
    if (!l) return;
    pushUndo();
    addLayer({ ...l, id: nextLayerId++, name: `${l.name} copy` });
    docChanged(true);
  });
  $('#btnDelLayer').addEventListener('click', deleteLayer);
  function deleteLayer() {
    const d = state.doc, idx = activeIndex();
    if (!d || idx < 0 || d.layers.length <= 1) return;
    pushUndo();
    d.layers.splice(idx, 1);
    d.activeId = d.layers[Math.max(0, idx - 1)].id;
    docChanged(true);
  }
  function moveLayer(dir) {
    const d = state.doc, idx = activeIndex();
    const j = idx + dir;
    if (!d || idx < 0 || j < 0 || j >= d.layers.length) return;
    pushUndo();
    [d.layers[idx], d.layers[j]] = [d.layers[j], d.layers[idx]];
    docChanged(true);
  }
  $('#btnLayerUp').addEventListener('click', () => moveLayer(1));
  $('#btnLayerDown').addEventListener('click', () => moveLayer(-1));
  $('#btnMergeDown').addEventListener('click', mergeDown);
  $('#btnFlatten').addEventListener('click', flatten);

  // layer properties
  $('#layerName').addEventListener('change', (e) => {
    const l = activeLayer();
    if (l && e.target.value.trim()) { pushUndo(); l.name = e.target.value.trim(); docChanged(true); }
  });
  let opacityGesture = false;
  $('#layerOpacity').addEventListener('input', (e) => {
    const l = activeLayer();
    if (!l) return;
    if (!opacityGesture) { pushUndo(); opacityGesture = true; }
    l.opacity = Number(e.target.value) / 100;
    $('#layerOpacityVal').textContent = `${e.target.value}%`;
    compositeDirty = true; tuDirty = true; requestRender();
  });
  $('#layerOpacity').addEventListener('change', () => { opacityGesture = false; docChanged(false); });
  $('#layerBlend').addEventListener('change', (e) => {
    const l = activeLayer();
    if (!l) return;
    pushUndo(); l.blend = e.target.value; docChanged(false);
  });
  const posChange = (axis) => (e) => {
    const l = activeLayer();
    if (!l) return;
    pushUndo();
    l[axis] = Math.round(Number(e.target.value) || 0);
    docChanged(false);
  };
  $('#layerX').addEventListener('change', posChange('x'));
  $('#layerY').addEventListener('change', posChange('y'));
  $('#btnFlipH').addEventListener('click', () => replaceLayerCanvas((c) => I.flip(c, true), 'Flipped horizontally'));
  $('#btnFlipV').addEventListener('click', () => replaceLayerCanvas((c) => I.flip(c, false), 'Flipped vertically'));
  $('#btnRotate').addEventListener('click', () => replaceLayerCanvas((c) => I.rotate90(c), 'Rotated 90°'));
  $('#btnResizeLayer').addEventListener('click', resizeLayerDialog);
  $('#btnCenterLayer').addEventListener('click', () => {
    const l = activeLayer(), d = state.doc;
    if (!l) return;
    pushUndo();
    l.x = Math.round((d.width - l.canvas.width) / 2);
    l.y = Math.round((d.height - l.canvas.height) / 2);
    docChanged(false);
  });
  $('#btnOffsetHalf').addEventListener('click', () => {
    const d = state.doc;
    if (!d) return;
    pushUndo();
    const ox = Math.floor(d.width / 2), oy = Math.floor(d.height / 2);
    for (const l of d.layers) { l.x = mod(l.x + ox, d.width); l.y = mod(l.y + oy, d.height); }
    docChanged(false);
    status(`Offset all layers by ${ox}, ${oy}`);
  });

  // tile up inputs
  $('#tuX').addEventListener('change', (e) => { state.tu.x = clampInt(e.target.value, 1, 256); tuChanged(); fitView(); });
  $('#tuY').addEventListener('change', (e) => { state.tu.y = clampInt(e.target.value, 1, 256); tuChanged(); fitView(); });
  $('#tuW').addEventListener('change', (e) => {
    const [tw] = tiledSize();
    if (!tw) return;
    const w = clampInt(e.target.value, 1, I.MAX_DIM);
    state.tu.scaleX = w / tw;
    if (state.tu.lock) state.tu.scaleY = state.tu.scaleX;
    tuChanged(); fitView();
  });
  $('#tuH').addEventListener('change', (e) => {
    const [, th] = tiledSize();
    if (!th) return;
    const h = clampInt(e.target.value, 1, I.MAX_DIM);
    state.tu.scaleY = h / th;
    if (state.tu.lock) state.tu.scaleX = state.tu.scaleY;
    tuChanged(); fitView();
  });
  $('#tuLock').addEventListener('change', (e) => {
    state.tu.lock = e.target.checked;
    if (state.tu.lock) state.tu.scaleY = state.tu.scaleX;
    tuChanged(); fitView();
  });
  $$('.scale-btns button').forEach((b) => b.addEventListener('click', () => {
    state.tu.scaleX = state.tu.scaleY = Number(b.dataset.scale);
    tuChanged(); fitView();
  }));
  $$('input[name=tuMethod]').forEach((r) => r.addEventListener('change', () => {
    state.tu.method = $('input[name=tuMethod]:checked').value;
    tuChanged();
  }));
  $('#btnTuApply').addEventListener('click', () => {
    const res = getTileUpResult();
    if (!res) return;
    pushUndo();
    const d = state.doc;
    const l = makeLayer(I.cloneCanvas(res), 'Background');
    d.width = res.width; d.height = res.height;
    d.layers = [l]; d.activeId = l.id;
    state.tu.x = 1; state.tu.y = 1; state.tu.scaleX = state.tu.scaleY = 1;
    docChanged(true);
    fitView();
    status(`Document is now ${d.width}×${d.height} (Undo to revert)`);
  });

  // keyboard
  document.addEventListener('keydown', (e) => {
    if (modalOpen()) return;
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'radio' && e.target.type !== 'range';
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (k === 'o') { e.preventDefault(); $('#btnOpen').click(); }
      else if (k === 'n') { e.preventDefault(); newCanvasDialog(); }
      else if (k === 'e' || k === 's') { e.preventDefault(); exportPng(); }
      return;
    }
    if (typing) return;
    if (e.code === 'Space') { if (!state.spaceDown) { state.spaceDown = true; updateCursor(); } e.preventDefault(); return; }
    const keyTools = { v: 'move', b: 'brush', e: 'eraser', i: 'picker', h: 'pan' };
    const k = e.key.toLowerCase();
    if (state.mode === 'tilemaker' && keyTools[k]) { setTool(keyTools[k]); return; }
    if (k === '+' || k === '=') { zoomStep(1); return; }
    if (k === '-') { zoomStep(-1); return; }
    if (k === '0') { fitView(); return; }
    if (k === '1') { $('#btnActual').click(); return; }
    if (state.mode === 'tilemaker' && state.doc) {
      if (e.key === 'Delete') { deleteLayer(); return; }
      if (k === '[') { syncBrushSize(state.brush.size - (state.brush.size > 10 ? 5 : 1)); return; }
      if (k === ']') { syncBrushSize(state.brush.size + (state.brush.size >= 10 ? 5 : 1)); return; }
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key]) {
        e.preventDefault();
        const l = activeLayer();
        if (!l) return;
        const s = e.shiftKey ? 10 : 1;
        if (!e.repeat) pushUndo();
        l.x = mod(l.x + arrows[e.key][0] * s, state.doc.width);
        l.y = mod(l.y + arrows[e.key][1] * s, state.doc.height);
        docChanged(false);
      }
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') { state.spaceDown = false; updateCursor(); }
  });

  // drag and drop
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    await handleIncoming(await filesToEntries(Array.from(e.dataTransfer.files || [])));
  });
  // paste
  document.addEventListener('paste', async (e) => {
    if (modalOpen()) return;
    const files = Array.from(e.clipboardData.items || []).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); await handleIncoming(await filesToEntries(files)); }
  });

  new ResizeObserver(() => requestRender()).observe($('#viewport'));

  // init
  setMode('tilemaker');
  setTool('move');
  docChanged(true);

  // exposed for automated tests
  window.__tilemaster = { state, getComposite, getTileUpResult, setDocument, addImageLayers, exportPng, undo, redo, setMode };
})();
