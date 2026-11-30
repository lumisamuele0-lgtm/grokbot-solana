'use strict';
// Analisi con dati veri: liquidità ed età dei token comprati dai trader seguiti al momento dell'acquisto.
// Uso (dalla cartella del progetto): node tools/copy-replay/curve-audit.js <wallet> [<wallet>...]
// Curva Pump.fun: SOL veri nella curva = saldo dell'account della curva nella transazione del trader (meno l'affitto).
const { ReadRpc, signedBy } = require('../../src/rpc');
const { parseSwap } = require('../../src/copy');
const C = require('../../src/pumpcurve');
const Sc = require('../../src/scorer');
const PUMPSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };
(async () => {
  const rpc = new ReadRpc({ minGapMs: 40 });
  const solUsd = await fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112').then((r) => r.json()).then((j) => j.So11111111111111111111111111111111111111112.usdPrice).catch(() => null);
  console.log('SOL $', solUsd);
  const out = {};
  for (const w of process.argv.slice(2)) {
    const sigs = ((await rpc.signatures(w, { limit: 1000 })) || []).filter((s) => !s.err);
    const buys = [];
    for (const s of sigs) {
      if (buys.length >= 40) break;
      let tx; try { tx = await rpc.tx(s.signature); } catch { continue; }
      if (!tx || !signedBy(tx, w)) continue;
      const sw = parseSwap(tx, w); if (!sw || sw.side !== 'BUY') continue;
      const keys = tx.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey));
      const bi = keys.indexOf(C.curvePda(sw.mint));
      const amm = keys.includes(PUMPSWAP);
      let realSol = null; if (bi >= 0 && !amm) realSol = Math.max(0, (tx.meta.postBalances[bi] - 2.4e6) / 1e9);
      buys.push({ sig: s.signature, t: sw.t, mint: sw.mint, sol: sw.solSpent, venue: bi >= 0 && !amm ? 'curva' : amm ? 'pumpswap' : 'altro', realSol });
    }
    // curve non standard (altra valuta o parametri): il saldo SOL dell'account non è la liquidità
    for (const b of buys.filter((x) => x.venue === 'curva')) { try { const c = await C.readCurve(rpc, b.mint); if (c && !c.standard) { b.venue = 'curva-non-standard'; b.realSol = null; } } catch {} }
    const created = await Sc.tokenCreatedMap([...new Set(buys.map((b) => b.mint))], require('../../src/util').fetchJson).catch((e) => { console.log('età:', e.message); return {}; });
    for (const b of buys) { const c = created[b.mint]; b.ageMin = c ? (b.t - c) / 60000 : null; }
    // pool già migrati: liquidità attuale da DexScreener (approssimazione)
    const amm = buys.filter((b) => b.venue !== 'curva' && b.venue !== 'curva-non-standard');
    for (const b of amm) { try { const d = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${b.mint}`).then((r) => r.json()); const p = (d.pairs || []).filter((x) => x.chainId === 'solana').sort((x, y) => ((y.liquidity || {}).usd || 0) - ((x.liquidity || {}).usd || 0))[0]; b.liqUsd = p && p.liquidity ? p.liquidity.usd : null; b.dex = p && p.dexId; } catch {} }
    const curve = buys.filter((b) => b.venue === 'curva');
    const realUsd = curve.map((b) => b.realSol * solUsd); const virtUsd = curve.map((b) => (b.realSol + 30) * solUsd);
    const ages = buys.filter((b) => b.ageMin != null && b.ageMin >= 0);
    const res = {
      buys: buys.length, curva: curve.length, curvaNonStandard: buys.filter((b) => b.venue === 'curva-non-standard').length, migrati: amm.length,
      curvaSolVeri: { p25: q(curve.map((b) => b.realSol), 0.25), mediana: q(curve.map((b) => b.realSol), 0.5), p75: q(curve.map((b) => b.realSol), 0.75) },
      curvaUsdVeri: { p25: q(realUsd, 0.25), mediana: q(realUsd, 0.5), p75: q(realUsd, 0.75) },
      passaUsdVeri: Object.fromEntries([3000, 5000, 8000, 10000].map((k) => [k, realUsd.filter((x) => x >= k).length])),
      passaUsdVirtuali: Object.fromEntries([3000, 5000, 8000, 10000].map((k) => [k, virtUsd.filter((x) => x >= k).length])),
      migratiLiq: amm.map((b) => [b.dex, b.liqUsd && Math.round(b.liqUsd)]),
      etaNota: ages.length, sotto15min: ages.filter((b) => b.ageMin < 15).length, sotto1min: ages.filter((b) => b.ageMin < 1).length, etaMediana: q(ages.map((b) => b.ageMin), 0.5),
      finestra: buys.length ? `${new Date(buys[buys.length - 1].t).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })} → ${new Date(buys[0].t).toLocaleString('it-IT', { timeZone: 'Europe/Rome' })}` : null,
      esempi: buys.slice(0, 3).map((b) => ({ sig: b.sig, mint: b.mint, venue: b.venue, sol: b.sol, realSol: b.realSol, ageMin: b.ageMin && +b.ageMin.toFixed(1) })),
    };
    // decisione con le regole predefinite (liquidità e età; ritardo e rincorsa dipendono dal momento della copia)
    const R = require('../../src/copy').RULES; const dec = {};
    for (const b of buys) {
      let why;
      if (b.venue === 'curva-non-standard') why = null; // liquidità non leggibile: in SIM si copia lo stesso (prezzo dalla quote Jupiter)
      else if (b.venue === 'curva') why = b.realSol * solUsd < R.minCurveLiqUsd ? `curva sotto ${R.minCurveLiqUsd} $` : null;
      else why = b.liqUsd == null ? 'liquidità sconosciuta' : b.liqUsd < R.minLiqUsd ? `pool sotto ${R.minLiqUsd} $` : null;
      if (!why && b.ageMin != null && b.ageMin >= 0 && b.ageMin < R.sniperMinAgeMin) why = `token più giovane di ${R.sniperMinAgeMin} min`;
      const k = why || 'COPIABILE'; dec[k] = (dec[k] || 0) + 1;
      const lowLiq = b.venue === 'curva' ? b.realSol * solUsd < R.minCurveLiqUsd : (b.liqUsd || 0) < R.minLiqUsd;
      const k2 = 'senza filtro età: ' + (b.venue === 'curva-non-standard' ? 'curva non standard' : lowLiq ? 'liquidità' : 'COPIABILE'); dec[k2] = (dec[k2] || 0) + 1;
    }
    res.decisioni = dec;
    out[w] = res; console.log(w.slice(0, 6), JSON.stringify(res, null, 1));
  }
})();
