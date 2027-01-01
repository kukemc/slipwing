'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { encode, decode } = require('../lib/png-mark');
const { drawCoordinateGrid, downscalePng, sampleRegion, regionDiff, prepareInlineImage } = require('../lib/image-grid');

function makeSolidPng(width, height, [r, g, b]) {
  const channels = 4;
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = r; pixels[i * 4 + 1] = g; pixels[i * 4 + 2] = b; pixels[i * 4 + 3] = 255;
  }
  return encode({ width, height, color: 6, channels, stride, pixels });
}

test('drawCoordinateGrid draws gridlines and labels onto PNG in window-pixel space', () => {
  const src = makeSolidPng(300, 200, [30, 30, 30]);
  const out = drawCoordinateGrid(src, { step: 100, windowWidth: 300, windowHeight: 200 });
  assert.equal(out.width, 300);
  assert.equal(out.height, 200);
  assert.equal(out.gridStep, 100);
  const decoded = decode(out.buffer);
  // Pixel at vertical gridline x=100, y=50 should be brighter/cyan-tinted compared to (30,30,30)
  const at = 50 * decoded.stride + 100 * decoded.channels;
  assert.ok(decoded.pixels[at + 2] > 80, 'gridline blue channel should be blended');
});

test('downscalePng reduces wide images while preserving aspect ratio', () => {
  const wide = makeSolidPng(400, 200, [100, 120, 140]);
  const scaled = downscalePng(wide, { maxWidth: 200 });
  assert.equal(scaled.width, 200);
  assert.equal(scaled.height, 100);
  assert.equal(scaled.originalWidth, 400);
});

test('sampleRegion and regionDiff detect color and pixel changes accurately', () => {
  const grey = makeSolidPng(40, 40, [80, 80, 80]);
  const red = makeSolidPng(40, 40, [220, 40, 40]);
  const stats = sampleRegion(red, { x: 5, y: 5, width: 10, height: 10 });
  assert.equal(stats.r, 220);
  assert.equal(stats.g, 40);
  assert.equal(stats.b, 40);

  const sameDiff = regionDiff(grey, grey, { x: 0, y: 0, width: 20, height: 20 });
  assert.equal(sameDiff.diffRatio, 0);
  const changedDiff = regionDiff(grey, red, { x: 0, y: 0, width: 20, height: 20 });
  assert.equal(changedDiff.diffRatio, 1);
});

test('prepareInlineImage uses warm worker when available and falls back to pure-JS PNG', async () => {
  const src = makeSolidPng(250, 150, [50, 50, 50]);
  const viaWorker = await prepareInlineImage(src, {
    grid: true,
    gridStep: 100,
    worker: {
      processImage: async req => ({ data: 'FAKEJPEG', mimeType: 'image/jpeg', width: 250, height: 150, windowWidth: 250, windowHeight: 150, receivedGrid: req.grid }),
    },
  });
  assert.equal(viaWorker.mimeType, 'image/jpeg');
  assert.equal(viaWorker.data, 'FAKEJPEG');

  const fallback = await prepareInlineImage(src, {
    grid: true,
    gridStep: 100,
    worker: { processImage: async () => { throw new Error('no windows'); } },
  });
  assert.equal(fallback.mimeType, 'image/png');
  assert.equal(fallback.gridStep, 100);
  assert.ok(Buffer.from(fallback.data, 'base64').length > 100);
});
