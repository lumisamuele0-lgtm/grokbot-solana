'use strict';
// Scenario dal vivo (1/12/2026): wallet seguiti con transazioni ogni pochi minuti (più tante transazioni «spam» che li citano
// senza essere loro), riavvio/pausa con ore di storico accumulato, diario pieno di righe ripetute, inseguimento sulla curva.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const Curve = require('../src/pumpcurve');
const jup = require('../src/jupiter');

const W = '649ot18fccD6Mc9V4aHWTdoSVCuqAEtg9aWuxBA9cRoU';
const SPAMMER = 'HJvA1AuetuTPYdeEqntxroXWjw8iTBwx1Ly5w6UsJxXp';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MEME = 'Meme111111111111111111111111111111111111111';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;

function mk() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrt-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC', pollSec: 2 }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  const now = Date.now(); e.market.prices[USDC] = { usd: 1, ts: now }; e.market.prices[SOL] = { usd: 100, ts: now };
  e.lastPriceOk = now; e.refreshBalances = async () => {}; e.cfg.trading = true;
  e.copy.whyIdle = () => ({ level: e.cfg.trading ? 'ok' : 'stop' });
  e.copy.follow(W);
  return e;
}
// catena finta: firme dalla più nuova, con «until» e «limit» come getSignaturesForAddress
function fakeChain() {
  const list = []; const txs = new Map();
  const add = (kind, secAgo = 0, mint = MEME) => {
    const signature = `sig${++n}`; const blockTime = Math.floor((Date.now() - secAgo * 1000) / 1000);
    const signer = kind === 'spam' ? SPAMMER : W;
    const buy = kind === 'buy'; const sell = kind === 'sell';
    txs.set(signature, { blockTime, meta: { err: null, preBalances: [buy ? 3e9 : 1e9], postBalances: [buy ? 2e9 : sell ? 2e9 : 1e9],
      preTokenBalances: sell ? [{ owner: W, mint, uiTokenAmount: { uiAmount: 1000 } }] : [], postTokenBalances: buy ? [{ owner: W, mint, uiTokenAmount: { uiAmount: 1000 } }] : [] },
      transaction: { signatures: [signature], message: { accountKeys: [{ pubkey: signer, signer: true }, { pubkey: W, signer: false }] } } });
    list.unshift({ signature, blockTime, err: null }); return signature;
  };
  const rpc = {
    calls: 0, r429hi: 0,
    signatures: async (w, { limit = 100, until } = {}) => { rpc.calls++; const out = []; for (const s of list) { if (s.signature === until) break; out.push(s); if (out.length >= limit) break; } return out; },
    tx: async (sig) => { rpc.calls++; return txs.get(sig) || null; },
    account: async () => null, status: () => ({}),
  };
  return { list, add, rpc };
}

test('tempo reale: un acquisto nuovo si vede entro pochi secondi anche in mezzo a transazioni spam (websocket assente)', async () => {
  const e = mk(); const ch = fakeChain(); e.copy.rpc = ch.rpc;
  for (let i = 0; i < 5; i++) ch.add('spam', 300 - i * 30);
  const seen = []; e.copy._onLeaderBuy = async (f, sw) => { seen.push({ sw, at: Date.now() }); };
  e.copy.startPoller();
  try {
    await sleep(800); // primo giro: punto di partenza
    const t0 = Date.now();
    const spam = setInterval(() => ch.add('spam'), 250);
    await sleep(700); const sig = ch.add('buy');
    while (!seen.length && Date.now() - t0 < 12000) await sleep(50);
    clearInterval(spam);
    assert.strictEqual(seen.length, 1, 'acquisto visto'); assert.strictEqual(seen[0].sw.sig || sig, sig);
    const lag = (seen[0].at - t0 - 700) / 1000; assert.ok(lag < 4, `visto dopo ${lag.toFixed(1)} s (atteso ≤ pollSec)`);
    // il websocket «copre» il wallet ma tace: la rete di sicurezza resta entro 8 s
    e.copy.ws = { readyState: 1 }; e.copy.wsSubs = new Map([[W, 1]]); e.copy.wsAlive = Date.now();
    assert.ok(e.copy.pollPlan().slowMs <= 8000);
    e.copy.pollMult = 4; assert.ok(e.copy.pollPlan().fastMs <= 8000 && e.copy.pollPlan().slowMs <= 8000, 'anche con il backoff massimo');
  } finally { e.copy.stopPoller(); }
});

test('riavvio con ore di storico: nessuna operazione vecchia trattata come nuova, niente raffica nel diario; poi le nuove si vedono', async () => {
  const e = mk(); const ch = fakeChain(); e.copy.rpc = ch.rpc;
  const old = ch.add('buy', 6 * 3600); e.st.copy.cursors[W] = old; // cursore salvato prima dello spegnimento
  for (let i = 0; i < 40; i++) ch.add(['buy', 'sell', 'spam', 'notswap'][i % 4], 5 * 3600 - i * 400);
  const before = (e.st.copy.activity || []).length; let buys = 0; e.copy._onLeaderBuy = async () => { buys++; };
  await e.copy._pollStep(Date.now()); // primo giro dopo l'avvio
  assert.strictEqual(buys, 0, 'nessun acquisto vecchio passato ai controlli');
  assert.strictEqual(e.st.copy.cursors[W], ch.list[0].signature, 'ripartito dall\'ultima firma');
  const act = e.st.copy.activity.slice(0, e.st.copy.activity.length - before);
  assert.ok(act.length <= 1 && act.every((x) => x.kind === 'resume'), JSON.stringify(act.map((x) => x.kind)));
  assert.ok(ch.rpc.calls <= 2, `nessuna lettura dello storico (${ch.rpc.calls} chiamate)`);
  assert.ok(!(e.st.copy.skips || []).length, 'nessuno «troppo tardi»');
  // ora un acquisto nuovo
  ch.add('buy'); e.copy.lastPeriodic = 0; e.copy.lastPollAt = {};
  await e.copy._pollStep(Date.now()); assert.strictEqual(buys, 1);
});

test('pausa → Avvia: si riparte da adesso; con una copia aperta si legge lo storico solo per non perdere la sua vendita', async () => {
  const e = mk(); const ch = fakeChain(); e.copy.rpc = ch.rpc; e.copy.pausedSince = null;
  ch.add('spam', 4000); e.st.copy.cursors[W] = ch.list[0].signature;
  e.book.positions.push({ id: 'p1', mint: MEME, symbol: 'MEME', copy: { wallet: W }, qty: 1, qtyRaw: '1000000', decimals: 6, costBase: 10, side: 'LONG' });
  e.cfg.trading = false; await e.copy._pollStep(Date.now()); assert.ok(e.copy.pausedSince, 'in pausa: nessun controllo');
  for (let i = 0; i < 12; i++) ch.add(i === 7 ? 'sell' : 'buy', 3000 - i * 200);
  e.cfg.trading = true; const sells = []; let buys = 0;
  e.copy._onLeaderSell = async (f, sw) => { sells.push(sw.mint); }; e.copy._onLeaderBuy = async () => { buys++; };
  await e.copy._pollStep(Date.now());
  assert.deepStrictEqual(sells, [MEME], 'la sua vendita del token che abbiamo copiato viene gestita');
  assert.strictEqual(buys, 0, 'gli acquisti vecchi no');
  const kinds = e.st.copy.activity.slice(0, 4).map((x) => x.kind);
  assert.ok(kinds.includes('stale') && kinds.filter((k) => k === 'stale').length === 1, kinds.join(','));
});

test('diario: righe ripetute (non-swap, vendite di token non copiati, vecchie) accorpate con il conteggio', () => {
  const e = mk(); const f = e.copy.followed()[0];
  e.copy.act('copy', 'Ho copiato qualcuno', { wallet: W });
  for (let i = 0; i < 60; i++) e.copy.act('notswap', `${e.copy.uname(f)} ha fatto un'operazione che non è una compravendita di token: niente da copiare`, { wallet: W });
  for (let i = 0; i < 40; i++) e.copy.act('seen-sell', `${e.copy.uname(f)} ha venduto il 20% del token Meme…1111 che non avevo copiato: niente da fare`, { wallet: W, mint: MEME });
  const a = e.st.copy.activity;
  assert.ok(a.length <= 4, `righe: ${a.length}`);
  assert.ok(a.some((x) => x.kind === 'copy'), 'l\'avvenimento vero resta');
  assert.match(a.find((x) => x.kind === 'notswap').text, /ha fatto 60 operazioni/);
  assert.match(a.find((x) => x.kind === 'seen-sell').text, /ha venduto in 40 volte il token/);
});

test('firme già lette non si rielaborano (cursore su un blocco poi scartato)', async () => {
  const e = mk(); const ch = fakeChain(); e.copy.rpc = ch.rpc; e.copy.pausedSince = null;
  ch.add('spam', 10); e.st.copy.cursors[W] = ch.list[0].signature;
  ch.add('buy', 5); let buys = 0; e.copy._onLeaderBuy = async () => { buys++; };
  await e.copy._pollWallet(e.copy.followed()[0], Date.now()); assert.strictEqual(buys, 1);
  e.st.copy.cursors[W] = 'firma-sparita'; // il nodo non la trova più: rimanda le ultime firme
  await e.copy._pollWallet(e.copy.followed()[0], Date.now()); assert.strictEqual(buys, 1, 'nessun doppione');
});

test('inseguimento sulla curva: si confronta col prezzo subito DOPO il suo acquisto, non col suo prezzo medio', async () => {
  const e = mk(); const real = jup.quote;
  // trader primo acquirente: 4 SOL a inizio curva → prezzo dopo di lui +12% rispetto al suo medio (dati reali di NateNateNateNat)
  const x1 = 34.03; const postSol = (x1 * x1) / Curve.CURVE_K; const avgSol = postSol / 1.119;
  const qty = 4.06 / avgSol; const nowPx = postSol * 1.05 * 100; // adesso +5% rispetto al prezzo dopo di lui
  e.copy.market = async () => ({ venue: 'curve', liqUsd: 400, priceUsd: nowPx, ageMin: 1, symbol: 'NAT' });
  e.market.safety[MEME] = { ts: Date.now(), mintAuthority: null, freezeAuthority: null, token2022Ext: false, decimals: 6 };
  e.market.prices[MEME] = { usd: nowPx, ts: Date.now() };
  jup.quote = async (i, o, amt) => ({ inAmount: String(amt), outAmount: String(Math.floor((Number(amt) / 1e6 / nowPx) * 1e6)), priceImpactPct: '0.001' });
  try {
    const sw = { side: 'BUY', mint: MEME, qty, solSpent: 4.06, sig: 'nat', t: Date.now() - 2000, curvePostSol: x1 };
    const p = await e.copy._onLeaderBuy(e.copy.followed()[0], sw, Date.now());
    assert.ok(p && p.copy, 'copiato: il prezzo è salito solo del 5% dopo di lui');
    const sw2 = { ...sw, mint: 'Meme211111111111111111111111111111111111111', curvePostSol: null };
    e.market.safety[sw2.mint] = e.market.safety[MEME];
    const r = await e.copy._onLeaderBuy(e.copy.followed()[0], sw2, Date.now());
    assert.ok(!r || !r.copy, 'senza il prezzo dopo di lui si usa il suo medio (+17%): saltato come prima');
  } finally { jup.quote = real; }
});
