'use strict';
// COPYTRADING: segue i portafogli della classifica pubblica Pump.fun e copia i loro swap spot (Jupiter),
// con filtri anti-sniper/anti-bot, controlli anti-truffa e limiti di rischio.
// Fonti (solo API gratuite, nessuna chiave):
//   - Pump.fun frontend-api-v3: classifica PnL giornaliera/settimanale/mensile (funziona, senza chiave).
//   - DexScreener: liquidità e età del token (funziona, senza chiave).
//   - RPC Solana (quello già usato dal bot): firme e transazioni analizzate dei trader seguiti, per copiare gli swap.
// Phantom non pubblica una classifica di trader: non inventiamo numeri «Phantom». In interfaccia la fonte è «Pump.fun»
// oppure «on-chain» (solo ciò che abbiamo letto dal RPC).
const { fetchJson, clamp, uid, sleep } = require('./util');
const S = require('./strategy');
const { SOL, USDC } = require('./tokens');
const jup = require('./jupiter');
const Sc = require('./scorer');
const { ReadRpc, signedBy } = require('./rpc');

const PUMP = 'https://frontend-api-v3.pump.fun';
const DEX = 'https://api.dexscreener.com';
const STABLES = new Set([SOL, USDC, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB']); // SOL, USDC, USDT, USD1
const isAddr = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
const shortAddr = (w) => (w && w.length > 8 ? `${w.slice(0, 4)}…${w.slice(-4)}` : w || '');
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };

// Regole predefinite (scelte sensate, tutte regolabili in Impostazioni)
const RULES = {
  minDays: 14,            // coerenza: deve comparire sia nella classifica mensile sia in quella settimanale
  minTrades: 12,          // posizioni nella classifica mensile (è il dato che Pump.fun pubblica; non è un conteggio di fill)
  minWinRate: 45,         // applicato SOLO se abbiamo un win rate calcolato (altrimenti il campo resta «n/d»)
  minPnlSol: 1,           // PnL realizzato mensile minimo (SOL)
  minPnlPct: 10,          // rendimento % mensile minimo
  maxTradesPerDay: 40,    // oltre = troppo frequente, probabilmente un bot
  excludeSnipers: true,   // niente token nati da meno di sniperMinAgeMin minuti
  sniperMinAgeMin: 15,
  minLiqUsd: 20000,
  copyPct: 5,             // % del contante per ogni copia
  maxOpen: 6,
  maxSlippageBps: 150,
  maxPriceImpactPct: 3,
  tpPct: 150,             // target finale: chiude anche il resto
  slPct: 20,
  partialPct: 30,         // presa parziale: vende partialFrac% a +partialPct%
  partialFrac: 50,
  trailPct: 15,           // dopo la presa parziale: trailing stop sul resto (dal massimo)
  deadHours: 6,           // token fermo: dopo deadHours ore con movimento entro ±deadMovePct% si chiude
  deadMovePct: 10,
  maxChasePct: 15,        // non copiamo se il prezzo è già salito più del X% sopra l'ingresso del trader
  maxLagSec: 120,         // non copiamo acquisti più vecchi di così (copia stantia)
  maxTop1Pct: 60,         // escludi chi fa più del X% dell'utile con un solo trade
  maxSniperPct: 40,       // escludi chi compra spesso nei primi sniperBuySec secondi di vita del token (primi blocchi)
  sniperBuySec: 60,
  maxInactiveH: 48,       // escludi chi non fa swap da più di X ore
  minHoldMin: 1,          // escludi chi tiene i token meno di X minuti (mediana): non si copia con qualche secondo di ritardo
  minScore: 40,           // punteggio minimo per il cambio automatico e i consigli
  autoReplace: true,      // SIM: sostituisce da solo i trader seguiti che peggiorano
  exitWhenLeaderExits: true,
  maxExposurePerTraderPct: 25,
  maxFollowed: 8,
  dropDrawdownPct: 30,    // se il PnL delle nostre copie di quel trader scende sotto −X% del capitale, lo togliamo
  cooldownMin: 15,
  pollSec: 10,
};

function rulesOf(cfg) {
  const o = { ...RULES };
  for (const k of Object.keys(RULES)) if (cfg && cfg[k] != null && Number.isFinite(Number(cfg[k]))) o[k] = Number(cfg[k]);
  if (cfg && typeof cfg.excludeSnipers === 'boolean') o.excludeSnipers = cfg.excludeSnipers;
  if (cfg && typeof cfg.exitWhenLeaderExits === 'boolean') o.exitWhenLeaderExits = cfg.exitWhenLeaderExits;
  if (cfg && typeof cfg.autoReplace === 'boolean') o.autoReplace = cfg.autoReplace;
  // slippage e impatto delle copie: mai più larghi delle regole del copytrading (1,5% / 3%), anche se i valori generali sono più alti
  if (cfg && cfg.slippageBps != null && Number.isFinite(Number(cfg.slippageBps))) o.maxSlippageBps = Math.min(RULES.maxSlippageBps, Number(cfg.slippageBps));
  o.maxPriceImpactPct = Math.min(RULES.maxPriceImpactPct, o.maxPriceImpactPct);
  o.maxSlippageBps = Math.min(RULES.maxSlippageBps, o.maxSlippageBps);
  if (cfg && cfg.maxOpen != null) o.maxOpen = Number(cfg.maxOpen);
  return o;
}

function normEntry(e, period, source) {
  if (!e || !isAddr(e.walletAddress)) return null;
  return {
    wallet: e.walletAddress,
    username: e.username || e.xUsername || null,
    image: e.profileImage || null,
    verified: !!e.isVerified,
    source, period,
    pnlSol: num(e.realizedPnlSol) != null ? num(e.realizedPnlSol) : num(e.pnlSol),
    pnlUsd: num(e.realizedPnlUsd) != null ? num(e.realizedPnlUsd) : num(e.pnlUsd),
    pnlPct: num(e.pnlPercent),
    buySpendSol: num(e.buySpendSol),
    positions: num(e.positionsCount),
    rank: num(e.rank),
    refreshed: num(e.lastRefreshedAtMs),
    // win rate: Pump.fun non lo pubblica → null, mai inventato
    winRate: null, trades: null,
  };
}

async function fetchPumpBoard(period, limit = 50) {
  const d = await fetchJson(`${PUMP}/pnl-leaderboard?limit=${limit}&period=${period}`, { timeout: 12000, retries: 2, headers: { 'user-agent': 'GrokBot-copy/1.0' } });
  const rows = Array.isArray(d && d.entries) ? d.entries : [];
  return rows.map((e) => normEntry(e, period, 'pumpfun')).filter(Boolean);
}

// Unisce settimanale + mensile. Un trader «coerente su ≥14 giorni» deve comparire in ENTRAMBE
// (attivo e in utile nel mese, e ancora presente nella settimana): è il proxy onesto, perché
// Pump.fun non pubblica la serie giornaliera di ogni portafoglio.
function mergeBoards(weekly, monthly, rules) {
  const mon = new Map(monthly.map((t) => [t.wallet, t]));
  const out = [];
  for (const w of weekly) {
    const m = mon.get(w.wallet); if (!m) continue;
    const tradesPerDay = m.positions != null ? m.positions / 30 : null;
    const t = {
      wallet: w.wallet, username: m.username || w.username, image: m.image || w.image, verified: m.verified || w.verified,
      source: 'pumpfun',
      weekly: w, monthly: m,
      pnlSol: m.pnlSol, pnlUsd: m.pnlUsd, pnlPct: m.pnlPct,
      positions: m.positions, weeklyPositions: w.positions,
      tradesPerDay, winRate: null, trades: null,
      rankMonth: m.rank, rankWeek: w.rank,
    };
    t.eligible = eligible(t, rules); t.why = t.eligible.ok ? null : t.eligible.why;
    out.push(t);
  }
  out.sort((a, b) => (b.pnlSol || 0) - (a.pnlSol || 0));
  return out;
}

function eligible(t, rules) {
  if (t.monthly && t.weekly) { /* ok: presente su 7 e 30 giorni */ } else return { ok: false, why: 'non è in classifica sia settimanale sia mensile (servono risultati coerenti su almeno 14 giorni)' };
  if ((t.positions || 0) < rules.minTrades) return { ok: false, why: `poche posizioni nel mese (${t.positions || 0} < ${rules.minTrades})` };
  if ((t.pnlSol || 0) < rules.minPnlSol) return { ok: false, why: `PnL mensile realizzato ${t.pnlSol == null ? 'n/d' : t.pnlSol.toFixed(2) + ' SOL'} sotto la soglia` };
  if (t.pnlPct != null && t.pnlPct < rules.minPnlPct) return { ok: false, why: `rendimento mensile ${t.pnlPct.toFixed(0)}% sotto la soglia (${rules.minPnlPct}%)` };
  if (t.tradesPerDay != null && t.tradesPerDay > rules.maxTradesPerDay) return { ok: false, why: `troppo frequente (~${t.tradesPerDay.toFixed(0)} posizioni/giorno): possibile bot` };
  if (t.stats) { const iss = Sc.statsIssues(t.stats, rules); if (iss.length) return { ok: false, why: iss[0] }; }
  else if (t.winRate != null && t.winRate < rules.minWinRate) return { ok: false, why: `win rate ${t.winRate.toFixed(0)}% sotto la soglia (calcolato da noi)` };
  return { ok: true, why: null };
}

async function tokenMarket(mint) {
  const d = await fetchJson(`${DEX}/latest/dex/tokens/${encodeURIComponent(mint)}`, { timeout: 10000, retries: 1 });
  const pairs = (d && d.pairs) || [];
  const sol = pairs.filter((p) => p.chainId === 'solana');
  const p = (sol.length ? sol : pairs).slice().sort((a, b) => (b.liquidity && b.liquidity.usd || 0) - (a.liquidity && a.liquidity.usd || 0))[0];
  if (!p) return { liqUsd: null, ageMin: null, symbol: null, name: null, priceUsd: null, pair: null };
  const created = num(p.pairCreatedAt);
  return {
    liqUsd: p.liquidity && num(p.liquidity.usd),
    ageMin: created ? (Date.now() - created) / 60000 : null,
    symbol: (p.baseToken && p.baseToken.address === mint && p.baseToken.symbol) || (p.quoteToken && p.quoteToken.symbol) || null,
    name: (p.baseToken && p.baseToken.name) || null,
    priceUsd: num(p.priceUsd),
    pair: p.pairAddress, dex: p.dexId,
  };
}

// Interpreta una transazione analizzata Solana: buy = lo wallet riceve un token non-stabile e spende SOL/USDC; sell = il contrario.
function parseSwap(tx, wallet) {
  if (!tx || !tx.meta || tx.meta.err) return null;
  const keys = ((tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || []).map((k) => (typeof k === 'string' ? k : k.pubkey && (k.pubkey.toBase58 ? k.pubkey.toBase58() : String(k.pubkey))));
  const idx = keys.findIndex((k) => k === wallet);
  const solDelta = (() => {
    const pre = tx.meta.preBalances || [], post = tx.meta.postBalances || [];
    if (idx < 0 || pre[idx] == null || post[idx] == null) return 0;
    return (post[idx] - pre[idx]) / 1e9;
  })();
  const preT = new Map(), postT = new Map();
  for (const b of tx.meta.preTokenBalances || []) if (b.owner === wallet && b.mint) preT.set(b.mint, Number(b.uiTokenAmount && b.uiTokenAmount.uiAmount) || 0);
  for (const b of tx.meta.postTokenBalances || []) if (b.owner === wallet && b.mint) postT.set(b.mint, Number(b.uiTokenAmount && b.uiTokenAmount.uiAmount) || 0);
  const mints = new Set([...preT.keys(), ...postT.keys()]);
  const changes = [];
  for (const m of mints) { const d = (postT.get(m) || 0) - (preT.get(m) || 0); if (Math.abs(d) > 1e-12) changes.push({ mint: m, delta: d }); }
  const got = changes.filter((c) => c.delta > 0 && !STABLES.has(c.mint));
  const sent = changes.filter((c) => c.delta < 0 && !STABLES.has(c.mint));
  const stableIn = changes.filter((c) => c.delta > 0 && STABLES.has(c.mint) && c.mint !== SOL);
  const stableOut = changes.filter((c) => c.delta < 0 && STABLES.has(c.mint) && c.mint !== SOL);
  const sig = tx.transaction && tx.transaction.signatures && tx.transaction.signatures[0];
  const t = (tx.blockTime || 0) * 1000;
  const slot = tx.slot != null ? tx.slot : null;
  const stableAmt = (arr) => arr.reduce((a, c) => a + Math.abs(c.delta), 0); // USDC/USDT/USD1 ≈ 1 $
  if (got.length === 1 && (solDelta < -0.0005 || stableOut.length)) {
    return { side: 'BUY', mint: got[0].mint, qty: got[0].delta, solSpent: solDelta < 0 ? -solDelta : 0, usdSpent: stableAmt(stableOut), pre: preT.get(got[0].mint) || 0, sig, t, slot };
  }
  if (sent.length === 1 && (solDelta > 0.0005 || stableIn.length)) {
    const pre = preT.get(sent[0].mint) || 0; const qty = -sent[0].delta;
    // quota venduta dal trader rispetto a quanto aveva (per uscire in proporzione)
    return { side: 'SELL', mint: sent[0].mint, qty, solGot: solDelta > 0 ? solDelta : 0, usdGot: stableAmt(stableIn), pre, sellPct: pre > 0 ? Math.min(1, qty / pre) : 1, sig, t, slot };
  }
  return null;
}

class Copy {
  constructor(e) {
    this.e = e;
    this.board = [];
    this.boardAt = 0;
    this.boardErr = null;
    this.sources = { pumpfun: { ok: false, lastOk: null, lastErr: null }, dexscreener: { ok: false, lastOk: null, lastErr: null }, rpc: { ok: false, lastOk: null, lastErr: null }, ws: { ok: false, lastOk: null, lastErr: null, subs: 0 } };
    this.busy = false; this.scoring = false;
    this.lastTick = 0;
    this.tokenMarket = tokenMarket; // DexScreener (sostituibile nei test)
    this.fetchJson = fetchJson;
    this.rpc = new ReadRpc({ endpoints: [...new Set(['https://solana-rpc.publicnode.com', e.cfg && e.cfg.rpcUrl, 'https://api.mainnet-beta.solana.com'].filter(Boolean))] });
    this.pending = new Set(); this.ws = null;
    this._initState();
  }
  rules() { return rulesOf(this.e.cfg); }
  _initState() {
    const s = this.e.st;
    if (!s.copy) s.copy = { followed: [], cursors: {}, stats: {}, dropped: [], board: [], boardAt: 0 };
    for (const k of ['scores', 'missing']) if (!s.copy[k] || typeof s.copy[k] !== 'object') s.copy[k] = {};
    for (const k of ['skips', 'events']) if (!Array.isArray(s.copy[k])) s.copy[k] = [];
    if (!s.archiveTrading && (s.desk || s.feed)) s.archiveTrading = { desk: s.desk || null, feed: s.feed || null, at: Date.now() }; // lo storico SIM resta in st.books
  }
  followed() { return this.e.st.copy.followed || []; }
  isFollowed(w) { return this.followed().some((f) => f.wallet === w); }
  statsOf(w) { return this.e.st.copy.stats[w] || { copied: 0, wins: 0, losses: 0, pnl: 0, open: 0 }; }
  scoreOf(w) { return this.e.st.copy.scores[w] || null; }
  _src(k, ok, err) { const o = this.sources[k] || {}; this.sources[k] = { ...o, ok, lastOk: ok ? Date.now() : o.lastOk || null, lastErr: ok ? null : String(err || '').slice(0, 120) }; }

  // «Perché non ha copiato»: ogni acquisto di un trader seguito che non copiamo, con il motivo
  skip(f, sw, reason, extra = {}) {
    const s = this.e.st.copy; const it = { t: Date.now(), wallet: f.wallet, user: f.username || shortAddr(f.wallet), mint: sw && sw.mint, symbol: (extra.symbol) || (sw && sw.mint ? shortAddr(sw.mint) : null), reason, lagSec: sw && sw.t ? Math.round((Date.now() - sw.t) / 1000) : null };
    s.skips.unshift(it); if (s.skips.length > 40) s.skips.length = 40;
    this.e.log('COPY', `non copio ${it.symbol || ''} di ${it.user}: ${reason}`);
    return null;
  }
  event(kind, text, extra = {}) { const s = this.e.st.copy; s.events.unshift({ t: Date.now(), kind, text, ...extra }); if (s.events.length > 40) s.events.length = 40; }

  async refreshBoard(force = false) {
    const now = Date.now();
    if (this.boardAt && now - this.boardAt < (force ? 30000 : 8 * 60000)) return this.board; // «Aggiorna» al massimo ogni 30 s
    try {
      const [w, m] = await Promise.all([fetchPumpBoard('weekly', 50), fetchPumpBoard('monthly', 50)]);
      this.sources.pumpfun = { ok: true, lastOk: now, lastErr: null, weekly: w.length, monthly: m.length };
      this.board = this._withScores(mergeBoards(w, m, this.rules()));
      this.boardAt = now; this.boardErr = null;
      this._persistBoard();
      this.e.log('CLASSIFICA', `Pump.fun: ${this.board.length} trader in comune tra settimana e mese, ${this.board.filter((t) => t.eligible.ok).length} superano i filtri`);
    } catch (err) {
      this.boardErr = String(err.message || err).slice(0, 140);
      this.sources.pumpfun = { ok: false, lastOk: this.sources.pumpfun.lastOk, lastErr: this.boardErr };
      this.e.log('CLASSIFICA', `Pump.fun non raggiungibile: ${this.boardErr}`, 'warn');
    }
    return this.board;
  }
  _persistBoard() { this.e.st.copy.board = this.board.map((t) => this.publicTrader(t)); this.e.st.copy.boardAt = this.boardAt; }
  // statistiche calcolate (cache) → winRate, filtri, punteggio, ordine
  _withScores(board) {
    const r = this.rules();
    for (const t of board) {
      const sc = this.scoreOf(t.wallet);
      t.stats = sc ? sc.stats : null; t.score = sc ? sc.score : null; t.scoredAt = sc ? sc.at : null;
      t.winRate = t.stats ? t.stats.winRate : null;
      t.eligible = eligible(t, r); t.why = t.eligible.ok ? null : t.eligible.why;
    }
    board.sort((a, b) => (b.eligible.ok - a.eligible.ok) || ((b.score ?? -1) - (a.score ?? -1)) || ((b.pnlSol || 0) - (a.pnlSol || 0)));
    const sug = board.filter((t) => t.eligible.ok && t.score != null && t.score >= r.minScore).slice(0, 3).map((t) => t.wallet);
    for (const t of board) t.suggested = sug.includes(t.wallet);
    return board;
  }
  // Calcola le statistiche di un wallet dai suoi swap firmati (RPC gratuito, con pause). Cache in st.copy.scores.
  async scoreWallet(wallet, now = Date.now()) {
    const r = this.rules();
    let res;
    try { res = await Sc.walletSwaps(this.rpc, wallet, parseSwap); this._src('rpc', true); }
    catch (err) { this._src('rpc', false, err.message); throw err; }
    let created = {};
    const buyMints = res.swaps.filter((x) => x.side === 'BUY').map((x) => x.mint);
    if (buyMints.length) { try { created = await Sc.tokenCreatedMap(buyMints, this.fetchJson); this._src('dexscreener', true); } catch (err) { this._src('dexscreener', false, err.message); } }
    const solUsd = this.e.market && this.e.market.usd ? this.e.market.usd(SOL) : null;
    const stats = Sc.computeStats(res.swaps, { solUsd, tokenCreated: created, sniperBuySec: r.sniperBuySec, now });
    stats.sigs = res.sigs; stats.spamSigs = res.failedSigs; stats.txRead = res.read; stats.signedTx = res.signed;
    const out = { at: now, stats, score: Sc.scoreOf(stats, r) };
    this.e.st.copy.scores[wallet] = out;
    return out;
  }
  // un giro di punteggi: i wallet della classifica e i seguiti più vecchi di 3 ore, al massimo «max» per volta
  async scoreRound(max = 4, now = Date.now()) {
    if (this.scoring) return 0; this.scoring = true; let n = 0;
    try {
      // solo chi supera i filtri della classifica (o è seguito): risparmia RPC
      const r = this.rules();
      const want = [...new Set([...this.followed().map((f) => f.wallet), ...this.board.filter((t) => eligible({ ...t, stats: null, winRate: null }, r).ok).map((t) => t.wallet)])];
      const stale = want.filter((w) => { const s = this.scoreOf(w); return !s || now - s.at > 3 * 3600e3; })
        .sort((a, b) => (this.scoreOf(a) ? this.scoreOf(a).at : 0) - (this.scoreOf(b) ? this.scoreOf(b).at : 0));
      for (const w of stale.slice(0, max)) { try { await this.scoreWallet(w, now); n++; } catch (err) { this.e.log('CLASSIFICA', `statistiche ${shortAddr(w)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); } }
      if (n) { this.board = this._withScores(this.board); this._persistBoard(); this._autoReplace(now); this.e.save(); }
    } finally { this.scoring = false; }
    return n;
  }

  publicTrader(t) {
    const f = this.isFollowed(t.wallet); const st = this.statsOf(t.wallet);
    return {
      wallet: t.wallet, short: shortAddr(t.wallet), username: t.username, verified: t.verified,
      source: t.source === 'pumpfun' ? 'Pump.fun' : t.source,
      pnlSol: t.pnlSol, pnlUsd: t.pnlUsd, pnlPct: t.pnlPct,
      positions: t.positions, weeklyPositions: t.weeklyPositions,
      winRate: t.winRate, // calcolato da noi sugli swap recenti; null se i trade chiusi sono meno di 3
      stats: t.stats || null, score: t.score ?? null, scoredAt: t.scoredAt || null, suggested: !!t.suggested,
      rankMonth: t.rankMonth, rankWeek: t.rankWeek,
      eligible: typeof t.eligible === 'boolean' ? t.eligible : !!(t.eligible && t.eligible.ok), why: t.why || (t.eligible && t.eligible.why) || null,
      followed: f, our: { copied: st.copied, pnl: st.pnl, wins: st.wins, losses: st.losses },
    };
  }

  follow(wallet, { auto = false } = {}) {
    if (!isAddr(wallet)) throw new Error('Indirizzo non valido');
    const r = this.rules();
    if (this.isFollowed(wallet)) return this.view();
    if (this.followed().length >= r.maxFollowed) throw new Error(`Puoi seguirne al massimo ${r.maxFollowed}`);
    const row = this.board.find((t) => t.wallet === wallet);
    this.e.st.copy.followed.push({ wallet, since: Date.now(), source: row ? row.source : 'manuale', username: row ? row.username : null, auto: !!auto });
    if (!this.e.st.copy.stats[wallet]) this.e.st.copy.stats[wallet] = { copied: 0, wins: 0, losses: 0, pnl: 0 };
    this.e.log('COPY', `${auto ? 'Cambio automatico: ' : ''}Segui ${row && row.username ? row.username + ' ' : ''}${shortAddr(wallet)}`);
    this.wsSync();
    this.e.save(); return this.view();
  }
  unfollow(wallet, reason) {
    const s = this.e.st.copy;
    const f = s.followed.find((x) => x.wallet === wallet);
    s.followed = s.followed.filter((x) => x.wallet !== wallet);
    if (f) s.dropped.unshift({ wallet, at: Date.now(), reason: reason || 'rimosso da te', username: f.username });
    if (s.dropped.length > 80) s.dropped.length = 80;
    this.e.log('COPY', `Non segui più ${shortAddr(wallet)}${reason ? ' · ' + reason : ''}`);
    this.wsSync();
    this.e.save(); return this.view();
  }
  // CAMBIO AUTOMATICO (solo SIMULAZIONE, se attivo): un seguito che peggiora viene sostituito dal miglior consigliato non seguito.
  // Peggiora = statistiche calcolate con un problema (inattivo, win rate basso, colpo fortunato, sniper, in perdita) o fuori dalla classifica da 24 h.
  // Al massimo un cambio per giro e mai prima di 6 ore da quando lo segui.
  _autoReplace(now = Date.now()) {
    const r = this.rules(); if (!r.autoReplace || this.e.cfg.mode !== 'SIM' || !this.board.length) return null;
    const miss = this.e.st.copy.missing;
    for (const f of this.followed()) { if (this.board.some((t) => t.wallet === f.wallet)) delete miss[f.wallet]; else if (!miss[f.wallet]) miss[f.wallet] = now; }
    const bad = this.followed().map((f) => {
      if (now - (f.since || 0) < 6 * 3600e3) return null;
      const sc = this.scoreOf(f.wallet); const iss = sc ? Sc.statsIssues(sc.stats, r) : [];
      if (iss.length) return { f, why: iss[0] };
      if (sc && sc.score != null && sc.score < r.minScore - 15) return { f, why: `punteggio ${sc.score} < ${r.minScore - 15}` };
      if (miss[f.wallet] && now - miss[f.wallet] > 24 * 3600e3) return { f, why: 'fuori dalla classifica Pump.fun da più di 24 ore' };
      return null;
    }).filter(Boolean)[0];
    if (!bad) return null;
    if (this.e.book.positions.some((p) => p.copy && p.copy.wallet === bad.f.wallet)) return null; // prima si chiudono le sue copie aperte
    const pick = this.board.find((t) => t.suggested && !this.isFollowed(t.wallet));
    if (!pick) return null;
    this.unfollow(bad.f.wallet, `cambio automatico: ${bad.why}`);
    this.follow(pick.wallet, { auto: true });
    const txt = `Cambio automatico: ${bad.f.username || shortAddr(bad.f.wallet)} (${bad.why}) → ${pick.username || shortAddr(pick.wallet)} (punteggio ${pick.score})`;
    this.event('replace', txt); this.e.log('COPY', txt);
    return { out: bad.f.wallet, in: pick.wallet, why: bad.why };
  }

  whyIdle(now = Date.now()) {
    const e = this.e; const cfg = e.cfg; const b = e.book;
    const R = (code, level, text, extra = {}) => ({ code, level, text, ...extra });
    if (b.killed) return R('kill', 'stop', `Kill switch scattato${b.killReason ? ` (${b.killReason})` : ''}: nessuna operazione. Premi «Riarma» e poi «Avvia».`, { action: 'rearm' });
    if (!cfg.trading) return R('paused', 'stop', 'In pausa: premi «Avvia» per copiare i trader che segui (dopo ogni aggiornamento l\'app riparte in pausa).', { action: 'start' });
    if (cfg.mode === 'REAL' && !e.ks.kp) return R('locked', 'stop', 'REALE: portafoglio del bot bloccato. Sbloccalo con la password nella scheda Wallet.');
    const eb = e.entryBlock && e.entryBlock(); if (eb) return R('real-block', 'stop', 'REALE: spot disattivato e leva in attesa del test con 5-10 USDC. Nessuna operazione possibile: attiva «Spot REALE» in Impostazioni oppure torna in SIMULAZIONE.');
    const sb = e.spotBlock && e.spotBlock(); if (sb) return R('spot', 'stop', sb);
    // limite di perdita giornaliera (stessa chiave del giorno del motore)
    const today = new Date().toISOString().slice(0, 10);
    if (b.dayKey !== today) { b.dayKey = today; b.dayStartEquity = e.equity(); }
    const dayLoss = b.dayStartEquity > 0 ? ((b.dayStartEquity - e.equity()) / b.dayStartEquity) * 100 : 0;
    if (dayLoss >= cfg.dailyLossPct) return R('breaker', 'stop', `Limite perdita giornaliera raggiunto (−${dayLoss.toFixed(1)}% ≥ ${cfg.dailyLossPct}%): nessun nuovo ingresso fino a mezzanotte. Le posizioni aperte restano protette.`);
    if (!this.followed().length) return R('nofollow', 'info', 'Non stai seguendo nessun trader. Apri la Classifica, scegli chi supera i filtri e premi «Segui».');
    if (b.positions.length >= this.rules().maxOpen) return R('max-open', 'info', `Hai già ${b.positions.length} posizioni aperte (massimo ${this.rules().maxOpen}).`);
    if (this.boardErr && !this.board.length) return R('board', 'warn', `Classifica non disponibile: ${this.boardErr}. Riprovo da solo.`);
    const last = this.e.st.copy.skips[0];
    const ws = this.sources.ws && this.sources.ws.ok ? 'in tempo reale (websocket) + controllo ogni ' : 'controllo ogni ';
    return R('ready', 'ok', `Al lavoro: seguo ${this.followed().length} trader, ${ws}${this.rules().pollSec} s.${last && now - last.t < 3600e3 ? ` Ultimo acquisto non copiato: ${last.symbol || ''} di ${last.user} (${last.reason}).` : ''}`);
  }

  // Controllo periodico: classifica, nuove firme dei seguiti, copie e uscite «il leader ha venduto»
  async tick(now = Date.now()) {
    // ritmo: il ciclo del motore chiama spesso, ma i wallet si interrogano al massimo ogni «pollSec» secondi
    if (this.busy || (this.lastTick && now - this.lastTick < Math.max(10, this.rules().pollSec) * 1000 - 50)) return;
    this.busy = true; this.lastTick = now;
    try {
      if (!this.boardAt || now - this.boardAt > 8 * 60000) await this.refreshBoard();
      this._autoDrop(now);
      if (!this.canCopy(now)) return;
      for (const f of this.followed()) {
        try { await this._pollWallet(f, now); } catch (err) { this.e.log('COPY', `${shortAddr(f.wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
      }
    } finally { this.busy = false; }
  }
  canCopy(now = Date.now()) { return !!this.e.cfg.trading && !this.e.book.killed && this.whyIdle(now).level !== 'stop'; }
  // websocket: un avviso «il wallet X ha una transazione nuova» → controllo subito quel wallet (se libero), altrimenti al prossimo giro
  async pollNow(wallet) {
    const f = this.followed().find((x) => x.wallet === wallet); if (!f) return;
    if (this.busy || this.e.busy) { this.pending.add(wallet); return; }
    if (!this.canCopy()) return;
    this.busy = true;
    try { await this._pollWallet(f, Date.now()); } catch (err) { this.e.log('COPY', `${shortAddr(wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
    finally { this.busy = false; }
    if (this.pending.size) { const w = [...this.pending][0]; this.pending.delete(w); setTimeout(() => this.pollNow(w).catch(() => {}), 50); }
  }

  _autoDrop(now) {
    const r = this.rules(); const eq = Math.max(1e-9, this.e.equity());
    for (const f of [...this.followed()]) {
      const st = this.statsOf(f.wallet);
      if (st.pnl < 0 && (-st.pnl / eq) * 100 >= r.dropDrawdownPct) this.unfollow(f.wallet, `drawdown delle nostre copie (${((-st.pnl / eq) * 100).toFixed(0)}% ≥ ${r.dropDrawdownPct}%)`);
    }
  }

  // Nuove transazioni del wallet dopo il cursore (getSignaturesForAddress con «until»): una chiamata leggera per giro.
  async _pollWallet(f, now) {
    const cur = this.e.st.copy.cursors;
    const before = cur[f.wallet] || null;
    let sigs;
    try { sigs = await this.rpc.signatures(f.wallet, before ? { limit: 50, until: before } : { limit: 1 }); this._src('rpc', true); }
    catch (err) { this._src('rpc', false, err.message); throw err; }
    if (!sigs || !sigs.length) return;
    // la prima volta salva solo il cursore, senza copiare lo storico (evitiamo di inseguire trade già chiusi)
    if (!before) { cur[f.wallet] = sigs[0].signature; this.e.save(); return; }
    const fresh = sigs.filter((s) => !s.err).reverse();
    cur[f.wallet] = sigs[0].signature;
    for (const s of fresh) {
      let tx; try { tx = await this.rpc.tx(s.signature); } catch { continue; }
      if (!tx || !signedBy(tx, f.wallet)) continue; // transazioni che citano soltanto il wallet: non sono sue operazioni
      const sw = parseSwap(tx, f.wallet); if (!sw) continue;
      if (sw.side === 'SELL') await this._onLeaderSell(f, sw, now);
      else if (sw.side === 'BUY') await this._onLeaderBuy(f, sw, Date.now());
    }
    this.e.save();
  }

  // il trader vende: usciamo nella stessa proporzione (vende il 40% → vendiamo il 40%; ≥ 90% → tutto)
  async _onLeaderSell(f, sw, now) {
    const r = this.rules(); if (!r.exitWhenLeaderExits) return;
    const pos = this.e.book.positions.filter((p) => p.copy && p.copy.wallet === f.wallet && p.mint === sw.mint);
    const pct = sw.sellPct != null ? sw.sellPct : 1;
    for (const p of pos) {
      try {
        if (pct >= 0.9) await this.e.closePosition(p, `Il trader ${f.username || shortAddr(f.wallet)} ha venduto`);
        else if (pct >= 0.05) await this.e.sellPosition(p, pct, `Il trader ${f.username || shortAddr(f.wallet)} ha venduto il ${Math.round(pct * 100)}%`, null, 'cl');
      } catch (err) { this.e.log('COPY', `chiusura: ${err.message}`, 'warn'); }
    }
  }

  async _onLeaderBuy(f, sw, now) {
    const e = this.e; const cfg = e.cfg; const b = e.book; const r = this.rules();
    if (b.killed || !cfg.trading) return this.skip(f, sw, b.killed ? 'kill switch attivo' : 'bot in pausa');
    const lag = sw.t ? (now - sw.t) / 1000 : 0;
    if (sw.t && lag > r.maxLagSec) return this.skip(f, sw, `acquisto di ${Math.round(lag)} s fa (> ${r.maxLagSec} s): troppo tardi`);
    const today = new Date().toISOString().slice(0, 10);
    if (b.dayKey !== today) { b.dayKey = today; b.dayStartEquity = e.equity(); }
    const dayLoss = b.dayStartEquity > 0 ? ((b.dayStartEquity - e.equity()) / b.dayStartEquity) * 100 : 0;
    if (dayLoss >= cfg.dailyLossPct) return this.skip(f, sw, `limite di perdita giornaliera (${cfg.dailyLossPct}%)`);
    if (cfg.mode === 'REAL' && !e.ks.kp) return this.skip(f, sw, 'REALE: wallet del bot bloccato');
    const blk = e.spotBlock && e.spotBlock(); if (blk) return this.skip(f, sw, blk);
    // limiti globali del motore: kill switch sulla perdita totale, perdita giornaliera, posizioni massime
    const lim = S.checkLimits({ equity: e.equity(), startEquity: b.startEquity, dayStartEquity: b.dayStartEquity, openCount: b.positions.length, cfg });
    if (lim.kill) { await e.killSwitch(lim.reason); return this.skip(f, sw, lim.reason); }
    if (!lim.canOpen) return this.skip(f, sw, lim.reason);
    if (cfg.mode === 'REAL' && e.bal && e.bal.sol < Math.max(0.01, cfg.feeReserveSol * 0.5)) return this.skip(f, sw, 'SOL per commissioni insufficienti');
    if (b.positions.length >= r.maxOpen) return this.skip(f, sw, `già ${b.positions.length} posizioni aperte (massimo ${r.maxOpen})`);
    if (b.positions.some((p) => p.mint === sw.mint)) return this.skip(f, sw, 'abbiamo già questo token');
    // trader seguito ma oggi escluso dalle sue statistiche calcolate (sniper, bot velocissimo, colpo fortunato…): non lo copiamo
    { const sc = this.scoreOf(f.wallet); const iss = sc ? Sc.statsIssues(sc.stats, r).filter((x) => !/^inattivo/.test(x)) : []; if (iss.length) return this.skip(f, sw, `trader escluso dai filtri: ${iss[0]}`); }
    const cd = b.cooldown[`${f.wallet}:${sw.mint}`] || b.cooldown[sw.mint];
    if (cd && cd > now) return this.skip(f, sw, `pausa dopo l'ultima chiusura (${Math.ceil((cd - now) / 60000)} min)`);

    let mk; try { mk = await this.tokenMarket(sw.mint); this._src('dexscreener', true); }
    catch (err) { this._src('dexscreener', false, err.message); return this.skip(f, sw, `DexScreener non risponde: ${String(err.message).slice(0, 60)}`); }
    const sym = mk.symbol || shortAddr(sw.mint);
    if (mk.liqUsd == null || mk.liqUsd < r.minLiqUsd) return this.skip(f, sw, `liquidità ${mk.liqUsd == null ? 'sconosciuta' : Math.round(mk.liqUsd).toLocaleString('it-IT') + ' $'} < ${r.minLiqUsd.toLocaleString('it-IT')} $`, { symbol: sym });
    if (r.excludeSnipers && mk.ageMin != null && mk.ageMin < r.sniperMinAgeMin) return this.skip(f, sw, `token nato da ${mk.ageMin.toFixed(0)} min (< ${r.sniperMinAgeMin}): sniper`, { symbol: sym });
    // inseguimento: prezzo attuale vs ingresso del trader (in $)
    const solUsd = e.market && e.market.usd ? e.market.usd(SOL) : null;
    const leaderUsd = sw.qty > 0 ? (((sw.solSpent || 0) * (solUsd || 0)) + (sw.usdSpent || 0)) / sw.qty : null;
    const chase = leaderUsd && mk.priceUsd ? (mk.priceUsd / leaderUsd - 1) * 100 : null;
    if (chase != null && chase > r.maxChasePct) return this.skip(f, sw, `prezzo già +${chase.toFixed(0)}% sopra l'ingresso del trader (max ${r.maxChasePct}%)`, { symbol: sym });

    const sf = await e.market.checkSafety(sw.mint, (x) => require('./chain').mintInfo(e.conn, x)).catch(() => null);
    const bad = S.safetyRules(sf, cfg, false);
    if (bad.length) return this.skip(f, sw, `controlli anti-truffa: ${bad.map((x) => x.label).join(', ')}`, { symbol: sym });

    const eq = e.equity(); const cash = e.cash();
    const already = b.positions.filter((p) => p.copy && p.copy.wallet === f.wallet).reduce((a, p) => a + p.costBase, 0);
    if (eq > 0 && already / eq * 100 >= r.maxExposurePerTraderPct) return this.skip(f, sw, `esposizione su questo trader già al massimo (${r.maxExposurePerTraderPct}%)`, { symbol: sym });
    const minTrade = cfg.baseCurrency === 'SOL' ? 0.01 : 2;
    // dimensione: % per copia, mai oltre il margine massimo per operazione (20%), l'esposizione per trader e la liquidità
    let size = Math.min(cash, eq * (r.copyPct / 100), eq * (Math.min(cfg.maxTradePct || 20, 20) / 100), eq * (r.maxExposurePerTraderPct / 100) - already);
    size = require('./util').round(size, e.base.decimals);
    if (!(size >= minTrade)) return this.skip(f, sw, `importo troppo piccolo (${size} < ${minTrade} ${cfg.baseCurrency})`, { symbol: sym });

    const prevSlip = cfg.slippageBps; const prevImp = cfg.maxPriceImpactPct;
    cfg.slippageBps = r.maxSlippageBps; cfg.maxPriceImpactPct = r.maxPriceImpactPct;
    const px = e.market.usd && e.market.prices[sw.mint] ? e.market.usd(sw.mint) : mk.priceUsd;
    if (px && e.market.prices) e.market.prices[sw.mint] = { usd: px, ts: now };
    const best = { m: sw.mint, s: { symbol: sym, decimals: (sf && sf.decimals) || 6 }, a: { atrPct: 2, last: px }, feat: ['copy'], side: 'LONG' };
    const n0 = b.positions.length;
    try {
      e.actx = { bot: 'copy' };
      const pos = await e.enterSpot(best, size, eq, 1, false, { bot: 'copy', sym });
      const p = pos && pos.mint ? pos : (b.positions.length > n0 ? b.positions.find((q) => q.mint === sw.mint && !q.copy) : null);
      if (!p) return this.skip(f, sw, 'esecuzione rifiutata (quote Jupiter, impatto o via di vendita): vedi registro', { symbol: sym });
      p.slPct = r.slPct; p.tpPct = r.tpPct; p.trailPct = r.trailPct;
      p.copy = { wallet: f.wallet, username: f.username, sig: sw.sig, source: 'pumpfun', leaderUsd, chasePct: chase != null ? +chase.toFixed(1) : null, lagSec: Math.round(lag) };
      p.bot = 'copy';
      const st = this.statsOf(f.wallet); st.copied++; st.lagSum = (st.lagSum || 0) + lag; this.e.st.copy.stats[f.wallet] = st;
      this.event('copy', `copiato ${f.username || shortAddr(f.wallet)} su $${p.symbol} · ${e.fmtBase(p.costBase)} · ritardo ${Math.round(lag)} s${chase != null ? ` · prezzo ${chase >= 0 ? '+' : ''}${chase.toFixed(1)}% vs trader` : ''}`, { symbol: p.symbol });
      this.e.log('COPY', `copiato acquisto di ${f.username || shortAddr(f.wallet)} su $${p.symbol} · ${e.fmtBase(p.costBase)} · ritardo ${Math.round(lag)} s`);
      this.e.save();
      return p;
    } finally { cfg.slippageBps = prevSlip; cfg.maxPriceImpactPct = prevImp; e.actx = null; }
  }

  // USCITE delle copie: stop, presa parziale (partialFrac% a +partialPct%), trailing sul resto, target finale, token fermo
  exitPlan(p, px, now = Date.now()) {
    const r = this.rules(); const chg = (px / p.entryPrice - 1) * 100;
    p.highest = Math.max(p.highest || p.entryPrice, px);
    const R = (action, reason, extra = {}) => ({ action, reason, change: chg, ...extra });
    if (chg <= -r.slPct) return R('close', `Stop-loss ${chg.toFixed(1)}% (copia)`);
    const tp1 = !!p.copyTp1;
    if (chg >= r.tpPct) return R('close', `Target finale +${chg.toFixed(1)}% (copia)`);
    if (!tp1 && chg >= r.partialPct) { return R('partial', `Presa parziale ${r.partialFrac}% a +${chg.toFixed(1)}%`, { frac: r.partialFrac / 100, stage: 'c1' }); }
    if (tp1) { const fromHi = (px / p.highest - 1) * 100; if (fromHi <= -r.trailPct) return R('close', `Trailing stop: −${(-fromHi).toFixed(1)}% dal massimo dopo la presa parziale`); }
    if (now - p.openedAt >= r.deadHours * 3600e3 && Math.abs(chg) < r.deadMovePct && !tp1) return R('close', `Token fermo: ${r.deadHours} h con movimento entro ±${r.deadMovePct}%`);
    return R('none', null);
  }

  onClose(tr) {
    if (!tr || !tr.copy || !tr.copy.wallet) return;
    const st = this.statsOf(tr.copy.wallet);
    st.pnl = (st.pnl || 0) + (tr.pnl || 0);
    if ((tr.pnl || 0) >= 0) st.wins++; else st.losses++;
    this.e.st.copy.stats[tr.copy.wallet] = st;
    const r = this.rules();
    this.e.book.cooldown[`${tr.copy.wallet}:${tr.mint}`] = Date.now() + r.cooldownMin * 60000;
    this.event('close', `chiusa $${tr.symbol} (${tr.copy.username || shortAddr(tr.copy.wallet)}) · ${tr.reason} · ${tr.pnl >= 0 ? '+' : ''}${this.e.fmtBase(tr.pnl || 0)}`, { symbol: tr.symbol, pnl: tr.pnl });
  }

  // ---- websocket (logsSubscribe «mentions») sul RPC pubblico: avvisa subito; se cade si torna al solo controllo periodico
  wsStart(url = 'wss://api.mainnet-beta.solana.com') {
    if (this.ws || process.env.NO_COPY_WS === '1') return;
    const WS = globalThis.WebSocket || (() => { try { return require('ws'); } catch { return null; } })();
    if (!WS) { this._src('ws', false, 'websocket non disponibile'); return; }
    this.wsUrl = url; this.wsTry = (this.wsTry || 0) + 1;
    let sock; try { sock = new WS(url); } catch (err) { this._src('ws', false, err.message); return this._wsRetry(); }
    this.ws = sock; this.wsSubs = new Map(); this.wsReq = new Map(); let id = 1;
    this.wsSend = (m) => { try { sock.send(JSON.stringify(m)); } catch { /* */ } };
    this.wsNextId = () => id++;
    sock.onopen = () => { this.wsTry = 0; this.sources.ws = { ...this.sources.ws, ok: true, lastOk: Date.now(), lastErr: null }; this.wsSync(); };
    sock.onmessage = (m) => {
      let d; try { d = JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)); } catch { return; }
      if (d.id && this.wsReq.has(d.id)) { const w = this.wsReq.get(d.id); this.wsReq.delete(d.id); if (d.result != null) this.wsSubs.set(w, d.result); this.sources.ws.subs = this.wsSubs.size; return; }
      if (d.method === 'logsNotification') {
        const sub = d.params && d.params.subscription; const v = d.params && d.params.result && d.params.result.value;
        const w = [...this.wsSubs.entries()].find((x) => x[1] === sub); if (!w || !v || v.err) return;
        this.sources.ws.lastOk = Date.now(); this.sources.ws.events = (this.sources.ws.events || 0) + 1;
        setTimeout(() => this.pollNow(w[0]).catch(() => {}), 400); // la transazione dev'essere leggibile via RPC
      }
    };
    sock.onerror = () => { this._src('ws', false, 'errore websocket'); };
    sock.onclose = () => { this.ws = null; this.wsSubs = new Map(); this.sources.ws = { ...this.sources.ws, ok: false, subs: 0, lastErr: 'websocket chiuso: riprovo' }; this._wsRetry(); };
  }
  _wsRetry() { if (this.wsStopped) return; const ms = Math.min(300000, 5000 * 2 ** Math.min(6, this.wsTry || 1)); this.wsTimer = setTimeout(() => this.wsStart(this.wsUrl), ms); if (this.wsTimer.unref) this.wsTimer.unref(); }
  wsSync() {
    const sock = this.ws; if (!sock || sock.readyState !== 1) return;
    const want = new Set(this.followed().map((f) => f.wallet));
    for (const [w, sub] of this.wsSubs) if (!want.has(w)) { this.wsSend({ jsonrpc: '2.0', id: this.wsNextId(), method: 'logsUnsubscribe', params: [sub] }); this.wsSubs.delete(w); }
    for (const w of want) if (!this.wsSubs.has(w) && ![...this.wsReq.values()].includes(w)) { const id = this.wsNextId(); this.wsReq.set(id, w); this.wsSend({ jsonrpc: '2.0', id, method: 'logsSubscribe', params: [{ mentions: [w] }, { commitment: 'confirmed' }] }); }
  }
  wsStop() { this.wsStopped = true; clearTimeout(this.wsTimer); if (this.ws) try { this.ws.close(); } catch { /* */ } }

  dashboard(now = Date.now()) {
    const e = this.e; const b = e.book; const eq = e.equity();
    const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
    const today = dayKey(now);
    const tr = (b.trades || []).filter((x) => x.copy);
    const todayTr = tr.filter((x) => x.closedAt && dayKey(x.closedAt) === today);
    const closed = (b.wins || 0) + (b.losses || 0);
    const copied = this.followed().reduce((a, f) => a + (this.statsOf(f.wallet).copied || 0), 0);
    const lagSum = Object.values(this.e.st.copy.stats).reduce((a, s) => a + (s.lagSum || 0), 0); const lagN = Object.values(this.e.st.copy.stats).reduce((a, s) => a + (s.lagSum ? s.copied || 0 : 0), 0);
    return {
      equity: eq, startEquity: b.startEquity, base: e.cfg.baseCurrency,
      pnlToday: todayTr.reduce((a, x) => a + (x.pnl || 0), 0), pnlTotal: (b.realizedPnl || 0), pnlPct: b.startEquity ? (eq - b.startEquity) / b.startEquity * 100 : 0,
      winRate: closed ? (b.wins / closed) * 100 : null, wins: b.wins || 0, losses: b.losses || 0,
      open: b.positions.length, followed: this.followed().length, copies: tr.length + b.positions.filter((p) => p.copy).length, copiedTotal: copied,
      avgLagSec: lagN ? Math.round(lagSum / lagN) : null,
      eligible: this.board.filter((t) => t.eligible && t.eligible.ok).length,
      scored: this.board.filter((t) => t.stats).length,
      boardAt: this.boardAt, boardErr: this.boardErr,
    };
  }

  view(now = Date.now()) {
    const r = this.rules();
    const rs = this.rpc.status();
    return {
      rules: r,
      sources: {
        pumpfun: { ...this.sources.pumpfun, label: 'Pump.fun (classifica PnL pubblica, senza chiave)' },
        dexscreener: { ...this.sources.dexscreener, label: 'DexScreener (liquidità, prezzo ed età del token)' },
        rpc: { ...this.sources.rpc, calls: rs.calls, errors: rs.errors, endpoints: rs.endpoints, label: 'RPC Solana gratuito (swap firmati dei trader)' },
        ws: { ...this.sources.ws, label: 'Websocket RPC pubblico (avviso immediato di nuove transazioni)' },
        phantom: { ok: false, lastErr: 'Phantom non pubblica una classifica di trader', label: 'Phantom: nessuna classifica pubblica di trader' },
      },
      board: (this.board.length ? this.board.map((t) => this.publicTrader(t)) : (this.e.st.copy.board || [])).map((t) => ({ ...t, followed: this.isFollowed(t.wallet) })),
      boardAt: this.boardAt || this.e.st.copy.boardAt || 0,
      boardErr: this.boardErr,
      followed: this.followed().map((f) => { const sc = this.scoreOf(f.wallet); return { ...f, short: shortAddr(f.wallet), stats: this.statsOf(f.wallet), trader: sc ? { ...sc.stats, score: sc.score, at: sc.at } : null }; }),
      dropped: (this.e.st.copy.dropped || []).slice(0, 20),
      skips: (this.e.st.copy.skips || []).slice(0, 20),
      events: (this.e.st.copy.events || []).slice(0, 20),
      dash: this.dashboard(now),
      why: this.whyIdle(now),
    };
  }
}

module.exports = { Copy, RULES, rulesOf, eligible, mergeBoards, normEntry, parseSwap, fetchPumpBoard, tokenMarket, shortAddr, isAddr };
