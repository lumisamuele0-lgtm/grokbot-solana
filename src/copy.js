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
  tpPct: 40,
  slPct: 20,
  exitWhenLeaderExits: true,
  maxExposurePerTraderPct: 25,
  maxFollowed: 8,
  dropDrawdownPct: 30,    // se il PnL delle nostre copie di quel trader scende sotto −X% del capitale, lo togliamo
  cooldownMin: 15,
  pollSec: 20,
};

function rulesOf(cfg) {
  const o = { ...RULES };
  for (const k of Object.keys(RULES)) if (cfg && cfg[k] != null && Number.isFinite(Number(cfg[k]))) o[k] = Number(cfg[k]);
  if (cfg && typeof cfg.excludeSnipers === 'boolean') o.excludeSnipers = cfg.excludeSnipers;
  if (cfg && typeof cfg.exitWhenLeaderExits === 'boolean') o.exitWhenLeaderExits = cfg.exitWhenLeaderExits;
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
  if (t.winRate != null && t.winRate < rules.minWinRate) return { ok: false, why: `win rate ${t.winRate.toFixed(0)}% sotto la soglia (solo se calcolato da noi)` };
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
  if (got.length === 1 && (solDelta < -0.0005 || stableOut.length)) {
    return { side: 'BUY', mint: got[0].mint, qty: got[0].delta, solSpent: solDelta < 0 ? -solDelta : 0, sig, t };
  }
  if (sent.length === 1 && (solDelta > 0.0005 || stableIn.length)) {
    return { side: 'SELL', mint: sent[0].mint, qty: -sent[0].delta, solGot: solDelta > 0 ? solDelta : 0, sig, t };
  }
  return null;
}

class Copy {
  constructor(e) {
    this.e = e;
    this.board = [];
    this.boardAt = 0;
    this.boardErr = null;
    this.sources = { pumpfun: { ok: false, lastOk: null, lastErr: null }, dexscreener: { ok: false, lastOk: null, lastErr: null }, rpc: { ok: false, lastOk: null, lastErr: null } };
    this.busy = false;
    this.lastTick = 0;
    this.tokenMarket = tokenMarket; // DexScreener (sostituibile nei test)
    this._initState();
  }
  rules() { return rulesOf(this.e.cfg); }
  _initState() {
    const s = this.e.st;
    if (!s.copy) s.copy = { followed: [], cursors: {}, stats: {}, dropped: [], board: [], boardAt: 0 };
    if (!s.archiveTrading && (s.desk || s.feed)) {
      s.archiveTrading = { desk: s.desk || null, feed: s.feed || null, at: Date.now() };
      // non cancelliamo i libri SIM/REALE né lo storico dei trade: restano in st.books
    }
  }
  followed() { return this.e.st.copy.followed || []; }
  isFollowed(w) { return this.followed().some((f) => f.wallet === w); }
  statsOf(w) { return this.e.st.copy.stats[w] || { copied: 0, wins: 0, losses: 0, pnl: 0, open: 0 }; }

  async refreshBoard(force = false) {
    const now = Date.now();
    if (this.boardAt && now - this.boardAt < (force ? 30000 : 8 * 60000)) return this.board; // «Aggiorna» al massimo ogni 30 s
    try {
      const [w, m] = await Promise.all([fetchPumpBoard('weekly', 50), fetchPumpBoard('monthly', 50)]);
      this.sources.pumpfun = { ok: true, lastOk: now, lastErr: null, weekly: w.length, monthly: m.length };
      this.board = mergeBoards(w, m, this.rules());
      this.boardAt = now; this.boardErr = null;
      this.e.st.copy.board = this.board.map((t) => this.publicTrader(t));
      this.e.st.copy.boardAt = now;
      this.e.log('CLASSIFICA', `Pump.fun: ${this.board.length} trader in comune tra settimana e mese, ${this.board.filter((t) => t.eligible.ok).length} superano i filtri`);
    } catch (err) {
      this.boardErr = String(err.message || err).slice(0, 140);
      this.sources.pumpfun = { ok: false, lastOk: this.sources.pumpfun.lastOk, lastErr: this.boardErr };
      this.e.log('CLASSIFICA', `Pump.fun non raggiungibile: ${this.boardErr}`, 'warn');
    }
    return this.board;
  }

  publicTrader(t, now = Date.now()) {
    const f = this.isFollowed(t.wallet); const st = this.statsOf(t.wallet);
    return {
      wallet: t.wallet, short: shortAddr(t.wallet), username: t.username, verified: t.verified,
      source: t.source === 'pumpfun' ? 'Pump.fun' : t.source,
      pnlSol: t.pnlSol, pnlUsd: t.pnlUsd, pnlPct: t.pnlPct,
      positions: t.positions, weeklyPositions: t.weeklyPositions,
      winRate: t.winRate, // può essere null
      rankMonth: t.rankMonth, rankWeek: t.rankWeek,
      eligible: typeof t.eligible === 'boolean' ? t.eligible : !!(t.eligible && t.eligible.ok), why: t.why || (t.eligible && t.eligible.why) || null,
      followed: f, our: { copied: st.copied, pnl: st.pnl, wins: st.wins, losses: st.losses },
    };
  }

  follow(wallet) {
    if (!isAddr(wallet)) throw new Error('Indirizzo non valido');
    const r = this.rules();
    if (this.followed().length >= r.maxFollowed) throw new Error(`Puoi seguirne al massimo ${r.maxFollowed}`);
    if (this.isFollowed(wallet)) return this.view();
    const row = this.board.find((t) => t.wallet === wallet);
    this.e.st.copy.followed.push({ wallet, since: Date.now(), source: row ? row.source : 'manuale', username: row ? row.username : null });
    if (!this.e.st.copy.stats[wallet]) this.e.st.copy.stats[wallet] = { copied: 0, wins: 0, losses: 0, pnl: 0 };
    this.e.log('COPY', `Segui ${row && row.username ? row.username + ' ' : ''}${shortAddr(wallet)}`);
    this.e.save(); return this.view();
  }
  unfollow(wallet, reason) {
    const s = this.e.st.copy;
    const f = s.followed.find((x) => x.wallet === wallet);
    s.followed = s.followed.filter((x) => x.wallet !== wallet);
    if (f) s.dropped.unshift({ wallet, at: Date.now(), reason: reason || 'rimosso da te', username: f.username });
    if (s.dropped.length > 80) s.dropped.length = 80;
    this.e.log('COPY', `Non segui più ${shortAddr(wallet)}${reason ? ' · ' + reason : ''}`);
    this.e.save(); return this.view();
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
    return R('ready', 'ok', `Al lavoro: seguo ${this.followed().length} trader e copio i loro acquisti spot che superano i filtri.`);
  }

  // Controllo periodico: classifica, nuove firme dei seguiti, copie e uscite «il leader ha venduto»
  async tick(now = Date.now()) {
    // ritmo: il ciclo del motore chiama spesso, ma i wallet si interrogano al massimo ogni «pollSec» secondi (RPC gratuito)
    if (this.busy || (this.lastTick && now - this.lastTick < Math.max(10, this.rules().pollSec) * 1000 - 50)) return;
    this.busy = true; this.lastTick = now;
    try {
      if (!this.boardAt || now - this.boardAt > 8 * 60000) await this.refreshBoard();
      this._autoDrop(now);
      if (!this.e.cfg.trading || this.e.book.killed) return;
      const why = this.whyIdle(now); if (why.level === 'stop') return;
      for (const f of this.followed()) {
        try { await this._pollWallet(f, now); } catch (err) { this.e.log('COPY', `${shortAddr(f.wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
        await sleep(200);
      }
    } finally { this.busy = false; }
  }

  _autoDrop(now) {
    const r = this.rules(); const eq = Math.max(1e-9, this.e.equity());
    for (const f of [...this.followed()]) {
      const st = this.statsOf(f.wallet);
      if (st.pnl < 0 && (-st.pnl / eq) * 100 >= r.dropDrawdownPct) this.unfollow(f.wallet, `drawdown delle nostre copie (${((-st.pnl / eq) * 100).toFixed(0)}% ≥ ${r.dropDrawdownPct}%)`);
    }
  }

  async _pollWallet(f, now) {
    const e = this.e; const conn = e.conn;
    const before = this.e.st.copy.cursors[f.wallet] || null;
    let sigs;
    try { sigs = await conn.getSignaturesForAddress(require('@solana/web3.js').PublicKey && new (require('@solana/web3.js').PublicKey)(f.wallet), { limit: 15 }); this.sources.rpc = { ok: true, lastOk: now, lastErr: null }; }
    catch (err) { this.sources.rpc = { ok: false, lastOk: this.sources.rpc.lastOk, lastErr: String(err.message || err).slice(0, 100) }; throw err; }
    if (!sigs || !sigs.length) return;
    const fresh = [];
    for (const s of sigs) { if (before && s.signature === before) break; if (s.err) continue; fresh.push(s); }
    // la prima volta salva solo il cursore, senza copiare lo storico (evitiamo di inseguire trade già chiusi)
    if (!before) { this.e.st.copy.cursors[f.wallet] = sigs[0].signature; return; }
    if (!fresh.length) return;
    fresh.reverse();
    for (const s of fresh) {
      let tx;
      try { tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }); }
      catch { continue; }
      const sw = parseSwap(tx, f.wallet); if (!sw) continue;
      if (sw.side === 'SELL') await this._onLeaderSell(f, sw, now);
      else if (sw.side === 'BUY') await this._onLeaderBuy(f, sw, now);
    }
    this.e.st.copy.cursors[f.wallet] = sigs[0].signature;
    this.e.save();
  }

  async _onLeaderSell(f, sw, now) {
    const r = this.rules(); if (!r.exitWhenLeaderExits) return;
    const pos = this.e.book.positions.filter((p) => p.copy && p.copy.wallet === f.wallet && p.mint === sw.mint);
    for (const p of pos) {
      try { await this.e.closePosition(p, `Il trader ${shortAddr(f.wallet)} ha venduto`); } catch (err) { this.e.log('COPY', `chiusura: ${err.message}`, 'warn'); }
    }
  }

  async _onLeaderBuy(f, sw, now) {
    const e = this.e; const cfg = e.cfg; const b = e.book; const r = this.rules();
    if (b.killed || !cfg.trading) return;
    const today = new Date().toISOString().slice(0, 10);
    if (b.dayKey !== today) { b.dayKey = today; b.dayStartEquity = e.equity(); }
    const dayLoss = b.dayStartEquity > 0 ? ((b.dayStartEquity - e.equity()) / b.dayStartEquity) * 100 : 0;
    if (dayLoss >= cfg.dailyLossPct) return;
    if (cfg.mode === 'REAL' && !e.ks.kp) return;
    const blk = e.spotBlock && e.spotBlock(); if (blk) return;
    // limiti globali del motore: kill switch sulla perdita totale, perdita giornaliera, posizioni massime
    const lim = S.checkLimits({ equity: e.equity(), startEquity: b.startEquity, dayStartEquity: b.dayStartEquity, openCount: b.positions.length, cfg });
    if (lim.kill) { await e.killSwitch(lim.reason); return; }
    if (!lim.canOpen) { this.e.log('COPY', `non copio ${shortAddr(sw.mint)}: ${lim.reason}`); return; }
    if (cfg.mode === 'REAL' && e.bal && e.bal.sol < Math.max(0.01, cfg.feeReserveSol * 0.5)) { this.e.log('COPY', 'SOL per commissioni insufficienti: non copio', 'warn'); return; }
    if (b.positions.length >= r.maxOpen) return;
    if (b.positions.some((p) => p.mint === sw.mint)) return;
    const cd = b.cooldown[`${f.wallet}:${sw.mint}`] || b.cooldown[sw.mint];
    if (cd && cd > now) return;

    let mk; try { mk = await this.tokenMarket(sw.mint); this.sources.dexscreener = { ok: true, lastOk: now, lastErr: null }; }
    catch (err) { this.sources.dexscreener = { ok: false, lastOk: this.sources.dexscreener.lastOk, lastErr: String(err.message || err).slice(0, 80) }; this.e.log('COPY', `DexScreener: ${err.message}`, 'warn'); return; }
    if (mk.liqUsd == null || mk.liqUsd < r.minLiqUsd) { this.e.log('COPY', `scarto $${mk.symbol || shortAddr(sw.mint)}: liquidità ${mk.liqUsd == null ? 'n/d' : Math.round(mk.liqUsd) + ' $'} < ${r.minLiqUsd} $`); return; }
    if (r.excludeSnipers && mk.ageMin != null && mk.ageMin < r.sniperMinAgeMin) { this.e.log('COPY', `scarto $${mk.symbol || shortAddr(sw.mint)}: token troppo nuovo (${mk.ageMin.toFixed(0)} min, sniper)`); return; }

    const sf = await e.market.checkSafety(sw.mint, (x) => require('./chain').mintInfo(e.conn, x)).catch(() => null);
    const bad = S.safetyRules(sf, cfg, false);
    if (bad.length) { this.e.log('COPY', `scarto $${mk.symbol || shortAddr(sw.mint)}: ${bad.map((x) => x.label).join(', ')}`); return; }

    const eq = e.equity(); const cash = e.cash();
    const already = b.positions.filter((p) => p.copy && p.copy.wallet === f.wallet).reduce((a, p) => a + p.costBase, 0);
    if (eq > 0 && already / eq * 100 >= r.maxExposurePerTraderPct) { this.e.log('COPY', `${shortAddr(f.wallet)}: esposizione già al massimo (${r.maxExposurePerTraderPct}%)`); return; }
    const minTrade = cfg.baseCurrency === 'SOL' ? 0.01 : 2;
    // dimensione: % per copia, mai oltre il margine massimo per operazione (20%), l'esposizione per trader e la liquidità
    let size = Math.min(cash, eq * (r.copyPct / 100), eq * (Math.min(cfg.maxTradePct || 20, 20) / 100), eq * (r.maxExposurePerTraderPct / 100) - already);
    size = require('./util').round(size, e.base.decimals);
    if (!(size >= minTrade)) return;

    const prevSlip = cfg.slippageBps; const prevImp = cfg.maxPriceImpactPct;
    cfg.slippageBps = r.maxSlippageBps; cfg.maxPriceImpactPct = r.maxPriceImpactPct;
    const px = e.market.usd && e.market.prices[sw.mint] ? e.market.usd(sw.mint) : mk.priceUsd;
    if (px && e.market.prices) e.market.prices[sw.mint] = { usd: px, ts: now };
    const plan = { slPct: r.slPct, tpPct: r.tpPct, trailPct: r.slPct * 0.7 };
    const best = { m: sw.mint, s: { symbol: mk.symbol || shortAddr(sw.mint), decimals: (sf && sf.decimals) || 6 }, a: { atrPct: 2, last: px }, feat: ['copy'], side: 'LONG' };
    try {
      e.actx = { bot: 'copy' };
      const pos = await e.enterSpot(best, size, eq, 1, false, { bot: 'copy', sym: best.s.symbol });
      const p = pos && pos.mint ? pos : b.positions.find((q) => q.mint === sw.mint && (q.bot === 'copy' || !q.copy) && !q._tagged);
      if (p) {
        p.slPct = r.slPct; p.tpPct = r.tpPct; p.trailPct = r.slPct * 0.7;
        p.copy = { wallet: f.wallet, username: f.username, sig: sw.sig, source: 'pumpfun' };
        p.bot = 'copy'; p._tagged = true;
        const st = this.statsOf(f.wallet); st.copied++; this.e.st.copy.stats[f.wallet] = st;
        this.e.log('COPY', `copiato acquisto di ${f.username || shortAddr(f.wallet)} su $${p.symbol} · ${e.fmtBase(p.costBase)}`);
        this.e.save();
      }
    } finally { cfg.slippageBps = prevSlip; cfg.maxPriceImpactPct = prevImp; e.actx = null; }
  }

  onClose(tr) {
    if (!tr || !tr.copy || !tr.copy.wallet) return;
    const st = this.statsOf(tr.copy.wallet);
    st.pnl = (st.pnl || 0) + (tr.pnl || 0);
    if ((tr.pnl || 0) >= 0) st.wins++; else st.losses++;
    this.e.st.copy.stats[tr.copy.wallet] = st;
    const r = this.rules();
    this.e.book.cooldown[`${tr.copy.wallet}:${tr.mint}`] = Date.now() + r.cooldownMin * 60000;
  }

  dashboard(now = Date.now()) {
    const e = this.e; const b = e.book; const eq = e.equity();
    const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
    const today = dayKey(now);
    const tr = (b.trades || []).filter((x) => x.copy);
    const todayTr = tr.filter((x) => x.closedAt && dayKey(x.closedAt) === today);
    const pnlToday = todayTr.reduce((a, x) => a + (x.pnl || 0), 0);
    const pnlTotal = (b.realizedPnl || 0);
    const closed = (b.wins || 0) + (b.losses || 0);
    const wr = closed ? (b.wins / closed) * 100 : null;
    return {
      equity: eq, startEquity: b.startEquity, base: e.cfg.baseCurrency,
      pnlToday, pnlTotal, pnlPct: b.startEquity ? (eq - b.startEquity) / b.startEquity * 100 : 0,
      winRate: wr, wins: b.wins || 0, losses: b.losses || 0,
      open: b.positions.length, followed: this.followed().length,
      eligible: this.board.filter((t) => t.eligible && t.eligible.ok).length,
      boardAt: this.boardAt, boardErr: this.boardErr,
    };
  }

  view(now = Date.now()) {
    const r = this.rules();
    return {
      rules: r,
      sources: {
        pumpfun: { ...this.sources.pumpfun, label: 'Pump.fun (classifica PnL pubblica, senza chiave)' },
        dexscreener: { ...this.sources.dexscreener, label: 'DexScreener (liquidità ed età del token)' },
        rpc: { ...this.sources.rpc, label: 'RPC Solana (swap dei trader seguiti)' },
        phantom: { ok: false, lastErr: 'Phantom non pubblica una classifica di trader', label: 'Phantom: nessuna classifica pubblica di trader' },
      },
      board: (this.board.length ? this.board : (this.e.st.copy.board || [])).map((t) => this.publicTrader(t, now)),
      boardAt: this.boardAt || this.e.st.copy.boardAt || 0,
      boardErr: this.boardErr,
      followed: this.followed().map((f) => ({ ...f, short: shortAddr(f.wallet), stats: this.statsOf(f.wallet) })),
      dropped: (this.e.st.copy.dropped || []).slice(0, 20),
      dash: this.dashboard(now),
      why: this.whyIdle(now),
    };
  }
}

module.exports = { Copy, RULES, rulesOf, eligible, mergeBoards, normEntry, parseSwap, fetchPumpBoard, tokenMarket, shortAddr, isAddr };
