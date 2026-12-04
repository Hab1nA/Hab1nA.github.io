#!/usr/bin/env node
/**
 * Zero-dependency reference host for /api/status.
 *
 *   node server/server.mjs --static . --port 8787
 *
 * Env:
 *   GITHUB_TOKEN   token with public repo + pages read (optional but recommended)
 *   GITHUB_USER    default Hab1nA
 *   PAGES_REPO     default Hab1nA/Hab1nA.github.io
 *   PROBE_URLS     comma list, name=url or url
 *   USAGE_FILE     optional JSON summary: { todayTokens, todayCostUsd, updatedAt }
 *   CACHE_TTL      seconds, default 300
 *   ALLOW_ORIGIN   default *
 *   HOST           default 127.0.0.1
 */

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { buildStatus } from './status-core.mjs';
import { buildContributions } from './contributions.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8'
};

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

function parseProbes(value) {
  const source = value && value.trim()
    ? value.split(',')
    : ['site=https://hab1na.github.io/', 'github=https://api.github.com/'];

  return source
    .map((item, index) => {
      const entry = item.trim();
      const eq = entry.indexOf('=');
      const hasName = eq > 0 && !entry.slice(0, eq).includes('/');
      const name = hasName ? entry.slice(0, eq).trim() : 'probe' + (index + 1);
      const url = hasName ? entry.slice(eq + 1).trim() : entry;
      return { name, url };
    })
    .filter((entry) => /^https?:\/\//.test(entry.url));
}

const PORT = Number(readArg('--port', process.env.PORT || 8787));
const HOST = readArg('--host', process.env.HOST || '127.0.0.1');
const STATIC_DIR = readArg('--static', process.env.STATIC_DIR || '');
const ROOT = STATIC_DIR ? path.resolve(STATIC_DIR) : null;

const USER = process.env.GITHUB_USER || 'Hab1nA';
const PAGES_REPO = process.env.PAGES_REPO || 'Hab1nA/Hab1nA.github.io';
const TOKEN = process.env.GITHUB_TOKEN || '';
const PAGES_TOKEN = process.env.PAGES_TOKEN || TOKEN;
const PROBES = parseProbes(process.env.PROBE_URLS);
const USAGE_FILE = process.env.USAGE_FILE || '';
const TTL = Math.max(30, Number(process.env.CACHE_TTL || 300)) * 1000;
const CONTRIB_API = process.env.CONTRIB_API || 'https://github-contributions-api.jogruber.de/v4';
const CONTRIB_TTL = Math.max(300, Number(process.env.CONTRIB_CACHE_TTL || 3600)) * 1000;
const ALLOW_ORIGINS = (process.env.ALLOW_ORIGIN || '*')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const ADMIN_TOKEN = process.env.STATUS_ADMIN_TOKEN || '';

let snapshot = null;
let snapshotAt = 0;
let inflight = null;
let lastForced = 0;
let contribSnapshot = null;
let contribAt = 0;
let contribInflight = null;

async function readUsage() {
  if (!USAGE_FILE) return null;
  try {
    const data = JSON.parse(await readFile(USAGE_FILE, 'utf8'));
    if (!data || typeof data !== 'object') return null;

    const summary = {};
    ['todayTokens', 'todayCostUsd', 'updatedAt', 'window'].forEach((key) => {
      if (data[key] !== undefined) summary[key] = data[key];
    });
    return Object.keys(summary).length ? summary : null;
  } catch (error) {
    return null;
  }
}

async function getStatus(force) {
  const now = Date.now();

  if (!force && snapshot && now - snapshotAt < TTL) {
    return { payload: snapshot, age: Math.round((now - snapshotAt) / 1000), stale: false };
  }

  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const data = await buildStatus({
        user: USER,
        pagesRepo: PAGES_REPO,
        token: TOKEN,
        pagesToken: PAGES_TOKEN,
        probes: PROBES,
        usage: await readUsage()
      });

      if (data.ok) {
        snapshot = data;
        snapshotAt = Date.now();
        return { payload: data, age: 0, stale: false };
      }

      if (snapshot) {
        return { payload: snapshot, age: Math.round((Date.now() - snapshotAt) / 1000), stale: true };
      }

      return { payload: data, age: 0, stale: false };
    } catch (error) {
      if (snapshot) {
        return { payload: snapshot, age: Math.round((Date.now() - snapshotAt) / 1000), stale: true };
      }
      throw error;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

async function getContributions() {
  const now = Date.now();

  if (contribSnapshot && now - contribAt < CONTRIB_TTL) {
    return { payload: contribSnapshot, age: Math.round((now - contribAt) / 1000), stale: false };
  }

  if (contribInflight) return contribInflight;

  contribInflight = (async () => {
    try {
      const data = await buildContributions({ user: USER, apiBase: CONTRIB_API });
      contribSnapshot = data;
      contribAt = Date.now();
      return { payload: data, age: 0, stale: false };
    } catch (error) {
      if (contribSnapshot) {
        return { payload: contribSnapshot, age: Math.round((Date.now() - contribAt) / 1000), stale: true };
      }
      throw error;
    } finally {
      contribInflight = null;
    }
  })();

  return contribInflight;
}

function cors(req, res) {
  const origin = req.headers.origin;
  let allow = '*';

  if (!ALLOW_ORIGINS.includes('*')) {
    allow = origin && ALLOW_ORIGINS.includes(origin) ? origin : ALLOW_ORIGINS[0];
    res.setHeader('vary', 'Origin');
  }

  res.setHeader('access-control-allow-origin', allow);
  res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  res.setHeader('access-control-allow-headers', 'accept, content-type, x-status-token');
}

function sendJSON(res, status, body, headers) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'x-content-type-options': 'nosniff',
    ...headers
  });
  res.end(payload);
}

async function serveStatus(req, res, url) {
  const requested = url.searchParams.get('fresh') === '1';
  const authorized = Boolean(ADMIN_TOKEN) && req.headers['x-status-token'] === ADMIN_TOKEN;
  let force = false;
  if (requested && authorized && Date.now() - lastForced >= 10000) {
    force = true;
    lastForced = Date.now();
  }

  cors(req, res);
  try {
    const result = await getStatus(force);
    const body = {
      ...result.payload,
      cache: { age: result.age, stale: result.stale, ttl: TTL / 1000 }
    };
    const ok = body.ok !== false;
    sendJSON(res, ok ? 200 : 503, body, {
      'cache-control': force
        ? 'no-store'
        : 'public, max-age=60, stale-while-revalidate=240'
    });
  } catch (error) {
    sendJSON(res, 503, { ok: false, generatedAt: new Date().toISOString(), error: 'status unavailable' }, {
      'cache-control': 'no-store'
    });
  }
}

async function serveContributions(req, res) {
  cors(req, res);
  try {
    const result = await getContributions();
    sendJSON(res, 200, {
      ...result.payload,
      cache: { age: result.age, stale: result.stale, ttl: CONTRIB_TTL / 1000 }
    }, {
      'cache-control': 'public, max-age=300, stale-while-revalidate=3600'
    });
  } catch (error) {
    sendJSON(res, 503, {
      ok: false,
      generatedAt: new Date().toISOString(),
      error: 'contributions unavailable'
    }, { 'cache-control': 'no-store' });
  }
}

async function serveStatic(req, res, url) {
  if (!ROOT) {
    sendJSON(res, 404, { ok: false, error: 'not found' }, { 'cache-control': 'no-store' });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    sendJSON(res, 400, { ok: false, error: 'bad path' }, { 'cache-control': 'no-store' });
    return;
  }

  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = path.resolve(ROOT, relative);
  const relativeToRoot = path.relative(ROOT, target);

  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
    sendJSON(res, 403, { ok: false, error: 'forbidden' }, { 'cache-control': 'no-store' });
    return;
  }

  const blocked = relativeToRoot.split(/[\\/]/).some((segment) =>
    segment.startsWith('.') || segment === 'server' || segment === 'node_modules'
  );
  if (blocked) {
    sendJSON(res, 404, { ok: false, error: 'not found' }, { 'cache-control': 'no-store' });
    return;
  }

  try {
    let info = await stat(target);
    if (info.isDirectory()) {
      target = path.join(target, 'index.html');
      info = await stat(target);
    }
    if (!info.isFile()) throw new Error('not a file');

    const body = await readFile(target);
    res.writeHead(200, {
      'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    sendJSON(res, 404, { ok: false, error: 'not found' }, { 'cache-control': 'no-store' });
  }
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url || '/', 'http://localhost');

  if (req.method === 'OPTIONS') {
    cors(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    cors(req, res);
    sendJSON(res, 405, { ok: false, error: 'method not allowed' }, { allow: 'GET, HEAD, OPTIONS' });
    return;
  }

  try {
    if (url.pathname === '/api/status' || url.pathname === '/api/status/') {
      await serveStatus(req, res, url);
    } else if (url.pathname === '/api/contributions' || url.pathname === '/api/contributions/') {
      await serveContributions(req, res);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    if (!res.headersSent) {
      sendJSON(res, 500, { ok: false, error: 'internal error' }, { 'cache-control': 'no-store' });
    }
  } finally {
    console.log(new Date().toISOString(), req.method, url.pathname, res.statusCode, Date.now() - started + 'ms');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`status server http://${HOST}:${PORT}/api/status`);
  if (ROOT) console.log(`static root ${ROOT}`);
  if (!TOKEN) console.log('GITHUB_TOKEN not set: unauthenticated GitHub API (60 req/h)');
});