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
const Curve = require('./pumpcurve');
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
  excludeSnipers: true,   // esclude i TRADER sniper (statistiche calcolate); non riguarda l'età del token
  sniperMinAgeMin: 0,     // età minima del token per copiarlo (0 = filtro spento: copiamo anche i token appena nati, come il trader)
  minLiqUsd: 1000,       // pool (PumpSwap/Raydium/…): liquidità DexScreener, entrambi i lati; un pool appena migrato da Pump.fun ha ~12 000 $
  minCurveLiqUsd: 0,      // curva Pump.fun: SOL VERI dentro la curva × prezzo SOL (ciò che si può rivendere); la curva arriva al massimo a ~85 SOL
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
  pollSec: 3,
};

function rulesOf(cfg) {
  const o = { ...RULES };
  for (const k of Object.keys(RULES)) if (cfg && cfg[k] != null && Number.isFinite(Number(cfg[k]))) o[k] = Number(cfg[k]);
  if (cfg && typeof cfg.excludeSnipers === 'boolean') o.excludeSnipers = cfg.excludeSnipers;
  if (cfg && typeof cfg.exitWhenLeaderExits === 'boolean') o.exitWhenLeaderExits = cfg.exitWhenLeaderExits;
  if (cfg && typeof cfg.autoReplace === 'boolean') o.autoReplace = cfg.autoReplace;
  // slippage e impatto delle copie: mai più larghi delle regole del copytrading (1,5% / 3%), anche se i valori generali sono più alti
  if (cfg && cfg.slippageBps != null && Number.isFinite(Number(cfg.slippageBps))) o.maxSlippageBps = Math.min(RULES.maxSlippageBps, Number(cfg.slippageBps));
  // impatto massimo delle copie: 3% (le quote Jupiter sulla curva Pump.fun includono la commissione Pump.fun ~1,25%).
  // Prima veniva letto per errore il valore generale degli spot (1%), più basso della sola commissione: bloccava ogni copia sulla curva.
  o.maxPriceImpactPct = RULES.maxPriceImpactPct;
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

// ---- parole semplici per «Cosa sta facendo adesso» (niente gergo)
function plainIssue(x) {
  const s = String(x || '');
  if (/^sniper/.test(s)) return 'compra nei primissimi secondi di vita dei token (sniper)';
  if (/troppo veloce/.test(s)) return 'rivende troppo in fretta per poterlo seguire';
  if (/colpo fortunato/.test(s)) return 'quasi tutto il suo guadagno viene da un solo colpo fortunato';
  if (/^win rate/.test(s)) return 'vince troppo poco spesso';
  if (/^bundle/.test(s)) return 'compra a raffica nello stesso istante (bundle)';
  if (/^in perdita/.test(s)) return 'ultimamente è in perdita';
  if (/^inattivo/.test(s)) return 'è fermo da tempo';
  return s;
}
function plainReason(reason) {
  const s = String(reason || ''); let m;
  if (/^kill switch/.test(s)) return 'il bot è fermo per sicurezza (kill switch)';
  if (s === 'bot in pausa') return 'il bot è in pausa';
  if ((m = s.match(/^acquisto di (\d+) s fa/))) { const n = Number(m[1]); return `l'ho visto ${n < 120 ? `${n} secondi` : n < 7200 ? `${Math.round(n / 60)} minuti` : `${Math.round(n / 3600)} ore`} dopo: troppo tardi per copiarlo bene`; }
  if (/^limite di perdita giornaliera/.test(s)) return 'raggiunto il limite di perdita di oggi';
  if (/wallet del bot bloccato/.test(s)) return 'il wallet del bot è bloccato';
  if ((m = s.match(/^già (\d+) posizioni aperte \(massimo (\d+)\)/))) return `ho già ${m[1]} copie aperte (il massimo è ${m[2]})`;
  if (/^abbiamo già questo token/.test(s)) return 'questo token ce l\'ho già';
  if ((m = s.match(/^trader escluso dai filtri: (.*)$/))) return `trader escluso: ${plainIssue(m[1])}`;
  if ((m = s.match(/^pausa dopo l'ultima chiusura \((\d+) min\)/))) return `ho chiuso da poco questo token: aspetto ancora ${m[1]} min`;
  if (/^DexScreener non risponde/.test(s)) return 'non riesco a leggere prezzo e liquidità del token (DexScreener non risponde)';
  if ((m = s.match(/^liquidità (.+?) < (.+?)( \(curva Pump\.fun\))?$/))) return m[1] === 'sconosciuta' ? 'non si sa quanta liquidità ha il token: troppo rischioso' : `troppa poca liquidità${m[3] ? ' sulla curva Pump.fun' : ''} (${m[1]}, minimo ${m[2]})`;
  if (/^curva Pump\.fun non standard/.test(s)) return 'è un tipo di curva Pump.fun diverso dal solito: non so calcolarne liquidità e prezzo, non rischio';
  if (/^token appena migrato/.test(s)) return 'il token è appena passato dalla curva Pump.fun a un pool che DexScreener non mostra ancora: aspetto';
  if ((m = s.match(/^token nato da (\d+) min/))) return `token troppo nuovo (nato da ${m[1]} min)`;
  if ((m = s.match(/^prezzo già \+(\d+)%/))) return `il prezzo era già salito del ${m[1]}% rispetto al suo acquisto`;
  if ((m = s.match(/^controlli anti-truffa: (.*)$/))) return `il token non ha passato i controlli anti-truffa (${m[1]})`;
  if (/^esposizione su questo trader/.test(s)) return 'su questo trader ho già investito il massimo consentito';
  if (/^importo troppo piccolo/.test(s)) return 'l\'importo da copiare sarebbe troppo piccolo';
  if (/^esecuzione rifiutata/.test(s)) return 'il prezzo di esecuzione era troppo sfavorevole';
  if (/^SOL per commissioni/.test(s)) return 'mancano i SOL per le commissioni';
  return s;
}
function plainExit(reason) {
  const s = String(reason || ''); let m;
  if ((m = s.match(/^Stop-loss (-?[\d.]+)%/))) return `stop-loss: il prezzo è sceso del ${Math.abs(Number(m[1])).toFixed(0)}%`;
  if (/^Target finale/.test(s)) return 'obiettivo finale raggiunto';
  if (/^Trailing stop/.test(s)) return 'dopo la presa di profitto il prezzo è sceso dal massimo: incasso il resto';
  if (/^Token fermo/.test(s)) return 'il token è fermo da ore: libero il capitale';
  if (/^Il trader .* ha venduto/.test(s)) return 'il trader ha venduto, esco anche io';
  return s.replace(/ · \d+ pres[ae] parzial[ei]$/, '');
}
// $SIMBOLO (abcd…pump): molti token Pump.fun hanno lo stesso simbolo (copie dello stesso tema), l'indirizzo breve li distingue
// importo all'italiana per le notifiche: 0,05 SOL · 12,40 USDC
const itAmt = (x, base) => `${(+x || 0).toLocaleString('it-IT', { minimumFractionDigits: base === 'SOL' ? 2 : 2, maximumFractionDigits: base === 'SOL' ? 4 : 2 })} ${base || ''}`.trim();
// righe del diario che si accorpano (con conteggio) invece di accumularsi
const MERGE_KINDS = new Set(['notswap', 'seen-sell', 'stale']);
function mergeText(kind, text, n, extra = {}) {
  if (kind === 'notswap') return text.replace(/ ha fatto un'operazione/, ` ha fatto ${n} operazioni`).replace(/che non è una compravendita/, 'che non sono compravendite');
  if (kind === 'seen-sell') return text.replace(/ ha venduto (tutto|il \d+%) del token (\S+)/, ` ha venduto in ${n} volte il token $2`);
  if (kind === 'stale') return text.replace(/ho saltato \d+ operazion[ei]/, `ho saltato ${n} operazioni`);
  return text;
}
// prezzo «subito dopo» l'acquisto del trader sulla curva Pump.fun: dal saldo della curva dopo la sua transazione
// (SOL veri + 30 virtuali = riserva SOL virtuale x1; prezzo = x1² / k). null se la curva non è nella transazione.
function curvePostSol(tx, mint) {
  try {
    const keys = (tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || [];
    const pda = Curve.curvePda(mint); const i = keys.findIndex((k) => (typeof k === 'string' ? k : k.pubkey) === pda);
    const post = tx.meta && tx.meta.postBalances && tx.meta.postBalances[i];
    if (i < 0 || !(post > 0)) return null;
    const x1 = Math.max(0, post / 1e9 - 0.0015) + 30; // −0,0015 SOL di affitto dell'account
    return x1 > 30 && x1 < 130 ? x1 : null;
  } catch { return null; }
}
const tokLabel = (sym, mint) => { const s = String(sym || ''); const sh = mint ? shortAddr(mint) : ''; return !s || s === sh ? (sh || '?') : `$${s}${sh ? ` (${sh})` : ''}`; };
const fmtSol = (x) => (x >= 1 ? x.toFixed(2) : x >= 0.01 ? x.toFixed(3) : x.toPrecision(2)).replace('.', ',');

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
    for (const k of ['scores', 'missing', 'tstate']) if (!s.copy[k] || typeof s.copy[k] !== 'object') s.copy[k] = {};
    for (const k of ['skips', 'events', 'activity']) if (!Array.isArray(s.copy[k])) s.copy[k] = [];
    // contatori della dashboard (solo conteggi reali): transazioni dei trader lette, acquisti controllati, copie saltate.
    // Al primo avvio partono dal numero di copie e di motivi di salto già registrati (minimo certo), poi crescono a ogni lettura
    { const c = s.copy; if (!c.scan || typeof c.scan !== 'object') c.scan = { txs: 0, buys: Object.values(c.stats || {}).reduce((a, x) => a + (x.copied || 0), 0) + c.skips.length, skipped: c.skips.length, since: Date.now() }; }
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
    if (s.scan) s.scan.skipped = (s.scan.skipped || 0) + 1;
    this.e.log('COPY', `non copio ${it.symbol || ''} di ${it.user}: ${reason}`);
    this.act('skip', `Non ho copiato ${it.user}${extra.symbol ? ` su ${tokLabel(extra.symbol, it.mint)}` : ''}: ${plainReason(reason)}`, { wallet: f.wallet, symbol: extra.symbol || null, mint: it.mint || null });
    return null;
  }
  // «Cosa sta facendo adesso»: diario in parole semplici (ultimi 200, salvato nello stato)
  act(kind, text, extra = {}) {
    const { push, ...ex } = extra || {}; extra = ex;
    if (push) this.notify(push.kind || kind, push.title, push.body);
    const s = this.e.st.copy; if (!Array.isArray(s.activity)) s.activity = [];
    const t = Date.now();
    // righe «di contorno» ripetute (operazioni non-swap, vendite di token che non abbiamo, operazioni vecchie saltate):
    // se nelle ultime 40 righe e negli ultimi 30 min c'è già la stessa riga dello stesso trader (e token), la aggiorniamo
    // con il conteggio e la riportiamo in cima, invece di riempire il diario e far sparire gli avvenimenti veri
    if (MERGE_KINDS.has(kind) && extra.wallet) {
      const i = s.activity.slice(0, 40).findIndex((x) => x.kind === kind && x.wallet === extra.wallet && (kind !== 'seen-sell' || x.mint === extra.mint) && t - x.t < 30 * 60000);
      if (i >= 0) {
        const it = s.activity.splice(i, 1)[0]; it.n = (it.n || 1) + (extra.n || 1); it.t = t; it.text = mergeText(kind, text, it.n, extra); s.activity.unshift(it);
        this._tset(extra.wallet, { lastText: it.text, lastKind: kind, lastAt: t });
        return;
      }
    }
    s.activity.unshift({ t, kind, text, ...extra }); if (s.activity.length > 200) s.activity.length = 200;
    if (extra.wallet) this._tset(extra.wallet, { lastText: text, lastKind: kind, lastAt: t });
  }
  // firme già lette per wallet (in memoria, ultime 400): niente doppioni se il cursore punta a un blocco poi scartato
  _seen(wallet, sig, checkOnly = false) {
    const m = this.seenSigs || (this.seenSigs = new Map()); let s = m.get(wallet); if (!s) { s = new Set(); m.set(wallet, s); }
    if (checkOnly) return s.has(sig);
    s.add(sig); if (s.size > 400) s.delete(s.values().next().value); return true;
  }
  // notifica push (iPhone): il server la manda ai dispositivi iscritti, se quel tipo è acceso nelle preferenze
  notify(kind, title, body) {
    const mode = this.e.cfg.mode === 'REAL' ? 'REALE' : 'SIM';
    try { this.e.emit('notify', { kind, title: `GrokBot · ${title} (${mode})`, body }); } catch { /* nessun ascoltatore */ }
  }
  // RPC nella corsia prioritaria (controllo wallet e copie passano davanti al calcolo dei punteggi)
  get frpc() { return this.rpc && this.rpc.fast ? this.rpc.fast() : this.rpc; }
  // latenze misurate: «visto» = blocco del trader → lettura della sua transazione; «copia» = blocco del trader → nostra copia eseguita
  _lat(kind, sec) {
    if (!(sec >= 0) || sec > 3600) return;
    const s = this.e.st.copy; const L = s.latency && typeof s.latency === 'object' ? s.latency : (s.latency = {});
    const k = L[kind] || (L[kind] = { n: 0, recent: [] });
    k.n++; k.recent.unshift(+sec.toFixed(1)); if (k.recent.length > 30) k.recent.length = 30;
  }
  // media sulle ultime 30 misure
  latencyView() {
    const L = this.e.st.copy.latency || {};
    const v = (k) => { const x = L[k]; if (!x || !x.recent || !x.recent.length) return null; const r = x.recent; return { n: x.n, avgSec: +(r.reduce((a, b) => a + b, 0) / r.length).toFixed(1), lastSec: r[0], minSec: Math.min(...r), maxSec: Math.max(...r) }; };
    return { seen: v('seen'), copy: v('copy') };
  }

  // ---------- controllo dei wallet: un unico lavoratore in sequenza (niente copie in parallelo che si pestano i piedi)
  // Il websocket è la via principale: avvisa appena un wallet seguito ha una transazione e lo controlliamo subito.
  // Il controllo periodico è la rete di sicurezza: ogni «pollSec» (2-3 s) per i wallet che il websocket NON sta coprendo
  // (chiuso, non iscritto, muto), ogni 15 s per quelli coperti. Le chiamate sono distribuite (mai più di una ogni
  // pollSec/numero di wallet) e, se l'RPC risponde 429, l'intervallo raddoppia (fino a 8×) e poi torna giù piano.
  startPoller() {
    if (this.pollerOn) return; this.pollerOn = true; this.pollMult = this.pollMult || 1; this.lastPollAt = this.lastPollAt || {}; this.urgent = this.urgent || new Set();
    const loop = async () => {
      if (!this.pollerOn) return; let wait = 500;
      try { wait = await this._pollStep(Date.now()); } catch (err) { this.e.log('COPY', `controllo wallet: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
      if (!this.pollerOn) return;
      this.pollTimer = setTimeout(loop, Math.max(50, wait)); if (this.pollTimer.unref) this.pollTimer.unref();
    };
    this._wake = () => { if (!this.pollerOn || this.polling) return; clearTimeout(this.pollTimer); this.pollTimer = setTimeout(loop, 0); if (this.pollTimer.unref) this.pollTimer.unref(); };
    loop();
  }
  stopPoller() { this.pollerOn = false; clearTimeout(this.pollTimer); }
  wsCovers(wallet, now = Date.now()) {
    const w = this.ws; if (!w || w.readyState !== 1 || !this.wsSubs || !this.wsSubs.has(wallet)) return false;
    // il websocket ha «perso» una transazione di questo wallet (trovata dal controllo periodico senza avviso): per 15 min
    // non ci fidiamo e torniamo al controllo veloce
    if (this.wsMissAt && now - (this.wsMissAt[wallet] || 0) < 15 * 60000) return false;
    return !!this.wsAlive && now - this.wsAlive < 75000;
  }
  pollPlan(now = Date.now()) {
    // backoff sui 429 al massimo 4× (3 s → 12 s); i wallet coperti dal websocket si ricontrollano comunque ogni 8 s,
    // così anche se il websocket pubblico perde un avviso l'acquisto si vede entro ~10 s
    const fl = this.followed(); const fast = Math.max(2, this.rules().pollSec) * 1000 * Math.min(4, this.pollMult || 1);
    const covered = fl.filter((f) => this.wsCovers(f.wallet, now)).length;
    return { fastMs: fast, slowMs: Math.max(8000, fast), covered, total: fl.length, gapMs: Math.max(250, fast / Math.max(1, fl.length)), mult: this.pollMult || 1 };
  }
  async _pollStep(now) {
    this.urgent = this.urgent || new Set(); this.lastPollAt = this.lastPollAt || {};
    if (!this.canCopy(now)) { this.urgent.clear(); this.pausedSince = this.pausedSince || now; return 1000; }
    // primo giro dopo l'avvio del server o dopo una pausa: si riparte dalle firme di adesso (vedi _pollWallet)
    if (this.pausedSince !== null) {
      this.rebase = new Set(this.followed().map((x) => x.wallet)); this.pausedSince = null;
      if (Object.keys(this.e.st.copy.cursors || {}).length) this.act('resume', 'Riparto: da adesso copio solo le operazioni nuove dei trader; quelle fatte mentre ero in pausa o spento sono troppo vecchie per copiarle');
    }
    const fl = this.followed(); if (!fl.length) return 1000;
    const plan = this.pollPlan(now);
    const retry = this.retryAt || {};
    for (const [w, t] of Object.entries(retry)) if (t <= now) { this.urgent.add(w); delete retry[w]; }
    let f = null; let urgent = false;
    // 1) avvisi del websocket e transazioni da rileggere: subito
    for (const w of this.urgent) { this.urgent.delete(w); f = fl.find((x) => x.wallet === w); if (f) { urgent = true; break; } }
    // 2) altrimenti il wallet più «in ritardo», rispettando la distanza minima tra due controlli periodici
    if (!f) {
      if (now - (this.lastPeriodic || 0) < plan.gapMs) return Math.min(plan.gapMs - (now - (this.lastPeriodic || 0)), 1000);
      let best = null; let bestOver = -Infinity;
      for (const x of fl) {
        const every = this.wsCovers(x.wallet, now) ? plan.slowMs : plan.fastMs;
        const over = now - (this.lastPollAt[x.wallet] || 0) - every;
        if (over >= 0 && over > bestOver) { best = x; bestOver = over; }
      }
      if (!best) return 250;
      f = best; this.lastPeriodic = now;
    }
    this.lastPollAt[f.wallet] = now; this.polling = true;
    const r429 = this.rpc.r429hi != null ? this.rpc.r429hi : (this.rpc.r429 || 0); let ok = true; let seen = 0; const covered = this.wsCovers(f.wallet, now);
    try { seen = (await this._pollWallet(f, now)) || 0; this.lastCheck = Date.now(); }
    catch (err) { ok = false; this.e.log('COPY', `${shortAddr(f.wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
    finally { this.polling = false; }
    // 429 o errore: rallentiamo; 20 controlli puliti di fila: torniamo verso il ritmo normale
    if (!ok || (this.rpc.r429hi != null ? this.rpc.r429hi : (this.rpc.r429 || 0)) > r429) { this.pollMult = Math.min(4, (this.pollMult || 1) * 2); this.pollClean = 0; }
    else if ((this.pollMult || 1) > 1 && ++this.pollClean >= 20) { this.pollMult = Math.max(1, this.pollMult / 2); this.pollClean = 0; }
    // websocket «coperto» ma la transazione l'ha trovata il controllo periodico, senza avviso negli ultimi 90 s: è un buco
    if (seen && !urgent && covered && !(now - ((this.wsNotifAt || {})[f.wallet] || 0) < 90000)) this._wsMissed(f.wallet, now);
    if (!seen && this.lastCheck) this._quiet(this.lastCheck);
    return this.urgent.size ? 0 : 100;
  }
  _wsMissed(wallet, now = Date.now()) {
    this.wsMissAt = this.wsMissAt || {}; this.wsMissAt[wallet] = now;
    const ws = this.sources.ws || (this.sources.ws = {}); ws.missed = (ws.missed || 0) + 1; ws.lastMiss = now;
    // 3 buchi dalla connessione: riconnessione con iscrizioni nuove
    this.wsMissSinceOpen = (this.wsMissSinceOpen || 0) + 1;
    if (this.wsMissSinceOpen >= 3 && this.ws) { this.wsSwitch = (this.wsSwitch || 0) + 1; this.wsTry = 0; ws.lastErr = 'il websocket non avvisa: mi riconnetto'; try { this.ws.close(); } catch { /* */ } }
  }
  _tset(w, o) { const s = this.e.st.copy; if (!s.tstate || typeof s.tstate !== 'object') s.tstate = {}; s.tstate[w] = { ...(s.tstate[w] || {}), ...o }; }
  uname(f) { return (f && (f.username || shortAddr(f.wallet))) || '?'; }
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
    this.act('replace', `Ho sostituito ${this.uname(bad.f)} (${/^punteggio|fuori dalla classifica/.test(bad.why) ? bad.why : plainIssue(bad.why)}) con ${pick.username || shortAddr(pick.wallet)}, che oggi ha numeri migliori`, { wallet: pick.wallet });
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
    if (this.busy || (this.lastTick && now - this.lastTick < Math.max(2, this.rules().pollSec) * 1000 - 50)) return;
    this.busy = true; this.lastTick = now;
    try {
      if (!this.boardAt || now - this.boardAt > 8 * 60000) await this.refreshBoard();
      this._autoDrop(now);
      if (!this.canCopy(now) || this.pollerOn) return; // con il lavoratore attivo i wallet li controlla lui (ogni 2-3 s)
      let seen = 0;
      for (const f of this.followed()) {
        try { seen += (await this._pollWallet(f, now)) || 0; } catch (err) { this.e.log('COPY', `${shortAddr(f.wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
      }
      this.lastCheck = Date.now();
      if (!seen) this._quiet(this.lastCheck);
    } finally { this.busy = false; }
  }
  // nessuna transazione nuova: una riga ogni 10 minuti al massimo (non riempiamo il diario)
  _quiet(now) {
    const ts = this.e.st.copy.tstate || {};
    const lastTx = Math.max(0, ...this.followed().map((f) => (ts[f.wallet] && ts[f.wallet].lastTxAt) || 0));
    const since = Math.max(lastTx, this.startedAt || 0, this.lastQuietAt || 0);
    if (!since || now - since < 10 * 60000) return;
    this.lastQuietAt = now;
    const n = this.followed().length;
    this.act('quiet', `Nessuna operazione nuova ${n === 1 ? 'del trader' : `dei ${n} trader`} negli ultimi 10 minuti: continuo a controllare`);
  }
  canCopy(now = Date.now()) { return !!this.e.cfg.trading && !this.e.book.killed && this.whyIdle(now).level !== 'stop'; }
  // websocket: un avviso «il wallet X ha una transazione nuova» → controllo subito quel wallet (se libero), altrimenti al prossimo giro
  async pollNow(wallet) {
    const f = this.followed().find((x) => x.wallet === wallet); if (!f) return;
    if (this.pollerOn) { this.urgent.add(wallet); this._wake(); return; }
    if (this.busy || this.e.busy) { this.pending.add(wallet); return; }
    if (!this.canCopy()) return;
    this.busy = true;
    try { await this._pollWallet(f, Date.now()); this.lastCheck = Date.now(); } catch (err) { this.e.log('COPY', `${shortAddr(wallet)}: ${String(err.message || err).slice(0, 100)}`, 'warn'); }
    finally { this.busy = false; }
    if (this.pending.size) { const w = [...this.pending][0]; this.pending.delete(w); setTimeout(() => this.pollNow(w).catch(() => {}), 50); }
  }

  _autoDrop(now) {
    const r = this.rules(); const eq = Math.max(1e-9, this.e.equity());
    for (const f of [...this.followed()]) {
      const st = this.statsOf(f.wallet);
      if (st.pnl < 0 && (-st.pnl / eq) * 100 >= r.dropDrawdownPct) { this.unfollow(f.wallet, `drawdown delle nostre copie (${((-st.pnl / eq) * 100).toFixed(0)}% ≥ ${r.dropDrawdownPct}%)`); this.act('drop', `Ho smesso di seguire ${this.uname(f)}: le sue copie ci hanno fatto perdere troppo`); }
    }
  }

  // Nuove transazioni del wallet dopo il cursore (getSignaturesForAddress con «until»): una chiamata leggera per giro.
  async _pollWallet(f, now) {
    const cur = this.e.st.copy.cursors;
    // dopo una pausa o un riavvio non leggiamo lo storico accumulato (ore di operazioni vecchie, tutte troppo tarde da copiare):
    // ripartiamo dall'ultima firma di adesso. Eccezione: se abbiamo copie aperte di questo trader leggiamo le sue firme
    // (fino a 50) per non perdere una sua vendita, ma senza scrivere nel diario le operazioni vecchie.
    let rebased = false;
    if (this.rebase && this.rebase.has(f.wallet)) {
      this.rebase.delete(f.wallet);
      const open = this.e.book.positions.some((p) => p.copy && p.copy.wallet === f.wallet);
      if (!open && cur[f.wallet]) { delete cur[f.wallet]; rebased = true; }
    }
    const before = cur[f.wallet] || null;
    let sigs;
    try { sigs = await this.frpc.signatures(f.wallet, before ? { limit: 50, until: before } : { limit: 1 }); this._src('rpc', true); }
    catch (err) { this._src('rpc', false, err.message); throw err; }
    this._tset(f.wallet, { lastCheck: Date.now() });
    if (!sigs || !sigs.length) return 0;
    // la prima volta salva solo il cursore, senza copiare lo storico (evitiamo di inseguire trade già chiusi)
    if (!before) {
      cur[f.wallet] = sigs[0].signature; this._seen(f.wallet, sigs[0].signature);
      const st = this.e.st.copy.tstate && this.e.st.copy.tstate[f.wallet];
      if (!rebased && (!st || !st.watchedAt)) { this._tset(f.wallet, { watchedAt: Date.now() }); this.act('watch', `Inizio a osservare ${this.uname(f)}: da ora copio i suoi nuovi acquisti se passano i controlli`, { wallet: f.wallet }); }
      this.e.save(); return 0;
    }
    // dalla più vecchia alla più nuova; il cursore avanza solo sulle firme già lette, così una transazione appena confermata
    // ma non ancora leggibile (getTransaction → null) viene riletta al giro successivo invece di andare persa
    const list = sigs.slice().reverse();
    const r = this.rules(); const staleMs = (Math.max(120, r.maxLagSec || 120) + 60) * 1000; // oltre: troppo vecchia per copiarla
    const held = (mint) => this.e.book.positions.some((p) => p.copy && p.copy.wallet === f.wallet && p.mint === mint);
    let mine = 0; let stale = 0; let oldest = null;
    for (const s of list) {
      if (s.err || this._seen(f.wallet, s.signature, true)) { cur[f.wallet] = s.signature; continue; } // fallita o già letta (es. cursore su un blocco poi scartato)
      const age = s.blockTime ? Date.now() - s.blockTime * 1000 : 0;
      // firma vecchia e nessuna copia aperta di questo trader: non serve nemmeno leggerla (risparmiamo RPC)
      if (age > staleMs && !this.e.book.positions.some((p) => p.copy && p.copy.wallet === f.wallet)) { cur[f.wallet] = s.signature; this._seen(f.wallet, s.signature); stale++; oldest = oldest || s.blockTime * 1000; continue; }
      let tx; try { tx = await this.frpc.tx(s.signature); } catch { tx = undefined; }
      const young = s.blockTime ? age < 60000 : true;
      if (!tx && young) { this.retryAt = this.retryAt || {}; this.retryAt[f.wallet] = Date.now() + 1000; break; }
      cur[f.wallet] = s.signature; this._seen(f.wallet, s.signature);
      if (!tx || !signedBy(tx, f.wallet)) continue; // transazioni che citano soltanto il wallet: non sono sue operazioni
      mine++; if (this.e.st.copy.scan) this.e.st.copy.scan.txs++;
      const at = s.blockTime ? s.blockTime * 1000 : Date.now();
      this._tset(f.wallet, { lastTxAt: at });
      const sw = parseSwap(tx, f.wallet);
      // operazione vecchia (pausa, riavvio, RPC in ritardo): si gestisce solo la vendita di un token che abbiamo copiato
      if (age > staleMs) {
        if (sw && sw.side === 'SELL' && held(sw.mint)) { this.act('seen-sell', `${this.uname(f)} ha venduto il token ${shortAddr(sw.mint)} (${Math.round(age / 60000)} min fa): vendo anche io`, { wallet: f.wallet, mint: sw.mint, sig: s.signature }); await this._onLeaderSell(f, sw, now); }
        else { stale++; oldest = oldest || at; }
        continue;
      }
      if (sw && sw.side === 'BUY') sw.curvePostSol = curvePostSol(tx, sw.mint);
      if (!sw) { this.act('notswap', `${this.uname(f)} ha fatto un'operazione che non è una compravendita di token (per esempio un trasferimento): niente da copiare`, { wallet: f.wallet, sig: s.signature }); continue; }
      this._tset(f.wallet, { lastSwapAt: sw.t || at, lastSide: sw.side });
      if (sw.side === 'SELL') {
        const isHeld = held(sw.mint);
        const pct = Math.round((sw.sellPct != null ? sw.sellPct : 1) * 100);
        this.act(isHeld ? 'leader-sell' : 'seen-sell', `${this.uname(f)} ha venduto ${pct >= 90 ? 'tutto' : `il ${pct}%`} del token ${shortAddr(sw.mint)}${isHeld ? (this.rules().exitWhenLeaderExits ? ': vendo anche io la stessa parte' : '') : ' che non avevo copiato: niente da fare'}`, { wallet: f.wallet, mint: sw.mint, sig: s.signature });
        await this._onLeaderSell(f, sw, now);
      } else if (sw.side === 'BUY') {
        if (this.e.st.copy.scan) this.e.st.copy.scan.buys++;
        sw.seenAt = Date.now(); if (sw.t) this._lat('seen', (sw.seenAt - sw.t) / 1000);
        const amt = sw.solSpent > 0 ? `${fmtSol(sw.solSpent)} SOL` : sw.usdSpent > 0 ? `${sw.usdSpent.toFixed(2).replace('.', ',')} $` : null;
        this.act('seen-buy', `${this.uname(f)} ha comprato il token ${shortAddr(sw.mint)}${amt ? ` per ${amt}` : ''}: controllo se posso copiarlo`, { wallet: f.wallet, mint: sw.mint, sig: s.signature });
        await this._onLeaderBuy(f, sw, Date.now());
      }
    }
    if (stale) this.act('stale', `${this.uname(f)}: ho saltato ${stale} ${stale === 1 ? 'operazione vecchia' : 'operazioni vecchie'} (fino a ${Math.max(1, Math.round((Date.now() - oldest) / 60000))} min fa, ero in pausa o in ritardo): troppo tarde per copiarle, riparto dalle nuove`, { wallet: f.wallet, n: stale });
    if (mine) this.lastQuietAt = 0;
    this.e.save();
    return mine;
  }

  // il trader vende: usciamo nella stessa proporzione (vende il 40% → vendiamo il 40%; ≥ 90% → tutto)
  async _onLeaderSell(f, sw, now) {
    const r = this.rules(); if (!r.exitWhenLeaderExits) return;
    const pos = this.e.book.positions.filter((p) => p.copy && p.copy.wallet === f.wallet && p.mint === sw.mint);
    const pct = sw.sellPct != null ? sw.sellPct : 1;
    for (const p of pos) {
      try {
        if (pct >= 0.9) await this.e.closePosition(p, `Il trader ${f.username || shortAddr(f.wallet)} ha venduto`);
        else if (pct >= 0.05) { await this.e.sellPosition(p, pct, `Il trader ${f.username || shortAddr(f.wallet)} ha venduto il ${Math.round(pct * 100)}%`, null, 'cl'); this.act('leader-exit', `${this.uname(f)} ha venduto il ${Math.round(pct * 100)}% di $${p.symbol}: ho venduto anche io il ${Math.round(pct * 100)}% della copia`, { wallet: f.wallet, symbol: p.symbol }); }
      } catch (err) { this.e.log('COPY', `chiusura: ${err.message}`, 'warn'); }
    }
  }

  // Prezzo, liquidità ed età del token: DexScreener per i pool; per i token ancora sulla curva Pump.fun (DexScreener non dà
  // liquidità) leggiamo la curva on-chain: liquidità = SOL veri nella curva × prezzo SOL, prezzo = riserve virtuali.
  // DexScreener e la curva si leggono in parallelo (si guadagna un giro di rete); l'età della curva (fino a 3 pagine di firme)
  // si cerca solo se serve al filtro anti-sniper (opts.age).
  async market(mint, now = Date.now(), opts = {}) {
    let dex = null; let dexErr = null; let c = null; let curveErr = null;
    const curveP = Curve.readCurve(this.frpc, mint).then((x) => { c = x; }, (err) => { curveErr = err; });
    try { dex = await this.tokenMarket(mint); this._src('dexscreener', true); } catch (err) { dexErr = err; this._src('dexscreener', false, err.message); }
    const pooled = dex && dex.liqUsd != null && dex.dex !== 'pumpfun';
    if (pooled) { curveP.catch(() => {}); return { ...dex, venue: 'pool' }; }
    await curveP;
    if (curveErr) this._src('rpc', false, curveErr.message); else this._src('rpc', true);
    const solUsd = this.e.market && this.e.market.usd ? this.e.market.usd(SOL) : null;
    if (c && !c.complete && !c.standard) return { ...(dex || {}), venue: 'curve-odd', liqUsd: null };
    if (c && !c.complete && solUsd) {
      let ageMin = dex && dex.ageMin != null ? dex.ageMin : null;
      if (ageMin == null && opts.age !== false) { try { const a = await Curve.curveAgeMin(this.rpc, mint, now); ageMin = a == null ? null : typeof a === 'number' ? a : a.atLeast; } catch {} }
      return { venue: 'curve', liqUsd: c.realSol * solUsd, priceUsd: c.priceSol * solUsd, ageMin, symbol: (dex && dex.symbol) || null, name: (dex && dex.name) || null, curve: { realSol: +c.realSol.toFixed(3), vSol: +c.vSol.toFixed(3), progressPct: +Math.min(100, (c.realSol / 85) * 100).toFixed(0) }, dex: 'pumpfun' };
    }
    if (c && c.complete && !pooled) return { ...(dex || {}), venue: 'migrating' };
    if (dex) return { ...dex, venue: 'pool' };
    return { err: `DexScreener non risponde: ${String((dexErr && dexErr.message) || 'errore').slice(0, 60)}` };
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

    // dimensione decisa subito (dipende solo dal capitale), così la quote Jupiter parte insieme agli altri controlli
    const eq = e.equity(); const cash = e.cash();
    const already = b.positions.filter((p) => p.copy && p.copy.wallet === f.wallet).reduce((a, p) => a + p.costBase, 0);
    if (eq > 0 && already / eq * 100 >= r.maxExposurePerTraderPct) return this.skip(f, sw, `esposizione su questo trader già al massimo (${r.maxExposurePerTraderPct}%)`);
    const minTrade = cfg.baseCurrency === 'SOL' ? 0.01 : 2;
    // dimensione: % per copia, mai oltre il margine massimo per operazione (20%), l'esposizione per trader e la liquidità
    let size = Math.min(cash, eq * (r.copyPct / 100), eq * (Math.min(cfg.maxTradePct || 20, 20) / 100), eq * (r.maxExposurePerTraderPct / 100) - already);
    size = require('./util').round(size, e.base.decimals);
    if (!(size >= minTrade)) return this.skip(f, sw, `importo troppo piccolo (${size} < ${minTrade} ${cfg.baseCurrency})`);
    // in parallelo: mercato (DexScreener + curva Pump.fun), autorità mint/freeze (anti-«non si può vendere», in cache 30 min)
    // e quote Jupiter d'acquisto per questa dimensione
    const t0 = Date.now();
    const sfP = e.market.checkSafety(sw.mint, (x) => require('./chain').mintInfo(e.conn, x), { rug: false }).catch(() => null);
    const qP = jup.quote(e.base.mint, sw.mint, BigInt(Math.floor(size * 10 ** e.base.decimals)), r.maxSlippageBps).then((q) => ({ q, ts: Date.now() }), (err) => ({ err }));
    const [mk, sf] = await Promise.all([this.market(sw.mint, now, { age: r.sniperMinAgeMin > 0 }), sfP]);
    if (mk.err) return this.skip(f, sw, mk.err);
    const sym = mk.symbol || shortAddr(sw.mint);
    const minLiq = mk.venue === 'curve' ? r.minCurveLiqUsd : r.minLiqUsd;
    // liquidità non leggibile (curva non standard, token appena migrato, nessun pool): in SIM copiamo lo stesso, al prezzo della quote Jupiter;
    // in REALE no. Restano comunque la via di vendita (anti-honeypot), i controlli anti-truffa e l'impatto massimo.
    const unknownLiq = mk.venue === 'curve-odd' || mk.venue === 'migrating' || mk.liqUsd == null;
    if (unknownLiq && cfg.mode !== 'SIM') {
      if (mk.venue === 'curve-odd') return this.skip(f, sw, 'curva Pump.fun non standard (parametri o valuta diversi): non so calcolarne liquidità e prezzo', { symbol: sym });
      if (mk.venue === 'migrating') return this.skip(f, sw, 'token appena migrato dalla curva Pump.fun: il nuovo pool non è ancora su DexScreener', { symbol: sym });
    }
    if (!(unknownLiq && cfg.mode === 'SIM') && (mk.liqUsd == null || mk.liqUsd < minLiq)) return this.skip(f, sw, `liquidità ${mk.liqUsd == null ? 'sconosciuta' : Math.round(mk.liqUsd).toLocaleString('it-IT') + ' $'} < ${minLiq.toLocaleString('it-IT')} $${mk.venue === 'curve' ? ' (curva Pump.fun)' : ''}`, { symbol: sym });
    if (r.sniperMinAgeMin > 0 && mk.ageMin != null && mk.ageMin < r.sniperMinAgeMin) return this.skip(f, sw, `token nato da ${mk.ageMin.toFixed(0)} min (< ${r.sniperMinAgeMin}): sniper`, { symbol: sym });
    // inseguimento: prezzo attuale vs ingresso del trader (in $)
    const solUsd = e.market && e.market.usd ? e.market.usd(SOL) : null;
    const leaderUsd = sw.qty > 0 ? (((sw.solSpent || 0) * (solUsd || 0)) + (sw.usdSpent || 0)) / sw.qty : null;
    // riferimento per l'inseguimento: sulla curva Pump.fun il prezzo SUBITO DOPO il suo acquisto (il migliore che chiunque dopo
    // di lui poteva avere), non il suo prezzo medio: altrimenti il rincaro causato dal suo stesso acquisto (un acquisto da 4 SOL
    // a inizio curva alza il prezzo del ~13%) sembrava già «inseguimento» anche se dopo di lui il prezzo non si era mosso
    const postUsd = mk.venue === 'curve' && sw.curvePostSol && solUsd ? (sw.curvePostSol ** 2 / Curve.CURVE_K) * solUsd : null;
    const refUsd = postUsd && leaderUsd && postUsd >= leaderUsd * 0.98 ? postUsd : leaderUsd;
    const chase = refUsd && mk.priceUsd ? (mk.priceUsd / refUsd - 1) * 100 : null;
    if (chase != null && chase > r.maxChasePct) return this.skip(f, sw, `prezzo già +${chase.toFixed(0)}% sopra l'ingresso del trader (max ${r.maxChasePct}%)`, { symbol: sym });

    const bad = S.copyHoneypotRules(sf);
    if (bad.length) return this.skip(f, sw, `controlli anti-truffa: ${[...new Set(bad.map((x) => x.label))].join(', ')}`, { symbol: sym });

    const prevSlip = cfg.slippageBps; const prevImp = cfg.maxPriceImpactPct;
    cfg.slippageBps = r.maxSlippageBps; cfg.maxPriceImpactPct = r.maxPriceImpactPct;
    const px = mk.priceUsd || (e.market.usd && e.market.prices[sw.mint] ? e.market.usd(sw.mint) : null); // prezzo appena letto (pool o curva), non quello in cache
    let pxUse = px;
    if (!pxUse) { // prezzo non leggibile (curva non standard…): lo ricaviamo dalla quote Jupiter reale per questa dimensione
      try { const { q } = await qP; const out = Number(q.outAmount) / 10 ** ((sf && sf.decimals) || 6); const bu = e.market.usd ? e.market.usd(e.base.mint) || 1 : 1; if (out > 0) pxUse = (size * bu) / out; } catch {}
      if (!pxUse) { cfg.slippageBps = prevSlip; cfg.maxPriceImpactPct = prevImp; return this.skip(f, sw, 'nessuna quote Jupiter per questo token: non si può comprare né rivendere', { symbol: sym }); }
    }
    if (pxUse && e.market.prices) e.market.prices[sw.mint] = { usd: pxUse, ts: now };
    const best = { m: sw.mint, s: { symbol: sym, decimals: (sf && sf.decimals) || 6 }, a: { atrPct: 2, last: pxUse }, feat: ['copy'], side: 'LONG' };
    const n0 = b.positions.length;
    try {
      e.actx = { bot: 'copy' };
      // curva Pump.fun standard non completata: il programma ricompra sempre i token (via di vendita garantita, i blocchi
      // mint/freeze/Token-2022 sono già esclusi) → niente seconda quote Jupiter di vendita, che costerebbe ≥1,6 s di coda
      const pre = await qP;
      const pos = await e.enterSpot(best, size, eq, 1, false, { bot: 'copy', sym, fast: true, sellOk: mk.venue === 'curve', quote: pre && pre.q ? pre : null });
      const p = pos && pos.mint ? pos : (b.positions.length > n0 ? b.positions.find((q) => q.mint === sw.mint && !q.copy) : null);
      if (!p) return this.skip(f, sw, 'esecuzione rifiutata (quote Jupiter, impatto o via di vendita): vedi registro', { symbol: sym });
      p.slPct = r.slPct; p.tpPct = r.tpPct; p.trailPct = r.trailPct;
      p.copy = { wallet: f.wallet, username: f.username, sig: sw.sig, source: 'pumpfun', leaderUsd, chasePct: chase != null ? +chase.toFixed(1) : null, lagSec: Math.round(lag) };
      p.bot = 'copy';
      // latenza vera: dal blocco del trader alla nostra copia eseguita (lettura + controlli + quote)
      const done = Date.now(); const copyLag = sw.t ? (done - sw.t) / 1000 : lag; const workMs = done - t0;
      p.copy.lagSec = Math.round(copyLag); p.copy.workMs = workMs; if (sw.seenAt && sw.t) p.copy.seenSec = +((sw.seenAt - sw.t) / 1000).toFixed(1);
      if (sw.t) this._lat('copy', copyLag);
      const st = this.statsOf(f.wallet); st.copied++; st.lagSum = (st.lagSum || 0) + copyLag; this.e.st.copy.stats[f.wallet] = st;
      const lagTxt = sw.t ? `copiato dopo ${Math.round(copyLag)} s${sw.seenAt ? `: visto dopo ${Math.round((sw.seenAt - sw.t) / 1000)} s, controlli ed esecuzione ${(workMs / 1000).toFixed(1).replace('.', ',')} s` : ''}` : 'copiato';
      const pushBody = `Copiato ${f.username || shortAddr(f.wallet)}: ho comprato ${itAmt(p.costBase, cfg.baseCurrency)} di ${p.symbol && p.symbol !== shortAddr(p.mint) ? `$${p.symbol}` : shortAddr(p.mint)}${sw.t ? ` (dopo ${Math.round(copyLag)} s)` : ''}`;
      this.act('copy', `Ho copiato ${this.uname(f)}: ho comprato ${e.fmtBase(p.costBase)} di ${tokLabel(p.symbol, p.mint)}${mk.venue === 'curve' ? ' sulla curva Pump.fun' : ''} (${lagTxt}${chase != null ? `, prezzo ${chase >= 0 ? '+' : ''}${chase.toFixed(1).replace('.', ',')}% rispetto al suo` : ''})`, { wallet: f.wallet, symbol: p.symbol, push: { title: 'copia', body: pushBody } });
      this.event('copy', `copiato ${f.username || shortAddr(f.wallet)} su $${p.symbol} · ${e.fmtBase(p.costBase)} · ritardo ${Math.round(copyLag)} s${chase != null ? ` · prezzo ${chase >= 0 ? '+' : ''}${chase.toFixed(1)}% vs trader` : ''}`, { symbol: p.symbol });
      this.e.log('COPY', `copiato acquisto di ${f.username || shortAddr(f.wallet)} su $${p.symbol} · ${e.fmtBase(p.costBase)} · ritardo ${Math.round(copyLag)} s (lavoro ${workMs} ms)`);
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
    { const u = tr.copy.username || shortAddr(tr.copy.wallet); const kind = /^Il trader/.test(tr.reason || '') ? 'leader-exit' : /^Stop-loss/.test(tr.reason || '') ? 'stop' : 'close';
      const pnl = tr.pnl || 0; const pct = tr.pnlPct != null ? ` (${tr.pnlPct >= 0 ? '+' : '−'}${Math.abs(tr.pnlPct).toFixed(1).replace('.', ',')}%)` : '';
      const pushBody = `${kind === 'stop' ? 'Stop-loss' : 'Chiusa'} la copia di ${u} su $${tr.symbol}: ${plainExit(tr.reason)} · ${pnl >= 0 ? '+' : '−'}${itAmt(Math.abs(pnl), this.e.cfg.baseCurrency)}${pct}`;
      this.act(kind, `Ho chiuso la copia di ${u} su $${tr.symbol}: ${plainExit(tr.reason)} · ${pnl >= 0 ? 'guadagno' : 'perdita'} ${this.e.fmtBase(Math.abs(pnl))}`, { wallet: tr.copy.wallet, symbol: tr.symbol, pnl: tr.pnl, push: { kind: kind === 'stop' ? 'stop' : 'close', title: kind === 'stop' ? 'stop-loss' : 'copia chiusa', body: pushBody } }); }
    this.event('close', `chiusa $${tr.symbol} (${tr.copy.username || shortAddr(tr.copy.wallet)}) · ${tr.reason} · ${tr.pnl >= 0 ? '+' : ''}${this.e.fmtBase(tr.pnl || 0)}`, { symbol: tr.symbol, pnl: tr.pnl });
  }

  // ---- websocket (logsSubscribe «mentions») sul RPC pubblico: avvisa subito; se cade si torna al solo controllo periodico
  // websocket con battito: ogni 20 s una richiesta innocua (logsUnsubscribe di un id inesistente) a cui il server deve
  // rispondere; se per 45 s non arriva nulla lo chiudiamo e ci riconnettiamo (prima dopo 2 s, poi sempre più piano fino a 60 s).
  // A ogni riconnessione ci re-iscriviamo a tutti i wallet seguiti. Se il controllo periodico trova transazioni che il
  // websocket non ha segnalato, quel wallet torna al controllo veloce per 15 min; dopo 3 buchi ci riconnettiamo da capo.
  wsStart(url) {
    if (this.ws || process.env.NO_COPY_WS === '1') return;
    this.wsStopped = false;
    // solo api.mainnet-beta: il websocket gratuito di publicnode non accetta logsSubscribe (provato il 30/11/2026)
    const urls = ['wss://api.mainnet-beta.solana.com'];
    if (!url) url = urls[(Math.floor((this.wsTry || 0) / 2) + (this.wsSwitch || 0)) % urls.length];
    const WS = globalThis.WebSocket || (() => { try { return require('ws'); } catch { return null; } })();
    if (!WS) { this._src('ws', false, 'websocket non disponibile'); return; }
    this.wsUrl = url; this.wsTry = (this.wsTry || 0) + 1;
    let sock; try { sock = new WS(url); } catch (err) { this._src('ws', false, err.message); return this._wsRetry(); }
    this.ws = sock; this.wsSubs = new Map(); this.wsReq = new Map(); let id = 1;
    this.wsSend = (m) => { try { sock.send(JSON.stringify(m)); } catch { /* */ } };
    this.wsNextId = () => id++;
    const hb = new Set();
    sock.onopen = () => {
      this.wsTry = 0; this.wsAlive = Date.now(); this.wsOpens = (this.wsOpens || 0) + 1; this.wsMissSinceOpen = 0; this.wsMissAt = this.wsMissAt || {};
      this.sources.ws = { ...this.sources.ws, ok: true, lastOk: Date.now(), lastErr: null, url: url.replace(/^wss:\/\//, ''), reconnects: Math.max(0, this.wsOpens - 1) };
      this.wsSync();
      clearInterval(this.wsHb);
      this.wsHb = setInterval(() => {
        if (this.ws !== sock) return clearInterval(this.wsHb);
        if (Date.now() - (this.wsAlive || 0) > 45000) { this.sources.ws = { ...this.sources.ws, ok: false, lastErr: 'websocket muto: mi riconnetto' }; try { sock.close(); } catch { /* */ } return; }
        const hid = this.wsNextId(); hb.add(hid); if (hb.size > 10) hb.delete(hb.values().next().value);
        this.wsSend({ jsonrpc: '2.0', id: hid, method: 'logsUnsubscribe', params: [987654321] });
      }, 20000);
      if (this.wsHb.unref) this.wsHb.unref();
    };
    sock.onmessage = (m) => {
      let d; try { d = JSON.parse(typeof m.data === 'string' ? m.data : String(m.data)); } catch { return; }
      this.wsAlive = Date.now();
      if (d.id && hb.has(d.id)) { hb.delete(d.id); this.sources.ws.lastPong = this.wsAlive; return; }
      if (d.id && this.wsReq.has(d.id)) { const w = this.wsReq.get(d.id); this.wsReq.delete(d.id); if (d.result != null) this.wsSubs.set(w, d.result); this.sources.ws.subs = this.wsSubs.size; return; }
      if (d.method === 'logsNotification') {
        const sub = d.params && d.params.subscription; const v = d.params && d.params.result && d.params.result.value;
        const w = [...this.wsSubs.entries()].find((x) => x[1] === sub); if (!w || !v || v.err) return;
        this.sources.ws.lastOk = Date.now(); this.sources.ws.events = (this.sources.ws.events || 0) + 1; (this.wsNotifAt || (this.wsNotifAt = {}))[w[0]] = Date.now();
        setTimeout(() => this.pollNow(w[0]).catch(() => {}), 400); // la transazione dev'essere leggibile via RPC
      }
    };
    sock.onerror = () => { this._src('ws', false, 'errore websocket'); };
    sock.onclose = () => { if (this.ws !== sock) return; clearInterval(this.wsHb); this.ws = null; this.wsSubs = new Map(); this.wsReq = new Map(); this.wsAlive = 0; this.sources.ws = { ...this.sources.ws, ok: false, subs: 0, lastErr: 'websocket chiuso: riprovo' }; this._wsRetry(); };
  }
  _wsRetry() { if (this.wsStopped) return; clearTimeout(this.wsTimer); const ms = Math.min(60000, 1000 * 2 ** Math.min(6, this.wsTry || 1)); this.wsTimer = setTimeout(() => this.wsStart(), ms); if (this.wsTimer.unref) this.wsTimer.unref(); }
  wsSync() {
    const sock = this.ws; if (!sock || sock.readyState !== 1) return;
    const want = new Set(this.followed().map((f) => f.wallet));
    for (const [w, sub] of this.wsSubs) if (!want.has(w)) { this.wsSend({ jsonrpc: '2.0', id: this.wsNextId(), method: 'logsUnsubscribe', params: [sub] }); this.wsSubs.delete(w); }
    for (const w of want) if (!this.wsSubs.has(w) && ![...this.wsReq.values()].includes(w)) { const id = this.wsNextId(); this.wsReq.set(id, w); this.wsSend({ jsonrpc: '2.0', id, method: 'logsSubscribe', params: [{ mentions: [w] }, { commitment: 'confirmed' }] }); }
  }
  wsStop() { this.wsStopped = true; clearTimeout(this.wsTimer); clearInterval(this.wsHb); if (this.ws) try { this.ws.close(); } catch { /* */ } }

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
      scan: { ...(this.e.st.copy.scan || { txs: 0, buys: 0, skipped: 0 }) },
    };
  }

  // «Cosa sta facendo adesso»: una frase grande, il diario recente e una riga per trader
  activityView(now = Date.now(), n = 12) {
    const e = this.e; const cfg = e.cfg; const r = this.rules(); const act = this.e.st.copy.activity || []; const ts = this.e.st.copy.tstate || {};
    const fol = this.followed(); const open = e.book.positions.filter((p) => p.copy);
    const ago = (t) => { const m = Math.round((now - t) / 60000); return m < 1 ? 'meno di un minuto' : m === 1 ? '1 minuto' : m < 60 ? `${m} minuti` : `${Math.round(m / 60)} ore`; };
    let level = 'ok'; let text;
    const w = this.whyIdle(now);
    if (e.book.killed) { level = 'stop'; text = 'Mi sono fermato per sicurezza (kill switch): premi «Riarma» e poi «Avvia»'; }
    else if (!cfg.trading) { level = 'stop'; text = 'Sono in pausa: premi Avvia per iniziare'; }
    else if (w.level === 'stop') { level = 'stop'; text = `Sono fermo: ${w.text}`; }
    else if (!fol.length) { level = 'info'; text = 'Non sto seguendo nessun trader: apri la Classifica e premi «Segui»'; }
    else {
      const lastCopy = act.find((a) => a.kind === 'copy');
      const lastBuy = act.find((a) => a.kind === 'seen-buy');
      const startAt = this.startedAt || now;
      if (lastCopy && now - lastCopy.t < 5 * 60000) text = lastCopy.text;
      else {
        const quiet = lastBuy ? ago(lastBuy.t) : null;
        text = `Sto osservando ${fol.length} trader${open.length ? ` e tengo d'occhio ${open.length} ${open.length === 1 ? 'copia aperta' : 'copie aperte'}` : ''}, ${quiet ? `nessun acquisto nuovo negli ultimi ${quiet}` : now - startAt < 60000 ? 'ho appena iniziato' : `nessun acquisto nuovo da ${ago(startAt)}`}`;
      }
      if (w.level === 'info' || w.level === 'warn') level = w.level;
    }
    const traders = fol.map((f) => {
      const t = ts[f.wallet] || {}; const mine = open.filter((p) => p.copy.wallet === f.wallet);
      const sc = this.scoreOf(f.wallet); const iss = sc ? Sc.statsIssues(sc.stats, r).filter((x) => !/^inattivo/.test(x)) : [];
      let doing;
      if (!cfg.trading) doing = 'in pausa: non lo sto controllando';
      else if (iss.length) doing = `lo osservo ma non lo copio: ${plainIssue(iss[0])}`;
      else if (mine.length) doing = `ho ${mine.length === 1 ? `una copia aperta su $${mine[0].symbol}` : `${mine.length} copie aperte`}: esco quando esce lui o con stop e obiettivi`;
      else doing = 'lo osservo: copio il suo prossimo acquisto se passa i controlli';
      const last = Math.max(t.lastSwapAt || 0, t.lastTxAt || 0) || (sc && sc.stats && sc.stats.inactiveH != null && sc.at ? Math.round(sc.at - sc.stats.inactiveH * 3600e3) : null);
      return { wallet: f.wallet, user: this.uname(f), lastActivity: last, lastSide: t.lastSide || null, lastCheck: t.lastCheck || null, doing, last: t.lastText || null };
    });
    // ok = ha risposto; false = ha dato errore; null = non ancora usata (es. DexScreener si chiama solo quando un trader compra)
    const st = (k) => { const o = this.sources[k] || {}; return o.ok ? true : o.lastErr ? false : null; };
    const srcOk = { rpc: st('rpc'), dexscreener: st('dexscreener'), pumpfun: st('pumpfun'), ws: st('ws') };
    const plan = this.pollPlan(now);
    const poll = this.pollerOn ? (plan.covered >= plan.total && plan.total ? plan.slowMs / plan.total : plan.gapMs) : Math.max(2, r.pollSec) * 1000;
    return { now: { text, level }, items: act.slice(0, n), total: act.length, traders, lastCheck: this.lastCheck || null, nextCheck: cfg.trading && this.lastCheck ? this.lastCheck + poll : null, pollSec: Math.max(2, r.pollSec), sources: srcOk,
      latency: this.latencyView(), wsCovered: plan.covered, wsTotal: plan.total, pollFastSec: +(plan.fastMs / 1000).toFixed(1), slowed: plan.mult > 1 };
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
      activity: this.activityView(now),
    };
  }
}

module.exports = { plainReason, plainIssue, plainExit, Copy, RULES, rulesOf, eligible, mergeBoards, normEntry, parseSwap, fetchPumpBoard, tokenMarket, shortAddr, isAddr };
