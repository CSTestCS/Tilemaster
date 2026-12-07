'use strict';
/* Pure image helpers shared by both modes. Exposed as window.Imaging. */
(function () {
  const MAX_DIM = 16384;            // largest side we allow for any canvas
  const MAX_PIXELS = 16384 * 16384; // Chromium canvas area limit (268M px)

  const mod = (a, n) => ((a % n) + n) % n;

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function ctx2d(c) {
    return c.getContext('2d', { willReadFrequently: false });
  }

  function cloneCanvas(src) {
    const c = makeCanvas(src.width, src.height);
    ctx2d(c).drawImage(src, 0, 0);
    return c;
  }

  /**
   * Draws `img` at (x, y) on a W×H canvas so that whatever falls off one edge
   * re-enters from the opposite edge (toroidal wrap). Works for images larger
   * than the canvas too.
   */
  function drawWrapped(ctx, img, x, y, W, H) {
    const lw = img.width, lh = img.height;
    let sx = mod(Math.round(x), W);
    while (sx > -lw) sx -= W;
    sx += W;
    let sy = mod(Math.round(y), H);
    while (sy > -lh) sy -= H;
    sy += H;
    for (let px = sx; px < W; px += W) {
      for (let py = sy; py < H; py += H) {
        ctx.drawImage(img, px, py);
      }
    }
  }

  /** Repeat `src` nx × ny times into a new canvas. */
  function tile(src, nx, ny) {
    const c = makeCanvas(src.width * nx, src.height * ny);
    const g = ctx2d(c);
    g.imageSmoothingEnabled = false;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        g.drawImage(src, i * src.width, j * src.height);
      }
    }
    return c;
  }

  /** Build a copy of `src` with a border of (px, py) pixels taken from the opposite sides. */
  function wrapPad(src, px, py) {
    const c = makeCanvas(src.width + 2 * px, src.height + 2 * py);
    const g = ctx2d(c);
    g.imageSmoothingEnabled = false;
    const W = c.width, H = c.height;
    // drawWrapped on the padded canvas with period = src size
    for (let x = px - Math.ceil(px / src.width) * src.width; x < W; x += src.width) {
      for (let y = py - Math.ceil(py / src.height) * src.height; y < H; y += src.height) {
        g.drawImage(src, x, y);
      }
    }
    return c;
  }

  /** Halve repeatedly (high quality) until within 2× of the target – avoids aliasing on big downscales. */
  function stepDown(src, tw, th) {
    let cur = src;
    while (cur.width >= tw * 2 || cur.height >= th * 2) {
      const nw = cur.width >= tw * 2 ? Math.max(1, Math.floor(cur.width / 2)) : cur.width;
      const nh = cur.height >= th * 2 ? Math.max(1, Math.floor(cur.height / 2)) : cur.height;
      const c = makeCanvas(nw, nh);
      const g = ctx2d(c);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(cur, 0, 0, nw, nh);
      cur = c;
    }
    return cur;
  }

  /**
   * Resize `src` to w × h.
   *   smooth = true  → antialiased (bilinear/bicubic + multi-step downscale)
   *   smooth = false → nearest neighbour (hard pixels)
   *   seamless = true → treat the image as tiling, so edge pixels are filtered
   *                     against the opposite edge (keeps the result seamless).
   */
  function resample(src, w, h, smooth, seamless = true) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const out = makeCanvas(w, h);
    const g = ctx2d(out);
    if (!smooth) {
      g.imageSmoothingEnabled = false;
      g.drawImage(src, 0, 0, w, h);
      return out;
    }
    if (w === src.width && h === src.height) {
      g.drawImage(src, 0, 0);
      return out;
    }
    const sx = w / src.width, sy = h / src.height;
    let padX = 0, padY = 0;
    if (seamless) {
      padX = Math.min(src.width, Math.ceil(Math.max(2, 2 / sx)) + 1);
      padY = Math.min(src.height, Math.ceil(Math.max(2, 2 / sy)) + 1);
      const pw = src.width + 2 * padX, ph = src.height + 2 * padY;
      if (pw > MAX_DIM * 2 || ph > MAX_DIM * 2 || pw * ph > MAX_PIXELS) { padX = padY = 0; }
    }
    const padded = padX || padY ? wrapPad(src, padX, padY) : src;
    const fullW = padded.width * sx, fullH = padded.height * sy;
    const reduced = stepDown(padded, Math.ceil(fullW), Math.ceil(fullH));
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(reduced, -padX * sx, -padY * sy, fullW, fullH);
    return out;
  }

  /**
   * Pixel-center sampling: every output pixel takes the exact colour of the
   * source pixel under its centre. With a 1024px image of 16 big "pixels",
   * resizing to 16 picks the middle of each block, so no colours are blended.
   */
  function resampleCenter(src, w, h) {
    w = Math.max(1, Math.round(w));
    h = Math.max(1, Math.round(h));
    const sw = src.width, sh = src.height;
    const sd = ctx2d(src).getImageData(0, 0, sw, sh).data;
    const out = makeCanvas(w, h);
    const g = ctx2d(out);
    const od = g.createImageData(w, h);
    const d = od.data;
    const xs = new Int32Array(w);
    for (let x = 0; x < w; x++) xs[x] = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / w));
    for (let y = 0; y < h; y++) {
      const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / h));
      const row = sy * sw;
      for (let x = 0; x < w; x++) {
        const si = (row + xs[x]) * 4, di = (y * w + x) * 4;
        d[di] = sd[si]; d[di + 1] = sd[si + 1]; d[di + 2] = sd[si + 2]; d[di + 3] = sd[si + 3];
      }
    }
    g.putImageData(od, 0, 0);
    return out;
  }

  function flip(src, horizontal) {
    const c = makeCanvas(src.width, src.height);
    const g = ctx2d(c);
    if (horizontal) { g.translate(src.width, 0); g.scale(-1, 1); }
    else { g.translate(0, src.height); g.scale(1, -1); }
    g.drawImage(src, 0, 0);
    return c;
  }

  function rotate90(src) {
    const c = makeCanvas(src.height, src.width);
    const g = ctx2d(c);
    g.translate(src.height, 0);
    g.rotate(Math.PI / 2);
    g.drawImage(src, 0, 0);
    return c;
  }

  function canvasToPngBytes(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (!blob) { reject(new Error('Could not encode PNG (image may be too large).')); return; }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, 'image/png');
    });
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image'));
      img.src = url;
    });
  }

  async function imageToCanvas(url) {
    const img = await loadImage(url);
    const c = makeCanvas(img.naturalWidth, img.naturalHeight);
    ctx2d(c).drawImage(img, 0, 0);
    return c;
  }

  window.Imaging = {
    MAX_DIM, MAX_PIXELS, mod, makeCanvas, ctx2d, cloneCanvas, drawWrapped, tile,
    wrapPad, resample, resampleCenter, flip, rotate90, canvasToPngBytes, imageToCanvas,
  };
})();
