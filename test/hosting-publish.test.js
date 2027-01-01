'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot, req, post, login, apost } = require('../tests/security/helpers');

test('REPORT_KEY: GET /api/report accetta il bearer della variabile, rifiuta gli altri', async () => {
  const key = 'report-key-test-value-32chars!!';
  const s = await boot({ REPORT_KEY: key });
  try {
    const ok = await req(s.base, '/api/report', { headers: { authorization: `Bearer ${key}` } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.ok, true);
    assert.strictEqual(ok.json.mode, 'SIM');
    const bad = await req(s.base, '/api/report', { headers: { authorization: 'Bearer wrong-key-value-not-the-secret' } });
    assert.strictEqual(bad.status, 401);
    const missing = await req(s.base, '/api/report');
    assert.strictEqual(missing.status, 401);
  } finally { await s.close(); }
});

test('hosting pubblicato: accesso Grok senza PIN, Avvia rifiutato, REALE bloccato', async () => {
  const s = await boot({ CURSOR_APP_ID: 'app_test_publish' });
  try {
    const denied = await req(s.base, '/api/state');
    assert.strictEqual(denied.status, 401);
    const st = await req(s.base, '/api/auth/status', { headers: { 'x-grok-verified': '1' } });
    assert.strictEqual(st.status, 200);
    assert.strictEqual(st.json.loggedIn, true);
    assert.ok(st.json.csrf);
    assert.ok(st.token);
    const state = await req(s.base, '/api/state', { cookie: st.token, headers: { 'x-grok-verified': '1' } });
    assert.strictEqual(state.status, 200);
    assert.strictEqual(state.json.host.published, true);
    assert.strictEqual(state.json.host.loop, false);
    assert.strictEqual(state.json.mode, 'SIM');
    assert.strictEqual(state.json.trading, false);
    const start = await apost(s.base, { cookie: st.token, csrf: st.json.csrf }, '/api/trading', { on: true }, { headers: { 'x-grok-verified': '1', 'sec-fetch-site': 'same-origin', origin: 'https://copy-desk.example' } });
    assert.strictEqual(start.status, 400);
    assert.match(start.json.error, /processo continuo/);
    assert.strictEqual(s.engine.cfg.trading, false);
    const real = await apost(s.base, { cookie: st.token, csrf: st.json.csrf }, '/api/mode', { mode: 'REAL', confirm: 'ATTIVA REALE' }, { headers: { 'x-grok-verified': '1', origin: 'https://copy-desk.example', 'sec-fetch-site': 'same-origin' } });
    assert.strictEqual(real.status, 403);
    assert.strictEqual(s.engine.cfg.mode, 'SIM');
  } finally { await s.close(); }
});

test('regole copy invarianti', () => {
  const C = require('../src/config');
  assert.strictEqual(C.DEFAULTS.copyPct, 5);
  assert.strictEqual(C.DEFAULTS.slPct, 20);
  assert.strictEqual(C.DEFAULTS.tpPct, 150);
  assert.strictEqual(C.DEFAULTS.partialPct, 30);
  assert.strictEqual(C.DEFAULTS.partialFrac, 50);
  assert.strictEqual(C.DEFAULTS.trailPct, 15);
  assert.strictEqual(C.DEFAULTS.deadHours, 6);
  assert.strictEqual(C.DEFAULTS.exitWhenLeaderExits, true);
  assert.strictEqual(C.DEFAULTS.maxLagSec, 120);
  assert.strictEqual(C.DEFAULTS.maxChasePct, 15);
  assert.strictEqual(C.DEFAULTS.excludeSnipers, true);
  assert.strictEqual(C.DEFAULTS.realSpot, false);
  assert.strictEqual(require('../src/perps').REAL_SHORTS_ENABLED, false);
});
