// Published host API. Grok Bot sign-in is the only gate; this handler must return JSON, never the PIN page.
import { createRequire } from 'node:module';
import { getIdentity } from '../cursor/identity.js';

const require = createRequire(import.meta.url);
const instances = new Map();

async function boot(stage) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { createApp } = require('../src/app');
  const { hydrate } = require('../src/persist');
  const dataDir = path.join(os.tmpdir(), stage === 'preview' ? 'grokbot-data-preview' : 'grokbot-data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  await hydrate(dataDir, stage);
  const ctx = createApp({
    dataDir,
    env: { ...process.env, DEMO_MODE: '1', TRUST_PROXY: '1', GROK_GATE: '1' },
  });
  const server = ctx.app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return { port: server.address().port };
}

function ready(stage) {
  const key = stage === 'preview' ? 'preview' : 'production';
  if (!instances.has(key)) {
    instances.set(key, boot(key).catch((error) => {
      instances.delete(key);
      throw error;
    }));
  }
  return instances.get(key);
}

function json(status, body) {
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
}

async function handle(request) {
  let identity;
  try {
    identity = await getIdentity(request);
  } catch {
    return json(401, { error: 'Accesso richiesto' });
  }
  if (!identity.verified) return json(401, { error: 'Accesso richiesto', reason: identity.reason });

  let port;
  try {
    ({ port } = await ready(identity.stage === 'preview' ? 'preview' : 'production'));
  } catch {
    return json(503, { error: 'Archivio non disponibile' });
  }

  const url = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete('x-grok-verified');
  headers.delete('host');
  headers.set('x-grok-verified', '1');
  headers.set('x-forwarded-proto', 'https');
  const init = { method: request.method, headers, redirect: 'manual' };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = await request.arrayBuffer();

  let upstream;
  try {
    upstream = await fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
  } catch {
    return json(503, { error: 'API non disponibile' });
  }
  const { flush } = require('../src/persist');
  await flush();
  const out = new Headers(upstream.headers);
  out.set('cache-control', 'private, no-store');
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

export const GET = handle;
export const POST = handle;
export const HEAD = handle;
