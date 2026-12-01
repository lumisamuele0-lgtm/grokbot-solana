'use strict';
// copie più rapide: corsia prioritaria RPC, controllo di riserva ogni 2-3 s solo dove il websocket non copre,
// rallentamento sui 429, cursore che non perde transazioni, controlli in parallelo, latenza misurata
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const C = require('../src/config');
const { ReadRpc } = require('../src/rpc');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const jup = require('../src/jupiter');

const W = '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP';
const W2 = 'HJvA1AuetuTPYdeEqntxroXWjw8iTBwx1Ly5w6UsJxXp';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const M = 'CopyMint11111111111111111111111111111111111';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mk(cfg = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbspeed-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC', ...cfg }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  const now = Date.now(); e.market.prices[USDC] = { usd: 1, ts: now }; e.market.prices[SOL] = { usd: 100, ts: now }; e.market.prices[M] = { usd: 0.01, ts: now };
  e.lastPriceOk = now; e.refreshBalances = async () => {}; e.cfg.trading = true;
  e.market.stats[M] = { symbol: 'COPY', decimals: 6 };
  e.market.safety[M] = { ts: now, rugScore: 1, danger: [], holderRisk: false, mintAuthority: null, freezeAuthority: null, token2022Ext: false, decimals: 6 };
  e.copy.tokenMarket = async () => ({ liqUsd: 250000, ageMin: 600, symbol: 'COPY', priceUsd: 0.01 });
  e.copy.follow(W);
  return e;
}

test('pollSec: predefinito 3 s, minimo 2; la migrazione v21 porta 10 s → 3 s ma rispetta una scelta diversa', () => {
  assert.strictEqual(C.DEFAULTS.pollSec, 3); assert.deepStrictEqual(C.LIMITS.pollSec, [2, 120]);
  assert.strictEqual(C.sanitize({ pollSec: 1 }, C.DEFAULTS).pollSec, 2);
  assert.strictEqual(C.migrateConfig({ cfgVersion: 20, pollSec: 10 }).cfg.pollSec, 3);
  assert.strictEqual(C.migrateConfig({ cfgVersion: 20, pollSec: 30 }).cfg.pollSec, 30);
  assert.strictEqual(C.migrateConfig({ cfgVersion: 20, pollSec: 5 }).cfg.pollSec, 5);
});

test('RPC: la corsia prioritaria passa davanti alle chiamate in coda; firme lette a «confirmed»; i 429 si contano', async () => {
  const order = []; let n = 0;
  const rpc = new ReadRpc({ endpoints: ['https://a.example', 'https://b.example'], minGapMs: 0, fetchFn: async (url, o) => {
    const b = JSON.parse(o.body); order.push(b.method + (b.params[0] || '')); await sleep(5);
    if (++n === 1) return { status: 429, ok: false };
    return { status: 200, ok: true, json: async () => ({ result: b.params }) };
  } });
  const lo = [rpc.call('lo', ['1']), rpc.call('lo', ['2']), rpc.call('lo', ['3'])];
  const hi = rpc.fast().signatures(W, { limit: 5 });
  const res = await hi; await Promise.all(lo);
  assert.strictEqual(res[1].commitment, 'confirmed');
  assert.ok(order.indexOf('getSignaturesForAddress' + W) < order.indexOf('lo3'), order.join(','));
  assert.strictEqual(rpc.status().r429, 1);
});

test('cursore: una transazione appena confermata ma non ancora leggibile non va persa (riletta al giro dopo)', async () => {
  const e = mk(); const f = e.copy.followed()[0]; e.st.copy.cursors[W] = 'old';
  const bt = Math.floor(Date.now() / 1000);
  let ready = false; const seen = [];
  e.copy.rpc = { signatures: async () => [{ signature: 's2', blockTime: bt }, { signature: 's1', blockTime: bt }], tx: async (s) => { seen.push(s); return s === 's2' && !ready ? null : { transaction: { message: { accountKeys: [{ pubkey: 'x', signer: true }] } } }; } };
  await e.copy._pollWallet(f, Date.now());
  assert.strictEqual(e.st.copy.cursors[W], 's1', 'il cursore si ferma prima della transazione non leggibile');
  assert.ok(e.copy.retryAt[W] > Date.now() - 5, 'riletta tra ~1 s');
  ready = true; e.copy.rpc.signatures = async () => [{ signature: 's2', blockTime: bt }];
  await e.copy._pollWallet(f, Date.now());
  assert.strictEqual(e.st.copy.cursors[W], 's2'); assert.deepStrictEqual(seen, ['s1', 's2', 's2']);
});

test('lavoratore: ogni 3 s i wallet non coperti dal websocket, ogni 8 s quelli coperti; chiamate distribuite; 429 → rallenta', async () => {
  const e = mk(); e.copy.follow(W2); e.copy.whyIdle = () => ({ level: 'ok' });
  const polled = []; e.copy._pollWallet = async (f) => { polled.push(f.wallet); return 0; };
  e.copy.pollMult = 1; e.copy.lastPollAt = {}; e.copy.urgent = new Set(); e.copy.rpc.r429 = 0;
  let t = 1e12;
  for (let i = 0; i < 40; i++) { await e.copy._pollStep(t); t += 250; } // 10 s
  const a = polled.filter((w) => w === W).length; const b = polled.filter((w) => w === W2).length;
  assert.ok(a >= 3 && a <= 4 && b >= 3 && b <= 4, `≈ ogni 3 s ciascuno (${a}, ${b})`);
  // websocket vivo e iscritto a W: W solo ogni 30 s, W2 resta a 3 s
  e.copy.ws = { readyState: 1 }; e.copy.wsSubs = new Map([[W, 7]]); e.copy.wsAlive = Date.now();
  polled.length = 0;
  for (let i = 0; i < 40; i++) { e.copy.wsAlive = Date.now(); await e.copy._pollStep(t); t += 250; }
  assert.ok(polled.filter((w) => w === W).length <= 2, 'coperto dal websocket: rete di sicurezza ogni 8 s');
  assert.ok(polled.filter((w) => w === W2).length >= 3);
  // avviso del websocket: controllo immediato
  polled.length = 0; e.copy.urgent.add(W); await e.copy._pollStep(t); assert.deepStrictEqual(polled, [W]);
  // 429: l'intervallo raddoppia
  e.copy._pollWallet = async () => { e.copy.rpc.r429hi++; return 0; };
  e.copy.urgent.add(W2); await e.copy._pollStep(t); assert.strictEqual(e.copy.pollMult, 2);
  assert.strictEqual(e.copy.pollPlan(Date.now()).fastMs, 6000);
  // bot in pausa: nessuna chiamata
  e.cfg.trading = false; e.copy.whyIdle = () => ({ level: 'stop' }); polled.length = 0; e.copy._pollWallet = async (f) => { polled.push(f.wallet); };
  for (let i = 0; i < 20; i++) { await e.copy._pollStep(t); t += 500; } assert.strictEqual(polled.length, 0);
});

test('copia: mercato, autorità mint e quote Jupiter partono insieme; latenza «copiato dopo N s» nel diario e media nella scheda', async () => {
  const e = mk(); const real = jup.quote; const starts = {}; const t0 = Date.now();
  e.market.safety = {}; // niente cache: autorità lette ora (senza RugCheck)
  const chain = require('../src/chain'); const realMi = chain.mintInfo;
  chain.mintInfo = async () => { starts.mint = Date.now() - t0; await sleep(150); return { mintAuthority: null, freezeAuthority: null, risky2022: [], decimals: 6 }; };
  e.copy.tokenMarket = async () => { starts.market = Date.now() - t0; await sleep(150); return { liqUsd: 250000, ageMin: 600, symbol: 'COPY', priceUsd: 0.01 }; };
  let calls = 0;
  jup.quote = async (i, o, amt) => { calls++; if (starts.quote == null) starts.quote = Date.now() - t0; await sleep(150); return i === USDC ? { inAmount: String(amt), outAmount: String(Math.floor((Number(amt) / 1e6 / 0.01) * 1e6)), priceImpactPct: '0.001' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * 0.01 * 1e6)), priceImpactPct: '0.001' }; };
  try {
    const sw = { side: 'BUY', mint: M, qty: 1000, sig: 'sigB', t: Date.now() - 3000, seenAt: Date.now() - 100 };
    const p = await e.copy._onLeaderBuy(e.copy.followed()[0], sw, Date.now());
    assert.ok(p && p.copy, 'copiato');
    assert.ok(starts.quote < 60 && starts.market < 60 && starts.mint < 60, `in parallelo ${JSON.stringify(starts)}`);
    assert.strictEqual(e.market.safety[M].rugSkipped, true, 'per le copie niente attesa RugCheck');
    assert.strictEqual(calls, 2, 'quote d\'acquisto riusata: solo quella + la via di vendita');
    assert.ok(p.copy.lagSec >= 3 && p.copy.lagSec <= 5, `latenza ${p.copy.lagSec}`);
    const a = e.copy.activityView ? e.copy.activityView() : e.copy.view().activity;
    const it = (a.items || []).find((x) => x.kind === 'copy'); assert.match(it.text, /copiato dopo [3-5] s/);
    assert.ok(a.latency.copy && a.latency.copy.avgSec >= 3 && a.latency.copy.avgSec < 6);
  } finally { jup.quote = real; chain.mintInfo = realMi; }
});

test('copia sulla curva Pump.fun standard: nessuna seconda quote di vendita (il programma ricompra sempre)', async () => {
  const e = mk(); const real = jup.quote; const ins = [];
  e.copy.market = async () => ({ venue: 'curve', liqUsd: 3000, priceUsd: 0.01, ageMin: 5, symbol: 'CRV' });
  jup.quote = async (i, o, amt) => { ins.push(i); return { inAmount: String(amt), outAmount: String(Math.floor((Number(amt) / 1e6 / 0.01) * 1e6)), priceImpactPct: '0.001' }; };
  try {
    const p = await e.copy._onLeaderBuy(e.copy.followed()[0], { side: 'BUY', mint: M, qty: 1000, sig: 'c1', t: Date.now() - 1000 }, Date.now());
    assert.ok(p && p.copy); assert.deepStrictEqual(ins, [USDC]);
  } finally { jup.quote = real; }
});

test('websocket che non avvisa: se il controllo periodico trova una transazione senza avviso, quel wallet torna al ritmo veloce', async () => {
  const e = mk(); e.copy.whyIdle = () => ({ level: 'ok' });
  e.copy.pollMult = 1; e.copy.lastPollAt = {}; e.copy.urgent = new Set(); e.copy.rpc.r429 = 0;
  e.copy.ws = { readyState: 1, close() {} }; e.copy.wsSubs = new Map([[W, 7]]); e.copy.wsAlive = Date.now();
  const now = Date.now(); assert.strictEqual(e.copy.wsCovers(W, now), true);
  e.copy._pollWallet = async () => 1; // transazione nuova trovata dal controllo periodico, nessun avviso
  await e.copy._pollStep(now);
  assert.strictEqual(e.copy.wsCovers(W, now + 1000), false, 'non più considerato coperto');
  assert.strictEqual(e.copy.sources.ws.missed, 1);
  // con un avviso recente invece è tutto normale
  const e2 = mk(); e2.copy.whyIdle = () => ({ level: 'ok' }); e2.copy.pollMult = 1; e2.copy.lastPollAt = {}; e2.copy.urgent = new Set(); e2.copy.rpc.r429 = 0;
  e2.copy.ws = { readyState: 1 }; e2.copy.wsSubs = new Map([[W, 7]]); e2.copy.wsAlive = Date.now(); e2.copy.wsNotifAt = { [W]: Date.now() };
  e2.copy._pollWallet = async () => 1; await e2.copy._pollStep(Date.now());
  assert.strictEqual(e2.copy.wsCovers(W, Date.now()), true);
});

test('notifica push alla copia: «Copiato <trader>: ho comprato … di $SIMBOLO (dopo N s)»', async () => {
  const e = mk(); const real = jup.quote; const got = [];
  e.on('notify', (m) => got.push({ k: m.kind, ...m }));
  jup.quote = async (i, o, amt) => (i === USDC ? { inAmount: String(amt), outAmount: String(Math.floor((Number(amt) / 1e6 / 0.01) * 1e6)), priceImpactPct: '0.001' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * 0.01 * 1e6)), priceImpactPct: '0.001' });
  try {
    e.copy.followed()[0].username = 'gar0u';
    const p = await e.copy._onLeaderBuy(e.copy.followed()[0], { side: 'BUY', mint: M, qty: 1000, sig: 'n1', t: Date.now() - 4000 }, Date.now());
    assert.ok(p);
    assert.strictEqual(got.length, 1); assert.strictEqual(got[0].k, 'copy'); assert.match(got[0].title, /copia \(SIM\)/);
    assert.match(got[0].body, /^Copiato gar0u: ho comprato 50,00 USDC di \$COPY \(dopo [4-6] s\)$/);
    assert.ok(!('push' in e.st.copy.activity[0]), 'il diario non salva il messaggio push');
    e.market.prices[M] = { usd: 0.012, ts: Date.now() };
    await e.copy._onLeaderSell(e.copy.followed()[0], { side: 'SELL', mint: M }, Date.now());
    const c = got.find((x) => x.k === 'close'); assert.ok(c, 'notifica di chiusura'); assert.match(c.body, /^Chiusa la copia di gar0u su \$COPY: .* · [+−][\d,]+ USDC \([+−][\d,]+%\)$/);
  } finally { jup.quote = real; }
});
