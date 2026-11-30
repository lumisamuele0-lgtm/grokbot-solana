'use strict';
// PUNTEGGIO DEI TRADER: statistiche calcolate da noi sugli swap firmati dal wallet (RPC Solana gratuito),
// non copiate dalla classifica. Finestra: gli ultimi swap recenti (di solito qualche giorno), detta sempre in chiaro.
const { signedBy } = require('./rpc');
const DEX = 'https://api.dexscreener.com';
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const r1 = (x, d = 1) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(d));

// Da una lista di swap (BUY/SELL, valori in SOL) ricostruisce i trade chiusi: un trade = una posizione su un token,
// dal primo acquisto fino a quando il trader la azzera (o, a fine finestra, la parte già venduta).
// solUsd serve solo per gli swap pagati in stablecoin. tokenCreated: mint → ms di creazione della coppia (DexScreener).
function computeStats(swaps, { solUsd = null, tokenCreated = {}, sniperBuySec = 60, now = Date.now() } = {}) {
  const list = [...swaps].filter((x) => x && x.t).sort((a, b) => a.t - b.t);
  const pos = new Map(); const trades = []; const buys = []; const slotBuys = new Map();
  const solOf = (sol, usd) => (sol || 0) + (usd && solUsd ? usd / solUsd : 0);
  for (const s of list) {
    if (s.side === 'BUY') {
      const cost = solOf(s.solSpent, s.usdSpent); if (!(cost > 0)) continue;
      buys.push({ t: s.t, mint: s.mint, sol: cost, slot: s.slot });
      if (s.slot != null) { const k = `${s.slot}:${s.mint}`; slotBuys.set(k, (slotBuys.get(k) || 0) + 1); }
      const p = pos.get(s.mint) || { qty: 0, cost: 0, first: s.t, max: 0, pnl: 0, sold: false, out: 0 };
      if (p.qty <= 0) { p.first = s.t; }
      p.qty += s.qty; p.cost += cost; p.max = Math.max(p.max, p.qty); pos.set(s.mint, p);
    } else if (s.side === 'SELL') {
      const p = pos.get(s.mint); if (!p || p.qty <= 0) continue; // vendita di qualcosa comprato prima della finestra: non la contiamo
      const got = solOf(s.solGot, s.usdGot);
      const frac = Math.min(1, s.qty / p.qty); const costPart = p.cost * frac;
      p.pnl += got - costPart; p.out += got; p.qty -= Math.min(p.qty, s.qty); p.cost -= costPart; p.sold = true; p.lastSell = s.t; p.inv = (p.inv || 0) + costPart;
      if (p.qty <= p.max * 0.02) { trades.push({ mint: s.mint, pnl: p.pnl, cost: p.inv, holdMin: (s.t - p.first) / 60000, t: s.t, closed: true }); pos.delete(s.mint); }
    }
  }
  for (const [mint, p] of pos) if (p.sold && p.inv > 0) trades.push({ mint, pnl: p.pnl, cost: p.inv, holdMin: (p.lastSell - p.first) / 60000, t: p.lastSell, closed: false });
  const wins = trades.filter((x) => x.pnl > 0); const losses = trades.filter((x) => x.pnl <= 0);
  const grossW = wins.reduce((a, x) => a + x.pnl, 0); const grossL = -losses.reduce((a, x) => a + x.pnl, 0);
  const days = new Map(); for (const x of trades) days.set(dayOf(x.t), (days.get(dayOf(x.t)) || 0) + x.pnl);
  const dayVals = [...days.values()];
  // sniper = acquisto nei primi secondi di vita del token (primi blocchi); età negative (coppia creata dopo) non contano
  const aged = buys.filter((b) => tokenCreated[b.mint] && b.t >= tokenCreated[b.mint]);
  const snipes = aged.filter((b) => (b.t - tokenCreated[b.mint]) / 1000 < sniperBuySec);
  const bundled = buys.filter((b) => b.slot != null && slotBuys.get(`${b.slot}:${b.mint}`) >= 2);
  const first = list.length ? list[0].t : null; const last = list.length ? list[list.length - 1].t : null;
  return {
    swaps: list.length, buys: buys.length, sells: list.filter((x) => x.side === 'SELL').length,
    trades: trades.length, wins: wins.length, losses: losses.length,
    winRate: trades.length >= 3 ? r1((wins.length / trades.length) * 100) : null, // con meno di 3 trade chiusi non diamo un win rate
    pnlSol: r1(trades.reduce((a, x) => a + x.pnl, 0), 2),
    profitFactor: grossL > 0 ? r1(grossW / grossL, 2) : (grossW > 0 ? 99 : null),
    avgHoldMin: trades.length ? r1(trades.reduce((a, x) => a + x.holdMin, 0) / trades.length) : null,
    medianHoldMin: r1(median(trades.map((x) => x.holdMin))),
    medianBuySol: r1(median(buys.map((b) => b.sol)), 3),
    top1Pct: grossW > 0 ? r1((Math.max(...wins.map((x) => x.pnl)) / grossW) * 100) : null, // % dell'utile che viene dal trade migliore
    activeDays: days.size, greenDays: dayVals.filter((v) => v > 0).length,
    greenDaysPct: days.size ? r1((dayVals.filter((v) => v > 0).length / days.size) * 100) : null,
    sniperPct: aged.length >= 3 ? r1((snipes.length / aged.length) * 100) : null,
    bundlePct: buys.length >= 3 ? r1((bundled.length / buys.length) * 100) : null,
    windowH: first ? r1((last - first) / 3600000) : null, lastSwapAt: last, firstSwapAt: first,
    inactiveH: last ? r1((now - last) / 3600000) : null,
  };
}

// Punteggio 0–100 (più alto = migliore) dalle statistiche calcolate; null se i dati non bastano.
// Pesi: win rate 30, profit factor 25, giorni in utile 15, utile non concentrato in un solo colpo 20, attività 10; penalità sniper/bundle/inattività.
function scoreOf(st, rules = {}) {
  if (!st || st.trades < 3 || st.winRate == null) return null;
  const pf = st.profitFactor == null ? 0 : Math.min(3, st.profitFactor) / 3;
  const spread = st.top1Pct == null ? 0 : Math.max(0, 1 - st.top1Pct / 100);
  const green = st.greenDaysPct == null ? 0.5 : st.greenDaysPct / 100;
  const act = Math.min(1, st.trades / 20);
  let s = 30 * (st.winRate / 100) + 25 * pf + 15 * green + 20 * spread + 10 * act;
  if (st.pnlSol != null && st.pnlSol <= 0) s -= 15;
  if (st.sniperPct != null && st.sniperPct > (rules.maxSniperPct ?? 40)) s -= 20;
  if (st.bundlePct != null && st.bundlePct > 40) s -= 10;
  if (st.medianHoldMin != null && st.medianHoldMin < 3) s -= 10; // molto veloce: con qualche secondo di ritardo la copia rende meno
  if (st.inactiveH != null && st.inactiveH > (rules.maxInactiveH ?? 48)) s -= 25;
  return Math.max(0, Math.min(100, Math.round(s)));
}

// Problemi che escludono un trader (in italiano), dalle statistiche calcolate
function statsIssues(st, rules) {
  const out = [];
  if (!st) return out;
  if (st.swaps === 0) { out.push('inattivo: nessuno swap firmato di recente'); return out; }
  if (st.inactiveH != null && st.inactiveH > rules.maxInactiveH) out.push(`inattivo da ${Math.round(st.inactiveH)} h`);
  if (st.winRate != null && st.winRate < rules.minWinRate) out.push(`win rate ${st.winRate}% < ${rules.minWinRate}% (calcolato da noi)`);
  if (st.top1Pct != null && st.wins >= 2 && st.top1Pct > rules.maxTop1Pct) out.push(`${st.top1Pct}% dell'utile da un solo trade (colpo fortunato)`);
  if (st.wins === 1 && st.trades >= 3) out.push('utile da un solo trade vincente (colpo fortunato)');
  if (rules.excludeSnipers && st.sniperPct != null && st.sniperPct > rules.maxSniperPct) out.push(`sniper: ${st.sniperPct}% degli acquisti nei primi ${rules.sniperBuySec} s di vita del token`);
  if (st.medianHoldMin != null && st.trades >= 3 && st.medianHoldMin < (rules.minHoldMin ?? 1)) out.push(`troppo veloce da copiare: tiene i token ~${st.medianHoldMin < 1 ? Math.round(st.medianHoldMin * 60) + ' s' : st.medianHoldMin + ' min'} (bot)`);
  if (st.bundlePct != null && st.bundlePct > 60) out.push(`bundle: ${st.bundlePct}% degli acquisti più volte nello stesso blocco`);
  if (st.pnlSol != null && st.trades >= 5 && st.pnlSol <= 0) out.push(`in perdita nella finestra recente (${st.pnlSol} SOL)`);
  return out;
}

// età delle coppie su DexScreener, fino a 30 token per chiamata
async function tokenCreatedMap(mints, fetchJson) {
  const out = {}; const list = [...new Set(mints)].slice(0, 90);
  for (let i = 0; i < list.length; i += 30) {
    const d = await fetchJson(`${DEX}/tokens/v1/solana/${list.slice(i, i + 30).join(',')}`, { timeout: 10000, retries: 1 });
    for (const p of Array.isArray(d) ? d : []) { const m = p.baseToken && p.baseToken.address; const c = Number(p.pairCreatedAt); if (m && c && (!out[m] || c < out[m])) out[m] = c; }
  }
  return out;
}

// Legge gli swap firmati dal wallet: fino a maxSigs firme (una chiamata ogni 1000) e maxTx transazioni lette.
async function walletSwaps(rpc, wallet, parseSwap, { maxSigs = 3000, maxTx = 600, wantSwaps = 120, maxDays = 14 } = {}) {
  // firme in pagine da 1000 (le transazioni fallite, spesso spam, si scartano senza leggerle)
  const sigs = []; let before;
  while (sigs.length < maxSigs) {
    const page = (await rpc.signatures(wallet, { limit: 1000, before })) || [];
    sigs.push(...page); if (page.length < 1000) break; before = page[page.length - 1].signature;
    if (page[page.length - 1].blockTime && Date.now() / 1000 - page[page.length - 1].blockTime > maxDays * 86400) break;
    if (page.filter((s) => !s.err).length > maxTx) break;
  }
  const okSigs = sigs.filter((s) => !s.err);
  const swaps = []; let read = 0, signed = 0;
  for (const s of okSigs) {
    if (read >= maxTx || swaps.length >= wantSwaps) break;
    let tx; try { tx = await rpc.tx(s.signature); } catch { continue; } read++;
    if (!tx || !signedBy(tx, wallet)) continue; signed++;
    const sw = parseSwap(tx, wallet); if (sw) { sw.slot = tx.slot; swaps.push(sw); }
  }
  return { swaps, sigs: sigs.length, failedSigs: sigs.length - okSigs.length, read, signed, newest: sigs[0] ? sigs[0].signature : null };
}

module.exports = { computeStats, scoreOf, statsIssues, tokenCreatedMap, walletSwaps, median };
