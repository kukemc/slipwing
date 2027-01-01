'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { encode } = require('../lib/png-mark');
const { serveHttpMode } = require('../lib/mcp-server');

function tinyPng() {
  const w = 120, h = 80, stride = w * 4;
  const pixels = Buffer.alloc(stride * h, 60);
  return encode({ width: w, height: h, color: 6, channels: 4, stride, pixels });
}

test('serveHttpMode refuses non-loopback host without Bearer token', async () => {
  await assert.rejects(
    () => serveHttpMode({ host: '0.0.0.0', port: 0, token: '' }),
    /Refusing to bind HTTP MCP server to non-loopback host/,
  );
});

test('serveHttpMode enforces Bearer auth and serves tools + inline images in-process', async () => {
  const png = tinyPng();
  const ad = async args => {
    if (args[0] === 'list-windows') {
      return [{ id: 'w-50', pid: 1234, app_name: 'QQMusic.exe', title: 'Track A', visible: true, minimized: false, bounds: { width: 120, height: 80 } }];
    }
    if (args[0] === 'screenshot') return { data: png.toString('base64'), width: 120, height: 80, scale_factor: 1 };
    return { ok: true };
  };
  const worker = {
    isAlive: () => true,
    getWindowClass: async () => ({ class_name: 'TXGuiFoundation' }),
    media: async ({ action, app }) => ({ action, active: { app: app || 'QQMusic.exe', title: 'Track A', status: 'Playing' }, sessions: [] }),
  };

  const srv = await serveHttpMode({ host: '127.0.0.1', port: 0, token: 'secret-token-123', ad, worker });
  try {
    // 1. Unauthorized without token
    const unauth = await fetch(srv.healthUrl);
    assert.equal(unauth.status, 401);

    // 2. Authorized /health
    const headers = { 'content-type': 'application/json', authorization: 'Bearer secret-token-123' };
    const health = await fetch(srv.healthUrl, { headers }).then(r => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.workerAlive, true);

    // 3. initialize returns Mcp-Session-Id
    const initRes = await fetch(srv.url, {
      method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get('mcp-session-id');
    assert.ok(sid);

    // 4. desktop_inspect returns BOTH text JSON and inline MCP image block
    const inspectBody = await fetch(srv.url, {
      method: 'POST', headers: { ...headers, 'mcp-session-id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'desktop_inspect', arguments: { app: 'QQMusic', grid: true } } }),
    }).then(r => r.json());
    assert.equal(inspectBody.result.isError, false);
    assert.equal(inspectBody.result.content.length, 2);
    assert.equal(inspectBody.result.content[0].type, 'text');
    assert.equal(inspectBody.result.content[1].type, 'image');
    assert.equal(inspectBody.result.content[1].mimeType, 'image/png');
    assert.equal(inspectBody.result.structuredContent.data.strategy.kind, 'self-drawn');

    // 5. desktop_media works via shared warm worker
    const mediaBody = await fetch(srv.url, {
      method: 'POST', headers: { ...headers, 'mcp-session-id': sid },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'desktop_media', arguments: { action: 'status', app: 'QQMusic' } } }),
    }).then(r => r.json());
    assert.equal(mediaBody.result.isError, false);
    assert.equal(mediaBody.result.structuredContent.data.active.title, 'Track A');

    // 6. DELETE /mcp closes session
    const delRes = await fetch(srv.url, { method: 'DELETE', headers: { ...headers, 'mcp-session-id': sid } });
    assert.equal(delRes.status, 204);
  } finally {
    await srv.close();
  }
});
