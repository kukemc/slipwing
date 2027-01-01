'use strict';

const http = require('node:http');
const { randomUUID, timingSafeEqual } = require('node:crypto');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopback(host) {
  return LOOPBACK_HOSTS.has(String(host ?? '127.0.0.1').trim().toLowerCase());
}

function tokenMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try { resolve(JSON.parse(raw)); } catch (err) { reject(Object.assign(new Error('Parse error: ' + err.message), { statusCode: 400, jsonRpcCode: -32700 })); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

/**
 * Remote-capable Streamable HTTP MCP server using Node's built-in http module (zero external dependencies).
 * Keeps the warm Win32 worker and window strategy cache alive across requests.
 * Enforces mandatory Bearer token auth whenever bound to a non-loopback host.
 */
async function serveHttp({
  handleMessage,
  health = () => ({ ok: true }),
  host = '127.0.0.1',
  port = 3388,
  token = process.env.SLIPWING_MCP_TOKEN || '',
  onClose,
}) {
  if (!isLoopback(host) && !token) {
    throw Object.assign(new Error('Refusing to bind HTTP MCP server to non-loopback host "' + host + '" without --token or SLIPWING_MCP_TOKEN.'), { code: 'INVALID_ARGS' });
  }

  const sessions = new Set();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));

    if (token) {
      const auth = String(req.headers.authorization || '');
      const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!tokenMatches(provided, token)) {
        return sendJson(res, 401, { ok: false, error: 'Unauthorized: valid Bearer token required.' }, { 'www-authenticate': 'Bearer' });
      }
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { ok: true, ...health() });
    }

    if (url.pathname !== '/mcp') {
      return sendJson(res, 404, { ok: false, error: 'Not found. Use POST /mcp or GET /health.' });
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (sid) sessions.delete(String(sid));
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed. Use POST /mcp.' }, { allow: 'POST, DELETE' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err.jsonRpcCode) return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: err.jsonRpcCode, message: err.message } });
      return sendJson(res, err.statusCode || 400, { ok: false, error: err.message });
    }

    if (!body) {
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty request body' } });
    }

    let sessionId = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
    const isBatch = Array.isArray(body);
    const messages = isBatch ? body : [body];
    if (!sessionId && messages.some(m => m?.method === 'initialize')) {
      sessionId = randomUUID();
      sessions.add(sessionId);
    }

    const responses = [];
    for (const msg of messages) {
      const reply = await handleMessage(msg);
      if (reply !== undefined) responses.push(reply);
    }

    const headers = sessionId ? { 'mcp-session-id': sessionId } : {};
    if (!responses.length) {
      res.writeHead(202, headers);
      res.end();
      return;
    }
    return sendJson(res, 200, isBatch ? responses : responses[0], headers);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(port), host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : Number(port);

  return {
    server,
    host,
    port: actualPort,
    url: 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + actualPort + '/mcp',
    healthUrl: 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + actualPort + '/health',
    close: async () => {
      await new Promise(resolve => server.close(() => resolve()));
      await onClose?.();
    },
  };
}

module.exports = { serveHttp, isLoopback, tokenMatches };
