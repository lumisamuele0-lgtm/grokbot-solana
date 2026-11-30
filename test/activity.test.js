'use strict';
// «Cosa sta facendo adesso»: diario in parole semplici, frase grande, riga per trader, salvato e nel report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { plainReason, plainIssue, plainExit } = require('../src/copy');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const jup = require('../src/jupiter');

const W = '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const M = 'CopyMint11111111111111111111111111111111111';
function mkE(dir) {
  const d = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'sbact-'));
  if (!dir) fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC' }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  const now = Date.now(); e.market.prices[USDC] = { usd: 1, ts: now }; e.market.prices[SOL] = { usd: 100, ts: now }; e.market.prices[M] = { usd: 0.01, ts: now };
  e.lastPriceOk = now; e.refreshBalances = async () => {};
  e.market.stats[M] = { symbol: 'COPY', decimals: 6 };
  e.market.safety[M] = { ts: now, rugScore: 1, danger: [], holderRisk: false, mintAuthority: null, freezeAuthority: null, token2022Ext: false, decimals: 6 };
  e.copy.tokenMarket = async () => ({ liqUsd: 250000, ageMin: 600, symbol: 'COPY', priceUsd: e.market.prices[M].usd });
  e.copy.username = null;
  if (!dir) e.copy.follow(W);
  e.followed = e.copy.followed()[0]; if (e.followed) e.followed.username = 'gar0u';
  return { e, d };
}
const quoteStub = (e) => async (i, o, amt) => (i === USDC ? { outAmount: String(Math.floor((Number(amt) / 1e6 / e.market.prices[M].usd) * 1e6)), priceImpactPct: '0.001' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * e.market.prices[M].usd * 1e6)), priceImpactPct: '0' });
// tx firmate dal trader: un acquisto (SOL → token) oppure un trasferimento (nessun token)
const txBuy = () => ({ slot: 9, blockTime: Math.floor(Date.now() / 1000), meta: { err: null, preBalances: [2e9], postBalances: [1e9], preTokenBalances: [], postTokenBalances: [{ owner: W, mint: M, uiTokenAmount: { uiAmount: 10000 } }] }, transaction: { signatures: ['b'], message: { accountKeys: [{ pubkey: W, signer: true }] } } });
const txXfer = () => ({ slot: 9, blockTime: Math.floor(Date.now() / 1000), meta: { err: null, preBalances: [2e9], postBalances: [1.99e9], preTokenBalances: [], postTokenBalances: [] }, transaction: { signatures: ['x'], message: { accountKeys: [{ pubkey: W, signer: true }] } } });

test('motivi in parole semplici: liquidità, token nuovo, prezzo già salito, sniper, ritardo, uscite', () => {
  assert.strictEqual(plainReason('liquidità 12.000 $ < 50000 $'), 'troppa poca liquidità (12.000 $, minimo 50000 $)');
  assert.strictEqual(plainReason('token nato da 4 min (< 15): sniper'), 'token troppo nuovo (nato da 4 min)');
  assert.strictEqual(plainReason("prezzo già +22% sopra l'ingresso del trader (max 15%)"), 'il prezzo era già salito del 22% rispetto al suo acquisto');
  assert.match(plainReason('trader escluso dai filtri: sniper: 60.7% degli acquisti nei primi 60 s di vita del token'), /trader escluso: compra nei primissimi secondi.*sniper/);
  assert.match(plainReason('acquisto di 300 s fa (> 120 s): troppo tardi'), /5 minuti dopo: troppo tardi/); assert.match(plainReason('acquisto di 95 s fa (> 60 s): troppo tardi'), /95 secondi dopo/);
  assert.strictEqual(plainIssue("63.4% dell'utile da un solo trade (colpo fortunato)"), 'quasi tutto il suo guadagno viene da un solo colpo fortunato');
  assert.match(plainExit('Stop-loss -21.3% (copia)'), /sceso del 21%/);
  assert.strictEqual(plainExit('Il trader gar0u ha venduto · 1 presa parziale'), 'il trader ha venduto, esco anche io');
  assert.strictEqual(plainReason('motivo nuovo mai visto'), 'motivo nuovo mai visto', 'motivo sconosciuto: lasciato com\'è');
});

test('diario: avvio, osservazione, operazione non-swap, acquisto visto e copiato, saltato con motivo, presa di profitto, uscita col trader; frase grande e righe per trader', async () => {
  const real = jup.quote;
  try {
    const { e } = mkE(); jup.quote = quoteStub(e); const f = e.followed;
    assert.strictEqual(e.copy.activityView().now.text, 'Sono in pausa: premi Avvia per iniziare');
    assert.match(e.copy.activityView().traders[0].doing, /in pausa/);
    e.setTrading(true); assert.strictEqual(e.st.copy.activity[0].kind, 'start');
    let seq = [[{ signature: 'c0' }]]; let txs = {};
    e.copy.rpc = { signatures: async () => seq.shift() || [], tx: async (s) => txs[s], status: () => ({}) };
    await e.copy._pollWallet(f, Date.now()); assert.strictEqual(e.st.copy.activity[0].kind, 'watch');
    seq = [[{ signature: 'x1' }]]; txs = { x1: txXfer() };
    await e.copy._pollWallet(f, Date.now()); assert.strictEqual(e.st.copy.activity[0].kind, 'notswap'); assert.match(e.st.copy.activity[0].text, /non è una compravendita/);
    seq = [[{ signature: 'b1' }]]; txs = { b1: txBuy() };
    await e.copy._pollWallet(f, Date.now());
    const kinds = e.st.copy.activity.slice(0, 2).map((a) => a.kind); assert.deepStrictEqual(kinds, ['copy', 'seen-buy']);
    assert.match(e.st.copy.activity[1].text, /^gar0u ha comprato il token Copy…1111 per 1,00 SOL/);
    assert.match(e.st.copy.activity[0].text, /^Ho copiato gar0u: ho comprato .* di \$COPY/);
    assert.match(e.copy.activityView().now.text, /^Ho copiato gar0u/);
    assert.match(e.copy.activityView().traders[0].doing, /copia aperta su \$COPY/);
    assert.ok(e.copy.activityView().traders[0].lastActivity > 0);
    // prezzo già salito: saltato con motivo semplice
    e.market.prices[M] = { usd: 0.0125, ts: Date.now() }; e.book.cooldown = {};
    const p = e.book.positions[0]; e.book.positions = []; // per non avere «ce l'ho già»
    await e.copy._onLeaderBuy(f, { side: 'BUY', mint: M, qty: 10000, solSpent: 1, sig: 's2', t: Date.now() }, Date.now());
    assert.match(e.st.copy.activity[0].text, /^Non ho copiato gar0u su \$COPY \(Copy…1111\): il prezzo era già salito del 25% rispetto al suo acquisto$/);
    e.book.positions = [p];
    // presa di profitto e uscita col trader
    e.market.prices[M] = { usd: 0.0135, ts: Date.now() }; e.lastPriceOk = Date.now();
    await e.monitor(); assert.strictEqual(e.st.copy.activity[0].kind, 'tp'); assert.match(e.st.copy.activity[0].text, /Presa di profitto su \$COPY.*ho venduto il 50%/);
    await e.copy._onLeaderSell(f, { side: 'SELL', mint: M, sellPct: 1 }, Date.now());
    const ex = e.st.copy.activity.find((a) => a.kind === 'leader-exit'); assert.ok(ex); assert.match(ex.text, /il trader ha venduto, esco anche io · guadagno/);
    // report conciso con il diario
    const rep = e.report().copy.activity; assert.ok(rep.items.length >= 6 && rep.items.length <= 30); assert.ok(rep.now.text); assert.strictEqual(rep.traders[0].user, 'gar0u');
    assert.ok('lastCheck' in rep && 'nextCheck' in rep && rep.sources);
    e.setTrading(false); assert.strictEqual(e.st.copy.activity[0].kind, 'pause');
  } finally { jup.quote = real; }
});

test('nessuna transazione nuova: una sola riga ogni 10 minuti; diario limitato a 200 e salvato dopo il riavvio', async () => {
  const { e, d } = mkE(); e.cfg.trading = true;
  e.copy.startedAt = Date.now() - 11 * 60000;
  e.copy._quiet(Date.now()); e.copy._quiet(Date.now());
  assert.strictEqual(e.st.copy.activity.filter((a) => a.kind === 'quiet').length, 1);
  assert.match(e.st.copy.activity[0].text, /Nessuna operazione nuova del trader negli ultimi 10 minuti/);
  for (let i = 0; i < 260; i++) e.copy.act('skip', `prova ${i}`);
  assert.strictEqual(e.st.copy.activity.length, 200);
  e.save(); if (e.stWriter && e.stWriter.flush) e.stWriter.flush();
  const { e: e2 } = mkE(d);
  assert.strictEqual(e2.st.copy.activity.length, 200); assert.strictEqual(e2.st.copy.activity[0].text, 'prova 259');
  assert.strictEqual(e2.copy.followed().length, 1); assert.strictEqual(e2.cfg.trading, false, 'dopo il riavvio riparte in pausa');
});

test('righe ripetute raggruppate e ritardi lunghi in minuti', () => {
  const { e } = mkE();
  for (let i = 0; i < 3; i++) e.copy.act('notswap', "gar0u ha fatto un'operazione che non è una compravendita di token (per esempio un trasferimento): niente da copiare", { wallet: W });
  assert.strictEqual(e.st.copy.activity.length, 1); assert.match(e.st.copy.activity[0].text, /^gar0u ha fatto 3 operazioni che non sono compravendite/);
  assert.match(plainReason('acquisto di 2596 s fa (> 120 s): troppo tardi'), /43 minuti dopo/);
  assert.strictEqual(e.copy.activityView().sources.dexscreener, null, 'non ancora usata: non è un errore');
});
