'use strict';
// Token sulla curva Pump.fun: liquidità e prezzo letti on-chain, soglie adatte a Pump.fun, simbolo + indirizzo breve.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const Cv = require('../src/pumpcurve');
const C = require('../src/config');
const { parseSwap } = require('../src/copy');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const jup = require('../src/jupiter');

const W = '649ot18fccD6Mc9V4aHWTdoSVCuqAEtg9aWuxBA9cRoU';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const M = '53455BWmKiJfpryjhr8eZB3RKsqE1eMcY5jbiNMCpump';
const M2 = '24ZwDhoTZa3d3SpGL79idSofizZKQdcpSLsmzsQYpump';
// account della curva (206 byte come quelli veri): riserve virtuali/vere in unità minime
function curveBuf({ vTok, vSol, realTok, realSol, complete = false }) {
  const b = Buffer.alloc(206); b.writeBigUInt64LE(BigInt(Math.round(vTok * 1e6)), 8); b.writeBigUInt64LE(BigInt(Math.round(vSol * 1e9)), 16);
  b.writeBigUInt64LE(BigInt(Math.round(realTok * 1e6)), 24); b.writeBigUInt64LE(BigInt(Math.round(realSol * 1e9)), 32); b.writeBigUInt64LE(BigInt(1e15), 40); b[48] = complete ? 1 : 0; return b;
}
const acct = (o) => ({ value: { owner: Cv.PUMP_PROGRAM, data: [curveBuf(o).toString('base64'), 'base64'] } });

test('curva Pump.fun: PDA vera, decodifica, prezzo e quote con commissione (come Jupiter)', () => {
  assert.strictEqual(Cv.curvePda(M), 'ANx4mDSrspisJKnW4XcvwLcWHtsqUVPLDcf6Bgtdp6cV', 'stesso indirizzo del pair «pumpfun» su DexScreener');
  // riserve lette dal vivo il 30/11 su CATECOIN: Jupiter dava 6 084 796 token per 0,5 SOL
  const c = Cv.decodeCurve(curveBuf({ vTok: 587105080.08, vSol: 54.828, realTok: 307205080.08, realSol: 24.828 }));
  assert.ok(Math.abs(c.priceSol - 54.828 / 587105080.08) < 1e-15); assert.strictEqual(c.complete, false); assert.ok(Math.abs(c.realSol - 24.828) < 1e-6);
  const live = Cv.decodeCurve(curveBuf({ vTok: 550.0e6, vSol: 50.74, realTok: 270e6, realSol: 20.74 }));
  const q = Cv.curveBuyQuote(live, 0.5); assert.ok(q.impactPct > 2 && q.impactPct < 3, `impatto ${q.impactPct}`);
  const q0 = Cv.curveBuyQuote(live, 0.5, 0); assert.ok(q.tokensOut < q0.tokensOut * 0.99, 'la commissione Pump.fun riduce i token ricevuti');
  const s = Cv.curveSellQuote(live, q.tokensOut); assert.ok(s.solOut < 0.5 * 0.98, 'andata e ritorno: si perdono commissioni e slittamento');
});

function mkE(over = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcurve-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC' }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  const now = Date.now(); e.market.prices[USDC] = { usd: 1, ts: now }; e.market.prices[SOL] = { usd: 70, ts: now };
  e.lastPriceOk = now; e.refreshBalances = async () => {}; e.cfg.trading = true;
  e.market.safety[M] = { ts: now, rugScore: 1, danger: [], holderRisk: false, mintAuthority: null, freezeAuthority: null, token2022Ext: false, decimals: 6 };
  e.copy.follow(W); e.copy.followed()[0].username = 'gar0u';
  e.copy.rpc = { account: async () => over.account || null, signatures: async () => [], status: () => ({}) };
  e.copy.tokenMarket = over.dex || (async () => ({ liqUsd: null, ageMin: 30, symbol: 'CTC', name: 'CATECOIN', priceUsd: 7e-6, pair: 'ANx4', dex: 'pumpfun' }));
  return e;
}
// 30 SOL di riserve vere (≈ 2 100 $ a 70 $/SOL), token nato da 30 min
const healthy = { vTok: 587e6, vSol: 60, realTok: 307e6, realSol: 30 };

test('copia su curva Pump.fun: liquidità = SOL veri × prezzo SOL, prezzo dalla curva, etichetta $CTC (5345…pump)', async () => {
  const real = jup.quote;
  try {
    const e = mkE({ account: acct(healthy) }); const f = e.copy.followed()[0];
    const pxUsd = (60 / 587e6) * 70;
    jup.quote = async (i, o, amt) => (i === USDC ? { outAmount: String(Math.floor((Number(amt) / 1e6 / pxUsd) * 0.98 * 1e6)), priceImpactPct: '0.006' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * pxUsd * 0.98 * 1e6)), priceImpactPct: '0.006' });
    const mk = await e.copy.market(M); assert.strictEqual(mk.venue, 'curve'); assert.ok(Math.abs(mk.liqUsd - 2100) < 1); assert.ok(Math.abs(mk.priceUsd - pxUsd) / pxUsd < 1e-9);
    // il trader ha pagato 1 SOL per 1 400 000 token (≈ il prezzo della curva + commissione)
    await e.copy._onLeaderBuy(f, { side: 'BUY', mint: M, qty: 1.4e6 * 0.85, solSpent: 1 * 0.85 * (pxUsd * 1.4e6 / 70), sig: 'sx', t: Date.now() }, Date.now());
    assert.strictEqual(e.book.positions.length, 1, JSON.stringify(e.st.copy.skips[0]));
    const a = e.st.copy.activity.find((x) => x.kind === 'copy'); assert.match(a.text, /di \$CTC \(5345…pump\) sulla curva Pump\.fun/);
    assert.ok(e.book.positions[0].feesBase > 0, 'commissioni registrate anche in SIM');
  } finally { jup.quote = real; }
});

test('soglie: curva quasi vuota copiata con i nuovi predefiniti (0 $) o saltata se alzi la soglia; pool sotto soglia; filtro età solo se acceso; curva non standard copiata in SIM con il prezzo Jupiter', async () => {
  const real = jup.quote;
  try {
    const stub = (px) => async (i, o, amt) => (i === USDC ? { outAmount: String(Math.floor((Number(amt) / 1e6 / px) * 0.98 * 1e6)), priceImpactPct: '0.006' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * px * 0.98 * 1e6)), priceImpactPct: '0.006' });
    const empty = { vTok: 1069e6, vSol: 30.1, realTok: 789e6, realSol: 0.1 };
    const pxE = (30.1 / 1069e6) * 70;
    const e = mkE({ account: acct(empty) }); jup.quote = stub(pxE); const f = e.copy.followed()[0];
    await e.copy._onLeaderBuy(f, { side: 'BUY', mint: M, qty: 1e6, solSpent: 1e6 * pxE / 70, sig: 's1', t: Date.now() }, Date.now());
    assert.strictEqual(e.book.positions.length, 1, `curva appena aperta copiata: ${JSON.stringify(e.st.copy.skips[0])}`);
    const e1 = mkE({ account: acct(empty) }); e1.cfg.minCurveLiqUsd = 1000;
    await e1.copy._onLeaderBuy(e1.copy.followed()[0], { side: 'BUY', mint: M, qty: 1e6, solSpent: 0.9, sig: 's1', t: Date.now() }, Date.now());
    assert.match(e1.st.copy.skips[0].reason, /^liquidità 7 \$ < 1000 \$ \(curva Pump\.fun\)/);
    assert.match(e1.st.copy.activity[0].text, /^Non ho copiato gar0u su \$CTC \(5345…pump\): troppa poca liquidità sulla curva Pump\.fun \(7 \$, minimo 1000 \$\)/);
    const e3 = mkE({ dex: async () => ({ liqUsd: 600, ageMin: 9000, symbol: 'CTC', priceUsd: 1e-5, dex: 'pumpswap' }) });
    await e3.copy._onLeaderBuy(e3.copy.followed()[0], { side: 'BUY', mint: M2, qty: 1e5, solSpent: 0.7, sig: 's3', t: Date.now() }, Date.now());
    assert.match(e3.st.copy.skips[0].reason, /^liquidità 600 \$ < 1000 \$$/); assert.match(e3.st.copy.activity[0].text, /\$CTC \(24Zw…pump\)/);
    // età del token: spenta per default (copiamo anche i token di 4 minuti), attiva solo se la imposti
    const young = { vTok: 587e6, vSol: 60, realTok: 307e6, realSol: 30 }; const pxY = (60 / 587e6) * 70;
    const e4 = mkE({ account: acct(young), dex: async () => ({ liqUsd: null, ageMin: 4, symbol: 'CTC', dex: 'pumpfun' }) }); jup.quote = stub(pxY);
    await e4.copy._onLeaderBuy(e4.copy.followed()[0], { side: 'BUY', mint: M, qty: 1e6, solSpent: 1e6 * pxY / 70, sig: 's4', t: Date.now() }, Date.now());
    assert.strictEqual(e4.book.positions.length, 1, 'token di 4 minuti copiato (filtro età spento)');
    const e4b = mkE({ account: acct(young), dex: async () => ({ liqUsd: null, ageMin: 4, symbol: 'CTC', dex: 'pumpfun' }) }); e4b.cfg.sniperMinAgeMin = 15;
    await e4b.copy._onLeaderBuy(e4b.copy.followed()[0], { side: 'BUY', mint: M, qty: 1e6, solSpent: 0.9, sig: 's4', t: Date.now() }, Date.now());
    assert.match(e4b.st.copy.skips[0].reason, /token nato da 4 min/);
    // curva non standard (quotata in un altro token): liquidità non leggibile → in SIM copiamo al prezzo della quote Jupiter
    const e5 = mkE({ account: acct({ vTok: 782.5e6, vSol: 1704.8, realTok: 502.6e6, realSol: 461.5 }) }); jup.quote = stub(5e-6);
    await e5.copy._onLeaderBuy(e5.copy.followed()[0], { side: 'BUY', mint: M, qty: 4.6e7, solSpent: 4, sig: 's5', t: Date.now() }, Date.now());
    assert.strictEqual(e5.book.positions.length, 1, JSON.stringify(e5.st.copy.skips[0])); assert.ok(Math.abs(e5.book.positions[0].entryPrice - 5e-6 / 0.98) / 5e-6 < 0.05);
    // nessuna quote Jupiter (non si può comprare né rivendere) → saltato
    const e6 = mkE({ account: acct({ vTok: 782.5e6, vSol: 1704.8, realTok: 502.6e6, realSol: 461.5 }) }); jup.quote = async () => { throw new Error('Nessuna rotta Jupiter'); };
    await e6.copy._onLeaderBuy(e6.copy.followed()[0], { side: 'BUY', mint: M, qty: 4.6e7, solSpent: 4, sig: 's6', t: Date.now() }, Date.now());
    assert.strictEqual(e6.book.positions.length, 0); assert.match(e6.st.copy.skips[0].reason, /nessuna quote Jupiter|esecuzione rifiutata/);
  } finally { jup.quote = real; }
});

test('parseSwap: il token comprato è quello che entra nel wallet del trader (non il primo saldo token della transazione)', () => {
  const tx = { slot: 1, blockTime: 1, meta: { err: null, preBalances: [5e9, 0], postBalances: [2e9, 0],
    preTokenBalances: [{ owner: 'Altro1111111111111111111111111111111111111', mint: M2, uiTokenAmount: { uiAmount: 100 } }],
    postTokenBalances: [{ owner: 'Altro1111111111111111111111111111111111111', mint: M2, uiTokenAmount: { uiAmount: 50 } }, { owner: W, mint: M, uiTokenAmount: { uiAmount: 1234 } }] },
    transaction: { signatures: ['z'], message: { accountKeys: [{ pubkey: W, signer: true }, { pubkey: 'x' }] } } };
  const sw = parseSwap(tx, W); assert.strictEqual(sw.mint, M); assert.strictEqual(sw.qty, 1234); assert.strictEqual(sw.solSpent, 3);
});

test('configurazione v19/v20: età del token spenta, liquidità minima bassa (pool 1 000 $, curva 0 $); valori scelti dall\'utente rispettati', () => {
  const a = C.migrateConfig({ cfgVersion: 18, minLiqUsd: 20000, sniperMinAgeMin: 15, excludeSnipers: true }).cfg;
  assert.deepStrictEqual([a.minLiqUsd, a.minCurveLiqUsd, a.sniperMinAgeMin, a.excludeSnipers], [1000, 0, 0, true], 'esclusione dei trader sniper invariata');
  const live = C.migrateConfig({ cfgVersion: 19, minLiqUsd: 10000, minCurveLiqUsd: 1000, sniperMinAgeMin: 15 }).cfg; assert.deepStrictEqual([live.minLiqUsd, live.minCurveLiqUsd, live.sniperMinAgeMin], [1000, 0, 0]);
  const b = C.migrateConfig({ cfgVersion: 19, minLiqUsd: 35000, sniperMinAgeMin: 30 }).cfg; assert.deepStrictEqual([b.minLiqUsd, b.sniperMinAgeMin], [35000, 30], 'scelte dell\'utente rispettate');
  assert.strictEqual(C.sanitize({ minCurveLiqUsd: -5 }, C.DEFAULTS).minCurveLiqUsd, 0);
});

test('controlli sulle copie: solo «non si può rivendere» (mint/freeze, Token-2022 rischioso, dati mint mancanti); RugCheck alto e holder concentrati non bloccano', () => {
  const S = require('../src/strategy');
  assert.deepStrictEqual(S.copyHoneypotRules({ rugScore: 99, danger: ['x'], holderRisk: true, mintAuthority: null, freezeAuthority: null, token2022Ext: false }), []);
  assert.deepStrictEqual(S.copyHoneypotRules({ freezeAuthority: 'F'.repeat(44) }).map((x) => x.key), ['AUTH']);
  assert.deepStrictEqual(S.copyHoneypotRules({ token2022Ext: true }).map((x) => x.key), ['T22']);
  assert.deepStrictEqual(S.copyHoneypotRules({ rpcError: 'timeout' }).map((x) => x.key), ['DATA']);
  assert.ok(S.safetyRules({ rugScore: 99, danger: [] }, { maxRugScore: 30 }, false).length > 0, 'fuori dal copytrading le regole complete restano');
});
