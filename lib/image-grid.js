'use strict';

const { decode, encode } = require('./png-mark');

/** Minimal 5x7 bitmap font for digits 0-9 so coordinate labels render cleanly with zero external dependencies. */
const FONT_5X7 = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

function blendPixel(image, x, y, r, g, b, alpha) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const at = y * image.stride + x * image.channels;
  const inv = 1 - alpha;
  if (image.channels >= 3) {
    image.pixels[at]     = Math.round(image.pixels[at]     * inv + r * alpha);
    image.pixels[at + 1] = Math.round(image.pixels[at + 1] * inv + g * alpha);
    image.pixels[at + 2] = Math.round(image.pixels[at + 2] * inv + b * alpha);
    if (image.channels === 4) image.pixels[at + 3] = 255;
  } else {
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    image.pixels[at] = Math.round(image.pixels[at] * inv + lum * alpha);
    if (image.channels === 2) image.pixels[at + 1] = 255;
  }
}

function drawLabel(image, text, x0, y0) {
  const str = String(text);
  const pad = 2;
  const charW = 6;
  const boxW = str.length * charW + pad * 2 - 1;
  const boxH = 7 + pad * 2;
  for (let dy = 0; dy < boxH; dy++) {
    for (let dx = 0; dx < boxW; dx++) {
      blendPixel(image, x0 + dx, y0 + dy, 16, 20, 28, 0.78);
    }
  }
  for (let i = 0; i < str.length; i++) {
    const glyph = FONT_5X7[str[i]];
    if (!glyph) continue;
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '1') {
          blendPixel(image, x0 + pad + i * charW + col, y0 + pad + row, 120, 235, 255, 1);
        }
      }
    }
  }
}

/** Downscales a decoded PNG image in pure JS using area/box sampling when wider than maxWidth. */
function downscaleImage(image, maxWidth = 1280) {
  if (!maxWidth || image.width <= maxWidth) return image;
  const ratio = maxWidth / image.width;
  const width = maxWidth;
  const height = Math.max(1, Math.round(image.height * ratio));
  const stride = width * image.channels;
  const pixels = Buffer.alloc(stride * height);
  const scaleX = image.width / width;
  const scaleY = image.height / height;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, Math.floor((y + 0.5) * scaleY));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1, Math.floor((x + 0.5) * scaleX));
      const srcAt = sy * image.stride + sx * image.channels;
      const dstAt = y * stride + x * image.channels;
      for (let c = 0; c < image.channels; c++) pixels[dstAt + c] = image.pixels[srcAt + c];
    }
  }
  return { ...image, width, height, stride, pixels };
}

/**
 * Draws a subtle coordinate grid in window-pixel space over a PNG buffer so vision agents
 * can read exact (x, y) coordinates on icon-only and self-drawn UIs in a single turn.
 */
function drawCoordinateGrid(pngBuffer, { step = 100, windowWidth, windowHeight, maxWidth } = {}) {
  let image = decode(pngBuffer);
  const origW = image.width;
  const origH = image.height;
  if (maxWidth && image.width > maxWidth) image = downscaleImage(image, maxWidth);
  const winW = windowWidth || origW;
  const winH = windowHeight || origH;
  const gridStep = Math.max(20, Number(step) || 100);

  for (let wx = gridStep; wx < winW; wx += gridStep) {
    const px = Math.round((wx / winW) * image.width);
    for (let py = 0; py < image.height; py++) blendPixel(image, px, py, 0, 200, 255, 0.35);
    drawLabel(image, wx, px + 2, 2);
  }
  for (let wy = gridStep; wy < winH; wy += gridStep) {
    const py = Math.round((wy / winH) * image.height);
    for (let px = 0; px < image.width; px++) blendPixel(image, px, py, 0, 200, 255, 0.35);
    drawLabel(image, wy, 2, py + 2);
  }
  return {
    buffer: encode(image),
    width: image.width,
    height: image.height,
    originalWidth: origW,
    originalHeight: origH,
    windowWidth: Math.round(winW),
    windowHeight: Math.round(winH),
    gridStep,
  };
}

/** Downscales a PNG buffer if wider than maxWidth. */
function downscalePng(pngBuffer, { maxWidth = 1280 } = {}) {
  const image = decode(pngBuffer);
  const origW = image.width;
  const origH = image.height;
  if (!maxWidth || image.width <= maxWidth) {
    return { buffer: pngBuffer, width: origW, height: origH, originalWidth: origW, originalHeight: origH };
  }
  const scaled = downscaleImage(image, maxWidth);
  return { buffer: encode(scaled), width: scaled.width, height: scaled.height, originalWidth: origW, originalHeight: origH };
}

/** Samples mean RGB and luminance of a rectangular region in image pixels. */
function sampleRegion(pngBuffer, { x = 0, y = 0, width, height } = {}) {
  const image = decode(pngBuffer);
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(image.width, Math.ceil(x0 + (width ?? image.width)));
  const y1 = Math.min(image.height, Math.ceil(y0 + (height ?? image.height)));
  let rSum = 0, gSum = 0, bSum = 0, count = 0;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const at = py * image.stride + px * image.channels;
      const r = image.pixels[at];
      const g = image.channels >= 3 ? image.pixels[at + 1] : r;
      const b = image.channels >= 3 ? image.pixels[at + 2] : r;
      rSum += r; gSum += g; bSum += b; count++;
    }
  }
  if (!count) return { count: 0, r: 0, g: 0, b: 0, luminance: 0 };
  const r = Math.round(rSum / count), g = Math.round(gSum / count), b = Math.round(bSum / count);
  return { count, r, g, b, luminance: Math.round(0.299 * r + 0.587 * g + 0.114 * b) };
}

/** Computes fraction of pixels that changed between two PNG buffers inside an optional region. */
function regionDiff(pngA, pngB, region = {}, channelTolerance = 12) {
  const a = decode(pngA);
  const b = decode(pngB);
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const x0 = Math.max(0, Math.floor(region.x ?? 0));
  const y0 = Math.max(0, Math.floor(region.y ?? 0));
  const x1 = Math.min(w, Math.ceil(x0 + (region.width ?? w)));
  const y1 = Math.min(h, Math.ceil(y0 + (region.height ?? h)));
  let changed = 0, total = 0;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const atA = py * a.stride + px * a.channels;
      const atB = py * b.stride + px * b.channels;
      const dr = Math.abs(a.pixels[atA] - b.pixels[atB]);
      const dg = a.channels >= 3 && b.channels >= 3 ? Math.abs(a.pixels[atA + 1] - b.pixels[atB + 1]) : dr;
      const db = a.channels >= 3 && b.channels >= 3 ? Math.abs(a.pixels[atA + 2] - b.pixels[atB + 2]) : dr;
      if (dr > channelTolerance || dg > channelTolerance || db > channelTolerance) changed++;
      total++;
    }
  }
  return { total, changed, diffRatio: total ? changed / total : 0 };
}

/**
 * Prepares a compact inline image for MCP / visual agents.
 * Uses the warm Windows System.Drawing worker for fast JPEG compression + grid when available,
 * and falls back cleanly to pure-JS PNG downscaling + coordinate grid everywhere else.
 */
async function prepareInlineImage(pngBuffer, {
  maxWidth = 1280,
  grid = false,
  gridStep = 100,
  format = 'jpeg',
  quality = 75,
  windowWidth,
  windowHeight,
  worker,
} = {}) {
  if (worker && typeof worker.processImage === 'function') {
    try {
      const processed = await worker.processImage({
        base64: pngBuffer.toString('base64'),
        format,
        quality,
        max_width: maxWidth,
        grid: Boolean(grid),
        grid_step: gridStep,
        window_width: windowWidth,
        window_height: windowHeight,
      });
      return { ...processed, gridStep: grid ? gridStep : undefined };
    } catch {
      // Fall through to pure-JS PNG path if worker is unavailable (e.g. non-Windows)
    }
  }
  const result = grid
    ? drawCoordinateGrid(pngBuffer, { step: gridStep, windowWidth, windowHeight, maxWidth })
    : { ...downscalePng(pngBuffer, { maxWidth }), windowWidth, windowHeight };
  return {
    data: result.buffer.toString('base64'),
    mimeType: 'image/png',
    width: result.width,
    height: result.height,
    originalWidth: result.originalWidth,
    originalHeight: result.originalHeight,
    windowWidth: result.windowWidth ?? result.originalWidth,
    windowHeight: result.windowHeight ?? result.originalHeight,
    ...(grid ? { gridStep: result.gridStep } : {}),
  };
}

module.exports = { drawCoordinateGrid, downscalePng, sampleRegion, regionDiff, prepareInlineImage };
