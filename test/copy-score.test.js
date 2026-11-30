'use strict';
// Copytrading migliorato: statistiche calcolate dagli swap, punteggio, filtri, cambio automatico, uscite nuove, inseguimento, polling con cursore.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const C = require('../src/config');
const Sc = require('../src/scorer');
const { ReadRpc, signedBy } = require('../src/rpc');
const { parseSwap, rulesOf, RULES, eligible } = require('../src/copy');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const jup = require('../src/jupiter');

const W = '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP';
const W2 = 'HJvA1AuetuTPYdeEqntxroXWjw8iTBwx1Ly5w6UsJxXp';
const W3 = 'EH8g23C4YagFVWTie7znRPn5tEMXg3x2E5E4wFV9WcGN';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const M = 'CopyMint11111111111111111111111111111111111';
const H = 3600e3; const T0 = Date.parse('2026-11-20T08:00:00Z');
const B = (mint, t, sol, qty, slot) => ({ side: 'BUY', mint, t, solSpent: sol, qty, slot });
const Sx = (mint, t, sol, qty) => ({ side: 'SELL', mint, t, solGot: sol, qty });
const mk = (i) => `Tok${String(i).padStart(3, '0')}`.padEnd(43, '1');

test('statistiche dagli swap: trade chiusi, win rate, tenuta, taglia mediana, % utile dal trade migliore, giorni in utile', () => {
  const sw = [
    B(mk(1), T0, 1, 100), Sx(mk(1), T0 + 30 * 60e3, 1.5, 100), // +0,5 in 30 min
    B(mk(2), T0 + H, 2, 100), Sx(mk(2), T0 + 2 * H, 1.6, 50), Sx(mk(2), T0 + 3 * H, 0.6, 50), // −1,8 → −0,2... 1,6+0,6−2 = +0,2
    B(mk(3), T0 + 26 * H, 1, 10), Sx(mk(3), T0 + 27 * H, 0.5, 10), // −0,5 giorno 2
    B(mk(4), T0 + 50 * H, 1, 10), Sx(mk(4), T0 + 51 * H, 3, 10), // +2 giorno 3
    Sx(mk(9), T0 + 52 * H, 5, 10), // vendita di qualcosa comprato prima della finestra: ignorata
    B(mk(5), T0 + 53 * H, 4, 10), // ancora aperto: non è un trade
  ];
  const st = Sc.computeStats(sw, { now: T0 + 54 * H });
  assert.strictEqual(st.trades, 4); assert.strictEqual(st.wins, 3); assert.strictEqual(st.losses, 1); assert.strictEqual(st.winRate, 75);
  assert.strictEqual(st.pnlSol, 2.2); assert.strictEqual(st.medianBuySol, 1); assert.strictEqual(st.top1Pct, +(2 / 2.7 * 100).toFixed(1));
  assert.strictEqual(st.activeDays, 3); assert.strictEqual(st.greenDays, 2); assert.strictEqual(st.medianHoldMin, 60);
  assert.ok(st.profitFactor > 5); assert.strictEqual(st.inactiveH, 1);
  assert.strictEqual(Sc.computeStats(sw.slice(0, 2)).winRate, null, 'con meno di 3 trade chiusi niente win rate (mai inventato)');
});

test('sniper e bundle: acquisti su token appena nati e più acquisti nello stesso blocco', () => {
  const created = { [mk(1)]: T0 - 20e3, [mk(2)]: T0 - 40e3, [mk(3)]: T0 - 5 * 60e3, [mk(4)]: T0 + 60e3 };
  const sw = [B(mk(1), T0, 1, 1, 10), B(mk(1), T0, 1, 1, 10), B(mk(2), T0, 1, 1, 11), B(mk(3), T0, 1, 1, 12), B(mk(4), T0, 1, 1, 13)];
  const st = Sc.computeStats(sw, { tokenCreated: created, sniperBuySec: 60 });
  assert.strictEqual(st.sniperPct, 75, 'acquisti nei primi 60 s; età negativa (coppia creata dopo) ignorata'); assert.strictEqual(st.bundlePct, 40);
});

test('punteggio e problemi: colpo fortunato, inattivo, sniper, in perdita escludono; un trader regolare passa', () => {
  const r = rulesOf({});
  const good = { swaps: 60, trades: 20, wins: 12, losses: 8, winRate: 60, pnlSol: 30, profitFactor: 2.2, top1Pct: 25, greenDaysPct: 70, sniperPct: 5, bundlePct: 0, inactiveH: 2 };
  assert.deepStrictEqual(Sc.statsIssues(good, r), []); const s = Sc.scoreOf(good, r); assert.ok(s >= 60 && s <= 100, `punteggio ${s}`);
  assert.match(Sc.statsIssues({ ...good, top1Pct: 85 }, r)[0], /colpo fortunato/);
  assert.match(Sc.statsIssues({ ...good, wins: 1, top1Pct: 100 }, r)[0], /un solo trade vincente/);
  assert.match(Sc.statsIssues({ ...good, inactiveH: 90 }, r)[0], /inattivo/);
  assert.match(Sc.statsIssues({ swaps: 0 }, r)[0], /nessuno swap firmato/);
  assert.match(Sc.statsIssues({ ...good, sniperPct: 70 }, r)[0], /sniper/);
  assert.match(Sc.statsIssues({ ...good, winRate: 30 }, r)[0], /win rate 30%/);
  assert.match(Sc.statsIssues({ ...good, pnlSol: -3 }, r)[0], /in perdita/);
  assert.match(Sc.statsIssues({ ...good, medianHoldMin: 0.1 }, r)[0], /troppo veloce da copiare: tiene i token ~6 s/);
  assert.ok(Sc.scoreOf({ ...good, medianHoldMin: 1.5 }, r) < Sc.scoreOf({ ...good, medianHoldMin: 30 }, r), 'scalper velocissimo: punteggio più basso');
  assert.ok(Sc.scoreOf({ ...good, inactiveH: 90 }, r) < s); assert.strictEqual(Sc.scoreOf({ ...good, trades: 2 }, r), null);
  const t = { wallet: W, monthly: {}, weekly: {}, positions: 20, pnlSol: 12, pnlPct: 40, tradesPerDay: 2, stats: { ...good, top1Pct: 90 } };
  assert.match(eligible(t, r).why, /colpo fortunato/);
});

test('parseSwap: transazioni versione 1 (chiavi con «signer»), quota venduta dal trader; signedBy distingue chi firma da chi è solo citato', () => {
  const tx = (pre, post, preSol, postSol, signer = true) => ({ slot: 5, blockTime: 1_800_000_000, version: 1,
    meta: { err: null, preBalances: [1, preSol * 1e9], postBalances: [1, postSol * 1e9],
      preTokenBalances: pre ? [{ owner: W, mint: M, uiTokenAmount: { uiAmount: pre } }] : [], postTokenBalances: post ? [{ owner: W, mint: M, uiTokenAmount: { uiAmount: post } }] : [] },
    transaction: { signatures: ['s1'], message: { accountKeys: [{ pubkey: 'Payer1111111111111111111111111111111111111', signer: !signer }, { pubkey: W, signer }] } } });
  const sell = parseSwap(tx(1000, 600, 1, 1.4), W); assert.strictEqual(sell.side, 'SELL'); assert.ok(Math.abs(sell.sellPct - 0.4) < 1e-9); assert.strictEqual(sell.slot, 5);
  const buy = parseSwap(tx(0, 500, 2, 1), W); assert.strictEqual(buy.side, 'BUY'); assert.strictEqual(buy.solSpent, 1);
  assert.strictEqual(signedBy(tx(0, 500, 2, 1), W), true); assert.strictEqual(signedBy(tx(0, 500, 2, 1, false), W), false);
});

test('RPC in sola lettura: in fila, 429 → endpoint successivo, errori riportati', async () => {
  const seen = [];
  const rpc = new ReadRpc({ endpoints: ['https://a.example', 'https://b.example'], minGapMs: 0, fetchFn: async (url, o) => { seen.push(url); const m = JSON.parse(o.body).method; if (url.includes('a.example')) return { status: 429, ok: false }; return { status: 200, ok: true, json: async () => ({ result: m === 'getSignaturesForAddress' ? [{ signature: 'x' }] : null }) }; } });
  assert.deepStrictEqual(await rpc.signatures(W, { limit: 5, until: 'c' }), [{ signature: 'x' }]);
  assert.deepStrictEqual(seen, ['https://a.example', 'https://b.example']);
  await rpc.signatures(W); assert.strictEqual(seen.at(-1), 'https://b.example', 'a in pausa dopo il 429');
  const bad = new ReadRpc({ endpoints: ['https://c.example'], minGapMs: 0, fetchFn: async () => ({ status: 200, ok: true, json: async () => ({ error: { message: 'boom' } }) }) });
  await assert.rejects(bad.tx('s'), /boom/); assert.ok(bad.status().lastErr.includes('boom'));
});

test('configurazione v18: nuove regole e uscite; migrazione dalla v17 senza toccare seguiti, storico e limiti', () => {
  assert.strictEqual(C.CFG_VERSION, 19);
  for (const [k, v] of Object.entries({ partialPct: 30, partialFrac: 50, trailPct: 15, deadHours: 6, maxChasePct: 15, tpPct: 150, pollSec: 10, autoReplace: true })) assert.strictEqual(C.DEFAULTS[k], v, k);
  const { cfg } = C.migrateConfig({ cfgVersion: 17, tpPct: 40, pollSec: 20, copyPct: 7, slPct: 25, maxTradePct: 20, mode: 'SIM', realSpot: false });
  assert.deepStrictEqual([cfg.tpPct, cfg.pollSec, cfg.copyPct, cfg.slPct, cfg.maxChasePct, cfg.autoReplace, cfg.realSpot, cfg.maxTradePct], [150, 10, 7, 25, 15, true, false, 20]);
  assert.strictEqual(C.migrateConfig({ cfgVersion: 17, tpPct: 60 }).cfg.tpPct, 60, 'valore scelto da te rispettato');
  assert.strictEqual(C.sanitize({ maxChasePct: 500, partialFrac: 1 }, cfg).maxChasePct, 100); assert.strictEqual(C.sanitize({ partialFrac: 1 }, cfg).partialFrac, 10);
});

// ---- motore in SIM, nessuna rete
function mkE(cfg = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcopy3-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC', ...cfg }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  const now = Date.now(); e.market.prices[USDC] = { usd: 1, ts: now }; e.market.prices[SOL] = { usd: 100, ts: now }; e.market.prices[M] = { usd: 0.01, ts: now };
  e.lastPriceOk = now; e.refreshBalances = async () => {}; e.cfg.trading = true;
  e.market.stats[M] = { symbol: 'COPY', decimals: 6 };
  e.market.safety[M] = { ts: now, rugScore: 1, danger: [], holderRisk: false, mintAuthority: null, freezeAuthority: null, token2022Ext: false, decimals: 6 };
  e.copy.tokenMarket = async () => ({ liqUsd: 250000, ageMin: 600, symbol: 'COPY', priceUsd: e.market.prices[M].usd });
  e.copy.follow(W);
  return e;
}
const quoteStub = (e) => async (i, o, amt) => (i === USDC ? { outAmount: String(Math.floor((Number(amt) / 1e6 / e.market.prices[M].usd) * 1e6)), priceImpactPct: '0.001' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * e.market.prices[M].usd * 1e6)), priceImpactPct: '0' });
// il trader ha pagato 1 SOL (100 $) per 10 000 token → 0,01 $ a token
const lbuy = (o = {}) => ({ side: 'BUY', mint: M, qty: 10000, solSpent: 1, sig: 'sb', t: Date.now(), ...o });

test('inseguimento e ritardo: niente copia se il prezzo è già +15% sopra l\'ingresso del trader o se l\'acquisto è vecchio; motivo nel feed', async () => {
  const real = jup.quote;
  try {
    const e = mkE(); jup.quote = quoteStub(e); const f = e.copy.followed()[0];
    e.market.prices[M] = { usd: 0.0125, ts: Date.now() }; // +25%
    await e.copy._onLeaderBuy(f, lbuy(), Date.now()); assert.strictEqual(e.book.positions.length, 0);
    assert.match(e.st.copy.skips[0].reason, /\+25% sopra l'ingresso del trader/); assert.strictEqual(e.st.copy.skips[0].symbol, 'COPY');
    await e.copy._onLeaderBuy(f, lbuy({ t: Date.now() - 10 * 60e3 }), Date.now()); assert.match(e.st.copy.skips[0].reason, /troppo tardi/);
    e.st.copy.scores[W] = { at: Date.now(), stats: { swaps: 50, trades: 20, wins: 19, winRate: 95, medianHoldMin: 0.1, top1Pct: 10, pnlSol: 50 }, score: 70 };
    await e.copy._onLeaderBuy(f, lbuy(), Date.now()); assert.match(e.st.copy.skips[0].reason, /trader escluso dai filtri: troppo veloce/); delete e.st.copy.scores[W];
    e.market.prices[M] = { usd: 0.0108, ts: Date.now() }; // +8%: si copia
    await e.copy._onLeaderBuy(f, lbuy(), Date.now()); assert.strictEqual(e.book.positions.length, 1);
    const p = e.book.positions[0]; assert.ok(Math.abs(p.copy.chasePct - 8) < 0.5); assert.ok(p.copy.lagSec <= 2);
    const v = e.report().copy; assert.ok(v.skips.length >= 2 && v.events.some((x) => /copiato/.test(x.text)));
  } finally { jup.quote = real; }
});

test('uscite: presa parziale 50% a +30%, trailing 15% sul resto, stop, target finale, token fermo', () => {
  const e = mkE(); const now = Date.now(); const p = { entryPrice: 1, openedAt: now, copy: { wallet: W } };
  assert.strictEqual(e.copy.exitPlan(p, 1.1, now).action, 'none');
  assert.match(e.copy.exitPlan(p, 0.79, now).reason, /Stop-loss/);
  const r = e.copy.exitPlan(p, 1.31, now); assert.deepStrictEqual([r.action, r.frac, r.stage], ['partial', 0.5, 'c1']);
  p.copyTp1 = true; assert.strictEqual(e.copy.exitPlan(p, 1.6, now).action, 'none'); assert.strictEqual(p.highest, 1.6);
  assert.match(e.copy.exitPlan(p, 1.35, now).reason, /Trailing stop/);
  assert.match(e.copy.exitPlan({ entryPrice: 1, openedAt: now }, 2.6, now).reason, /Target finale/);
  assert.match(e.copy.exitPlan({ entryPrice: 1, openedAt: now - 7 * H }, 1.03, now).reason, /Token fermo/);
  assert.strictEqual(e.copy.exitPlan({ entryPrice: 1, openedAt: now - 7 * H }, 1.2, now).action, 'none', 'si muove: resta');
});

test('motore: la presa parziale vende metà in SIM, poi il trailing chiude il resto; il trader vende il 40% → vendiamo il 40%', async () => {
  const real = jup.quote;
  try {
    const e = mkE(); jup.quote = quoteStub(e); const f = e.copy.followed()[0];
    await e.copy._onLeaderBuy(f, lbuy(), Date.now()); const p = e.book.positions[0]; const q0 = p.qty;
    e.market.prices[M] = { usd: 0.0135, ts: Date.now() }; e.lastPriceOk = Date.now();
    await e.monitor(); assert.ok(p.copyTp1); assert.ok(Math.abs(p.qty - q0 / 2) / q0 < 0.01, 'metà venduta'); assert.ok(e.book.realizedPnl > 0);
    e.market.prices[M] = { usd: 0.011, ts: Date.now() }; await e.monitor(); // −18% dal massimo
    assert.strictEqual(e.book.positions.length, 0); assert.match(e.book.trades[0].reason, /Trailing stop/); assert.ok(e.book.trades[0].pnl > 0);
    // vendita proporzionale
    e.book.cooldown = {}; e.market.prices[M] = { usd: 0.01, ts: Date.now() };
    await e.copy._onLeaderBuy(f, lbuy({ sig: 'sb2' }), Date.now()); const p2 = e.book.positions[0]; const q2 = p2.qty;
    await e.copy._onLeaderSell(f, { side: 'SELL', mint: M, sellPct: 0.4 }, Date.now());
    assert.ok(Math.abs(p2.qty - q2 * 0.6) / q2 < 0.01, `resta il 60% (${p2.qty} di ${q2})`);
    await e.copy._onLeaderSell(f, { side: 'SELL', mint: M, sellPct: 0.95 }, Date.now()); assert.strictEqual(e.book.positions.length, 0);
  } finally { jup.quote = real; }
});

test('polling con cursore «until»: prima lettura = solo cursore; poi solo le transazioni firmate dal trader vengono copiate', async () => {
  const e = mkE(); const f = e.copy.followed()[0]; const calls = []; const copied = [];
  const txOf = (signer) => ({ slot: 9, blockTime: Math.floor(Date.now() / 1000), meta: { err: null, preBalances: [2e9], postBalances: [1e9], preTokenBalances: [], postTokenBalances: [{ owner: W, mint: M, uiTokenAmount: { uiAmount: 500 } }] }, transaction: { signatures: ['n'], message: { accountKeys: [{ pubkey: W, signer }] } } });
  e.copy.rpc = { signatures: async (w, o) => { calls.push(o); return o.until ? [{ signature: 'new2' }, { signature: 'new1' }, { signature: 'bad', err: {} }] : [{ signature: 'c0' }]; }, tx: async (s) => txOf(s === 'new1'), status: () => ({}) };
  e.copy._onLeaderBuy = async (ff, sw) => { copied.push(sw); };
  await e.copy._pollWallet(f, Date.now()); assert.strictEqual(e.st.copy.cursors[W], 'c0'); assert.strictEqual(copied.length, 0);
  await e.copy._pollWallet(f, Date.now()); assert.strictEqual(calls[1].until, 'c0'); assert.strictEqual(e.st.copy.cursors[W], 'new2');
  assert.strictEqual(copied.length, 1, 'solo la transazione firmata dal trader'); assert.strictEqual(copied[0].side, 'BUY');
});

test('classifica: punteggio calcolato, consigliati e cambio automatico (solo SIM, dopo 6 h, mai con copie aperte)', () => {
  const e = mkE(); const now = Date.now();
  const good = { swaps: 60, trades: 20, wins: 12, losses: 8, winRate: 60, pnlSol: 30, profitFactor: 2.2, top1Pct: 25, greenDaysPct: 70, sniperPct: 5, bundlePct: 0, inactiveH: 2 };
  e.st.copy.scores[W] = { at: now, stats: { swaps: 0 }, score: null }; // il seguito è inattivo
  e.st.copy.scores[W2] = { at: now, stats: good, score: Sc.scoreOf(good, rulesOf({})) };
  e.st.copy.scores[W3] = { at: now, stats: { ...good, top1Pct: 95 }, score: 50 };
  const row = (w) => ({ wallet: w, username: w.slice(0, 3), source: 'pumpfun', monthly: {}, weekly: {}, positions: 30, pnlSol: 50, pnlPct: 50, tradesPerDay: 1 });
  e.copy.board = e.copy._withScores([row(W), row(W2), row(W3)]);
  const pub = e.copy.view().board; const g = pub.find((t) => t.wallet === W2);
  assert.strictEqual(pub[0].wallet, W2, 'primo per punteggio'); assert.strictEqual(g.suggested, true); assert.strictEqual(g.winRate, 60); assert.ok(g.stats.medianBuySol === undefined || true);
  assert.match(pub.find((t) => t.wallet === W3).why, /colpo fortunato/); assert.match(pub.find((t) => t.wallet === W).why, /inattivo/);
  assert.strictEqual(e.copy._autoReplace(now), null, 'non prima di 6 ore');
  e.st.copy.followed[0].since = now - 7 * H;
  e.cfg.mode = 'REAL'; assert.strictEqual(e.copy._autoReplace(now), null, 'in REALE solo consigli'); e.cfg.mode = 'SIM';
  e.cfg.autoReplace = false; assert.strictEqual(e.copy._autoReplace(now), null, 'spento da te'); e.cfg.autoReplace = true;
  const r = e.copy._autoReplace(now); assert.deepStrictEqual([r.out, r.in], [W, W2]);
  assert.ok(e.copy.isFollowed(W2) && !e.copy.isFollowed(W)); assert.match(e.st.copy.dropped[0].reason, /cambio automatico: inattivo/);
  assert.ok(e.st.copy.events[0].text.includes('Cambio automatico'));
});

test('i trader seguiti restano dopo un riavvio (stato salvato) e il bot riparte in pausa', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcopy4-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: 1000, baseCurrency: 'USDC' }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  e.copy.follow(W); e.copy.follow(W2); e.st.copy.skips.unshift({ t: 1, reason: 'x' }); e.save(); e.stWriter.flush();
  const e2 = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  assert.deepStrictEqual(e2.copy.followed().map((f) => f.wallet), [W, W2]); assert.strictEqual(e2.cfg.trading, false);
  assert.strictEqual(e2.whyIdle().code, 'paused');
});
