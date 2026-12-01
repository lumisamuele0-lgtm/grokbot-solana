'use strict';
// Curva di vendita («bonding curve») di Pump.fun letta direttamente on-chain via RPC gratuito.
// I token appena lanciati su Pump.fun non sono ancora in un pool (DexScreener non dà liquidità):
// il prezzo e i SOL veri dentro la curva si leggono dall'account della curva (PDA ["bonding-curve", mint]).
// Layout (Anchor): 8 discriminatore · virtual_token_reserves u64 · virtual_sol_reserves u64 · real_token_reserves u64 ·
// real_sol_reserves u64 · token_total_supply u64 · complete bool (true = migrato su PumpSwap/Raydium).
const { PublicKey } = require('@solana/web3.js');

const PUMP_PROGRAM = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const TOKEN_DECIMALS = 6; // tutti i token Pump.fun
const FEE = 0.0125; // commissione Pump.fun sulla curva: 0,95% protocollo + 0,30% creatore (arrotondato per eccesso: simulazione prudente)
const pdaCache = new Map();
// curva standard: k = riserva SOL virtuale × riserva token virtuale = 30 SOL × 1 073 000 000 token (costante per tutta la curva)
const CURVE_K = 30 * 1073000000;

function curvePda(mint) {
  if (pdaCache.has(mint)) return pdaCache.get(mint);
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from('bonding-curve'), new PublicKey(mint).toBuffer()], PUMP_PROGRAM);
  const s = pda.toBase58(); if (pdaCache.size > 2000) pdaCache.clear(); pdaCache.set(mint, s); return s;
}

function decodeCurve(buf) {
  if (!buf || buf.length < 49) return null;
  const u = (o) => Number(buf.readBigUInt64LE(o));
  const vTok = u(8) / 10 ** TOKEN_DECIMALS, vSol = u(16) / 1e9, realTok = u(24) / 10 ** TOKEN_DECIMALS, realSol = u(32) / 1e9;
  // curva standard: riserve virtuali = vere + 30 SOL e + 279,9 M token. Le varianti (altre valute, parametri diversi) non le interpretiamo.
  const standard = Math.abs(vSol - realSol - 30) < 0.5 && Math.abs(vTok - realTok - 279.9e6) < 1e6;
  return { vTok, vSol, realTok, realSol, supply: u(40) / 10 ** TOKEN_DECIMALS, complete: buf[48] === 1, standard, priceSol: vTok > 0 ? vSol / vTok : null };
}

// legge la curva; null se il token non è di Pump.fun
async function readCurve(rpc, mint) {
  const r = await rpc.account(curvePda(mint));
  const v = r && r.value; if (!v || !v.data) return null;
  if (v.owner && v.owner !== PUMP_PROGRAM.toBase58()) return null;
  return decodeCurve(Buffer.from(Array.isArray(v.data) ? v.data[0] : v.data, 'base64'));
}

// acquisto sulla curva a prodotto costante: quanti token per solIn (commissione tolta prima), e impatto sul prezzo
function curveBuyQuote(c, solIn, fee = FEE) {
  const net = solIn * (1 - fee); const k = c.vSol * c.vTok;
  const out = Math.min(c.realTok, c.vTok - k / (c.vSol + net));
  const avg = out > 0 ? solIn / out : null; // prezzo medio pagato (commissione inclusa)
  return { tokensOut: out, avgPriceSol: avg, impactPct: avg && c.priceSol ? (avg / c.priceSol - 1) * 100 : null };
}
function curveSellQuote(c, tokIn, fee = FEE) {
  const k = c.vSol * c.vTok; const solOut = Math.min(c.realSol, c.vSol - k / (c.vTok + tokIn)) * (1 - fee);
  return { solOut, impactPct: c.priceSol && tokIn > 0 ? (1 - solOut / (tokIn * c.priceSol)) * 100 : null };
}

// età della curva: firma più vecchia dell'account (fino a 3 pagine da 1000); null se non si arriva all'inizio
async function curveAgeMin(rpc, mint, now = Date.now(), maxPages = 3) {
  let before; let oldest = null;
  for (let i = 0; i < maxPages; i++) {
    const page = (await rpc.signatures(curvePda(mint), before ? { limit: 1000, before } : { limit: 1000 })) || [];
    if (!page.length) break;
    oldest = page[page.length - 1];
    if (page.length < 1000) return oldest.blockTime ? (now - oldest.blockTime * 1000) / 60000 : null;
    before = oldest.signature;
  }
  return oldest && oldest.blockTime ? { atLeast: (now - oldest.blockTime * 1000) / 60000 } : null;
}

module.exports = { PUMP_PROGRAM: PUMP_PROGRAM.toBase58(), FEE, CURVE_K, curvePda, decodeCurve, readCurve, curveBuyQuote, curveSellQuote, curveAgeMin };
