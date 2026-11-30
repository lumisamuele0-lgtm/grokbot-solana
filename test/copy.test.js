'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/config');
const { eligible, mergeBoards, parseSwap, rulesOf, RULES, isAddr, shortAddr, Copy } = require('../src/copy');

const W = '6DQAGJT7VZPVBsuG4kn3AvpyHCEi7B2RFFvMZdbqQqqP';
const W2 = 'HJvA1AuetuTPYdeEqntxroXWjw8iTBwx1Ly5w6UsJxXp';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MEME = 'Meme111111111111111111111111111111111111111';

test('regole predefinite: 14 giorni, 5% per copia, liquidità 20k, sniper esclusi, esci col trader', () => {
  assert.strictEqual(RULES.minDays, 14);
  assert.strictEqual(RULES.copyPct, 5);
  assert.strictEqual(RULES.minLiqUsd, 1000); assert.strictEqual(RULES.minCurveLiqUsd, 0); assert.strictEqual(RULES.sniperMinAgeMin, 0);
  assert.strictEqual(RULES.excludeSnipers, true);
  assert.strictEqual(RULES.exitWhenLeaderExits, true);
  assert.strictEqual(RULES.maxExposurePerTraderPct, 25);
  const r = rulesOf({ copyPct: 8, slippageBps: 200, maxOpen: 4, excludeSnipers: false, maxPriceImpactPct: 10 });
  assert.strictEqual(r.copyPct, 8);
  assert.strictEqual(r.maxSlippageBps, 150, 'slippage delle copie mai oltre 1,5%'); assert.strictEqual(r.maxPriceImpactPct, 3, 'impatto mai oltre 3%'); assert.strictEqual(rulesOf({ maxPriceImpactPct: 1 }).maxPriceImpactPct, 3, 'il valore generale degli spot (1%) non vale per le copie: la sola commissione Pump.fun è ~1,25%');
  assert.strictEqual(rulesOf({ slippageBps: 100 }).maxSlippageBps, 100);
  assert.strictEqual(r.maxOpen, 4);
  assert.strictEqual(r.excludeSnipers, false);
});

test('filtro: serve classifica settimanale e mensile, soglie PnL/posizioni, scarta i bot troppo frequenti', () => {
  const r = RULES;
  const ok = {
    wallet: W, monthly: { wallet: W }, weekly: { wallet: W },
    positions: 20, pnlSol: 12, pnlPct: 40, tradesPerDay: 2, winRate: null,
  };
  assert.deepStrictEqual(eligible(ok, r), { ok: true, why: null });
  assert.strictEqual(eligible({ ...ok, weekly: null }, r).ok, false);
  assert.ok(/poche posizioni/.test(eligible({ ...ok, positions: 2 }, r).why));
  assert.ok(/PnL/.test(eligible({ ...ok, pnlSol: 0.1 }, r).why));
  assert.ok(/rendimento/.test(eligible({ ...ok, pnlPct: 1 }, r).why));
  assert.ok(/bot/.test(eligible({ ...ok, tradesPerDay: 80 }, r).why));
  // win rate sconosciuto: non scartare e non inventare
  assert.strictEqual(eligible({ ...ok, winRate: null }, r).ok, true);
  assert.strictEqual(eligible({ ...ok, winRate: 20 }, r).ok, false);
});

test('unione classifica: solo chi è in settimana e mese; stats mai inventate', () => {
  const weekly = [{ wallet: W, username: 'cupsey', source: 'pumpfun', period: 'weekly', pnlSol: 10, positions: 8, rank: 2, winRate: null }];
  const monthly = [
    { wallet: W, username: 'cupsey', source: 'pumpfun', period: 'monthly', pnlSol: 80, pnlPct: 120, positions: 40, rank: 1, winRate: null },
    { wallet: W2, username: 'only-month', source: 'pumpfun', period: 'monthly', pnlSol: 200, pnlPct: 500, positions: 90, rank: 3, winRate: null },
  ];
  const board = mergeBoards(weekly, monthly, RULES);
  assert.strictEqual(board.length, 1);
  assert.strictEqual(board[0].wallet, W);
  assert.strictEqual(board[0].winRate, null);
  assert.strictEqual(board[0].trades, null);
  assert.strictEqual(board[0].eligible.ok, true);
});

test('parseSwap: compra e vende un token rispetto a SOL/USDC, ignora errori', () => {
  const mk = (owner, preSol, postSol, preTok, postTok, err = null) => ({
    meta: {
      err,
      preBalances: [preSol * 1e9], postBalances: [postSol * 1e9],
      preTokenBalances: preTok ? [{ owner, mint: MEME, uiTokenAmount: { uiAmount: preTok } }] : [],
      postTokenBalances: postTok ? [{ owner, mint: MEME, uiTokenAmount: { uiAmount: postTok } }] : [],
    },
    transaction: { message: { accountKeys: [owner] }, signatures: ['sig1'] },
    blockTime: 1_700_000_000,
  });
  const buy = parseSwap(mk(W, 2, 1.2, 0, 1000), W);
  assert.ok(buy); assert.strictEqual(buy.side, 'BUY'); assert.strictEqual(buy.mint, MEME); assert.strictEqual(buy.qty, 1000);
  const sell = parseSwap(mk(W, 1, 1.8, 1000, 0), W);
  assert.ok(sell); assert.strictEqual(sell.side, 'SELL');
  assert.strictEqual(parseSwap(mk(W, 2, 1.2, 0, 1000, { InstructionError: 1 }), W), null);
  assert.strictEqual(isAddr(W), true); assert.strictEqual(isAddr('nope'), false);
  assert.ok(shortAddr(W).includes('…'));
});

test('motore: whyIdle in pausa e senza trader seguiti; follow/unfollow; lo storico SIM non si cancella', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcopy-'));
  const oldTrade = { id: 'old1', symbol: 'SOL', pnl: 1.2, closedAt: Date.now() - 86400000 };
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({
    books: { SIM: { cash: 80, startEquity: 100, dayStartEquity: 100, dayKey: '2026-01-01', positions: [], trades: [oldTrade], wins: 1, losses: 0, feesBase: 0, equityHist: [], cooldown: {}, realizedPnl: 1.2, solReserve: 0.03, killed: false } },
    counters: { analyzed: 0, rejected: 0, approved: 0, agents: {}, rules: {} },
    agents: {}, log: [], userWallet: null, withdrawAddress: null, deposits: [], realTxs: [],
  }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  assert.ok(e.copy);
  assert.strictEqual(e.book.trades[0].id, 'old1', 'storico SIM conservato');
  assert.strictEqual(e.book.cash, 80);
  const paused = e.whyIdle();
  assert.strictEqual(paused.code, 'paused');
  e.cfg.trading = true;
  const nof = e.whyIdle();
  assert.strictEqual(nof.code, 'nofollow');
  const view = e.copy.follow(W);
  assert.ok(view.followed.some((f) => f.wallet === W));
  assert.strictEqual(e.copy.isFollowed(W), true);
  e.copy.unfollow(W, 'test');
  assert.strictEqual(e.copy.isFollowed(W), false);
  assert.ok(e.copy.view().sources.phantom);
  assert.strictEqual(e.copy.view().sources.phantom.ok, false);
  const snap = e.snapshot();
  assert.ok(snap.copy && Array.isArray(snap.copy.board));
  const rep = e.report();
  assert.ok(rep.copy && rep.why && 'equity' in rep);
  e.stop && e.stop();
});

// ---- regole applicate alle copie (motore in SIM, prezzi e quote finti, nessuna rete)
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Engine, newBook } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const jup = require('../src/jupiter');
const M = 'CopyMint11111111111111111111111111111111111';
function mkCopyEngine(cfg = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbcopy2-'));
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
const quoteStub = (e) => async (i, o, amt) => (i === USDC ? { outAmount: String(Math.floor((Number(amt) / 1e6 / e.market.prices[M].usd) * 1e6)), priceImpactPct: '0.001' } : { outAmount: String(Math.floor((Number(amt) / 1e6) * e.market.prices[M].usd * 1e6)), priceImpactPct: '0' });
const buy = { side: 'BUY', mint: M, qty: 1000, sig: 'sigBuy', t: Date.now() };

test('copia: compra il 5% del capitale in SIM, marcata col trader, stop 20% / target finale 150%; il leader vende → usciamo; statistiche e cooldown', async () => {
  const e = mkCopyEngine(); const real = jup.quote; jup.quote = quoteStub(e);
  try {
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now());
    assert.strictEqual(e.book.positions.length, 1); const p = e.book.positions[0];
    assert.strictEqual(p.copy.wallet, W); assert.strictEqual(p.bot, 'copy'); assert.strictEqual(p.lev, 1); assert.ok(!p.perp);
    assert.ok(Math.abs(p.costBase - 50) < 0.01, `5% di 1000 (${p.costBase})`); assert.strictEqual(p.slPct, 20); assert.strictEqual(p.tpPct, 150); assert.strictEqual(p.trailPct, 15);
    assert.strictEqual(e.copy.statsOf(W).copied, 1);
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now()); assert.strictEqual(e.book.positions.length, 1, 'mai due copie dello stesso token');
    e.market.prices[M] = { usd: 0.012, ts: Date.now() };
    await e.copy._onLeaderSell(e.copy.followed()[0], { side: 'SELL', mint: M }, Date.now());
    assert.strictEqual(e.book.positions.length, 0, 'uscita quando il trader vende');
    const tr = e.book.trades[0]; assert.strictEqual(tr.copy.wallet, W); assert.match(tr.reason, /ha venduto/);
    const st = e.copy.statsOf(W); assert.strictEqual(st.wins + st.losses, 1); assert.ok(e.book.cooldown[`${W}:${M}`] > Date.now(), 'cooldown dopo la chiusura');
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now()); assert.strictEqual(e.book.positions.length, 0, 'in cooldown non ricompra');
    const v = e.report().copy; assert.ok(v.dash && v.rules && v.sources && Array.isArray(v.followed));
  } finally { jup.quote = real; }
});

test('copia: filtri liquidità, sniper e sicurezza; tetto per trader e margine massimo 20%', async () => {
  const real = jup.quote;
  try {
    let e = mkCopyEngine(); jup.quote = quoteStub(e);
    e.copy.tokenMarket = async () => ({ liqUsd: 500, ageMin: 600, symbol: 'COPY' }); await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now());
    assert.strictEqual(e.book.positions.length, 0, 'pool sotto 1 000 $ scartato');
    e.cfg.sniperMinAgeMin = 15; e.copy.tokenMarket = async () => ({ liqUsd: 250000, ageMin: 3, symbol: 'COPY' }); await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now());
    assert.strictEqual(e.book.positions.length, 0, 'con il filtro età acceso (15 min) un token di 3 minuti è scartato'); e.cfg.sniperMinAgeMin = 0;
    e.copy.tokenMarket = async () => ({ liqUsd: 250000, ageMin: 600, symbol: 'COPY' });
    e.market.safety[M] = { ...e.market.safety[M], mintAuthority: 'x'.repeat(44), danger: ['mint'], rugScore: 99 };
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now()); assert.strictEqual(e.book.positions.length, 0, 'token pericoloso scartato');
    e = mkCopyEngine({ copyPct: 20, maxExposurePerTraderPct: 10 }); jup.quote = quoteStub(e);
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now());
    assert.strictEqual(e.book.positions.length, 1); assert.ok(e.book.positions[0].costBase <= 100 + 0.01, `tetto per trader 10% (${e.book.positions[0].costBase})`);
    e = mkCopyEngine({ copyPct: 20 }); jup.quote = quoteStub(e); e.cfg.copyPct = 20; e.cfg.maxTradePct = 20;
    await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now()); assert.ok(e.book.positions[0].costBase <= 200 + 0.01, 'mai oltre il 20% del capitale');
  } finally { jup.quote = real; }
});

test('copia bloccata da pausa, kill switch, limite giornaliero e REALE con spot spento; trader tolto se le copie perdono troppo', async () => {
  const real = jup.quote;
  try {
    const run = async (prep) => { const e = mkCopyEngine(); jup.quote = quoteStub(e); prep(e); await e.copy._onLeaderBuy(e.copy.followed()[0], buy, Date.now()); return e.book.positions.length; };
    assert.strictEqual(await run((e) => { e.cfg.trading = false; }), 0, 'in pausa');
    assert.strictEqual(await run((e) => { e.book.killed = true; }), 0, 'kill switch');
    assert.strictEqual(await run((e) => { e.book.dayStartEquity = 1400; }), 0, 'limite di perdita giornaliera');
    assert.strictEqual(await run((e) => { e.cfg.mode = 'REAL'; e.st.books.REAL = newBook(1000, e.cfg); e.ks.kp = {}; }), 0, 'REALE: spot reale spento di default');
    assert.strictEqual(C.DEFAULTS.realSpot, false); assert.strictEqual(C.DEFAULTS.mode, 'SIM');
    const e = mkCopyEngine(); e.st.copy.stats[W] = { copied: 4, wins: 0, losses: 4, pnl: -350, open: 0 };
    e.copy._autoDrop(Date.now()); assert.strictEqual(e.copy.isFollowed(W), false, 'drawdown ≥ 30% → non lo seguiamo più');
    assert.match(e.st.copy.dropped[0].reason, /drawdown/);
    const e2 = mkCopyEngine({ maxFollowed: 1 }); assert.throws(() => e2.copy.follow(W2), /al massimo 1/);
    assert.throws(() => e2.copy.follow('nope'), /non valido/);
  } finally { jup.quote = real; }
});

test('impostazioni copytrading: limiti applicati (copia ≤ 20%, stop 5–60%) e il ritmo di controllo dei wallet rispetta pollSec', async () => {
  assert.deepStrictEqual(C.LIMITS.copyPct, [0.5, 20]); assert.deepStrictEqual(C.LIMITS.slPct, [5, 60]);
  assert.strictEqual(C.sanitize({ copyPct: 90 }, C.DEFAULTS).copyPct, 20); assert.strictEqual(C.sanitize({ minLiqUsd: -5 }, C.DEFAULTS).minLiqUsd, 0);
  const e = mkCopyEngine(); let polls = 0; e.copy._pollWallet = async () => { polls++; }; e.copy.refreshBoard = async () => []; e.copy.boardAt = Date.now();
  const t0 = Date.now(); await e.copy.tick(t0); await e.copy.tick(t0 + 5000); assert.strictEqual(polls, 1, 'non più spesso di pollSec');
  await e.copy.tick(t0 + 21000); assert.strictEqual(polls, 2);
});
