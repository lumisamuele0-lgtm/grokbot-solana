'use strict';
// RIPRODUZIONE LOCALE di una copia vera (SIMULAZIONE, soldi finti): prende l'acquisto firmato più recente di un trader
// della classifica, poi passa per lo stesso percorso del bot (DexScreener, controlli anti-truffa, quote Jupiter reali, uscita
// quando il trader vende). Nessuna chiave, nessun ordine reale. Uso: node tools/copy-replay/replay.js [wallet...]
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Engine } = require('../../src/engine'); const { Keystore } = require('../../src/keystore');
const { ReadRpc, signedBy } = require('../../src/rpc'); const { parseSwap, fetchPumpBoard, mergeBoards, RULES } = require('../../src/copy');
const { SOL, USDC } = require('../../src/tokens');

(async () => {
  const rpc = new ReadRpc({ minGapMs: 60 });
  let wallets = process.argv.slice(2);
  if (!wallets.length) { const [w, m] = await Promise.all([fetchPumpBoard('weekly', 50), fetchPumpBoard('monthly', 50)]); wallets = mergeBoards(w, m, RULES).map((t) => t.wallet); }
  let found = null;
  for (const W of wallets) {
    const sigs = (await rpc.signatures(W, { limit: 300 })).filter((s) => !s.err);
    for (const s of sigs.slice(0, 150)) {
      let tx; try { tx = await rpc.tx(s.signature); } catch { continue; }
      if (!tx || !signedBy(tx, W)) continue;
      const sw = parseSwap(tx, W); if (sw && sw.side === 'BUY') { found = { W, sw }; break; }
    }
    if (found) break; console.log(`${W.slice(0, 6)}…: nessun acquisto firmato recente`);
  }
  if (!found) { console.log('Nessun acquisto da riprodurre.'); process.exit(1); }
  const { W, sw } = found;
  console.log(`Acquisto vero: ${W.slice(0, 6)}… ha comprato ${sw.mint} il ${new Date(sw.t).toISOString()} · ${sw.solSpent.toFixed(4)} SOL · tx ${sw.sig}`);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbreplay-'));
  fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ budget: Number(process.env.BUDGET || 100), baseCurrency: 'USDC', mode: 'SIM' }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  e.refreshBalances = async () => {};
  { const ag = e.agent.bind(e); e.agent = (who, msg, ...r) => { if (/RISCHIO|ESECUZIONE|VERIFICA/.test(who) && !/^spot 1x/.test(msg)) console.log(`  [${who}] ${msg}`); return ag(who, msg, ...r); }; }
  await e.market.refreshPrices([SOL, USDC, sw.mint]); e.lastPriceOk = Date.now(); e.cfg.trading = true;
  const f = e.copy.follow(W) && e.copy.followed()[0];
  const now = Date.now(); const replay = { ...sw, t: now }; // ritardo azzerato solo per la prova: il resto (prezzo, liquidità, sicurezza, quote) è reale
  const run = async (label) => { const p = await e.copy._onLeaderBuy(f, replay, now); console.log(`${label}: ${p ? `COPIATO $${p.symbol} · ${p.costBase.toFixed(2)} USDC · prezzo ${p.copy.chasePct}% vs trader · stop ${p.slPct}% · parziale a +${e.copy.rules().partialPct}%` : `non copiato → ${e.st.copy.skips[0] && e.st.copy.skips[0].reason}`}`); return p; };
  console.log('Mercato (DexScreener o curva Pump.fun on-chain):', JSON.stringify(await e.copy.market(sw.mint)));
  let p = await run('Regole predefinite');
  if (!p && /sopra l'ingresso|liquidità|nato da/.test((e.st.copy.skips[0] || {}).reason || '')) {
    e.cfg.maxChasePct = 100; e.cfg.minLiqUsd = 1000; e.cfg.minCurveLiqUsd = 100; e.cfg.excludeSnipers = false; e.cfg.slPct = 60;
    p = await run('Prova del percorso di esecuzione (filtri prezzo/liquidità allentati solo qui)');
  }
  if (p) {
    await e.market.refreshPrices([sw.mint]); e.lastPriceOk = Date.now();
    console.log(`Prezzo per il monitor (stop/uscite): ${e.market.prices[sw.mint] ? e.market.prices[sw.mint].usd : 'non disponibile'} $ · ingresso ${p.entryPrice} $`);
    await e.copy._onLeaderSell(f, { side: 'SELL', mint: sw.mint, sellPct: 0.5 }, Date.now());
    console.log(`Il trader vende il 50% → resta ${(p.qty).toFixed(2)} token${e.book.positions.length ? '' : ' (posizione chiusa)'}`);
    await e.copy._onLeaderSell(f, { side: 'SELL', mint: sw.mint, sellPct: 1 }, Date.now());
    const tr = e.book.trades[0]; console.log(tr ? `Chiusa: ${tr.reason} · PnL ${tr.pnl.toFixed(3)} USDC (quote Jupiter reali, simulato)` : 'non chiusa');
  }
  console.log('Diario («Cosa sta facendo adesso»):'); (e.st.copy.activity || []).slice().reverse().forEach((a) => console.log('  ·', a.kind, a.text));
  console.log('Fonti:', JSON.stringify(Object.fromEntries(Object.entries(e.copy.view().sources).map(([k, v]) => [k, v.ok]))));
  e.stop(); process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
