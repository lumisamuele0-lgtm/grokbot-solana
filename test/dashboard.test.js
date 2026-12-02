'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Engine } = require('../src/engine'); const { Keystore } = require('../src/keystore');
const pub = path.join(__dirname, '..', 'public');

test('dashboard Grok Bot: schede, grafico, registro e controlli esistenti restano nell\'HTML', () => {
  const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8'); const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
  for (const id of ['gb', 'bal', 'balChip', 'gWin', 'winAmt', 'wrArc', 'gTabs', 'gPair', 'candle', 'gPos', 'eqChart', 'gCode', 'logBadge', 'logCnt', 'logBal', 'scanN', 'clockT', 'streakN', 'statusPill', 'runBtn', 'nowCard', 'pushCard', 'whyBox', 'homeFollowed', 'skipFeed', 'copyEvents', 'homePos', 'homeHist', 'killBox', 'entryBlock'])
    assert.ok(html.includes(`id="${id}"`), id + ' manca');
  for (const t of ['TRADING MODE', 'grok_bot.py', 'bot.wallet.balance', 'VINCITA MIGLIORE', 'WIN RATE', 'ANDAMENTO SALDO']) assert.ok(html.includes(t), t);
  for (const f of ['function renderGB', 'function gbDrawCandles', 'function gbDrawEq', 'function gbLog', 'ENTRY', 'check', 'skip:']) assert.ok(js.includes(f), f);
  for (const a of ['data-a="deposit"', 'data-a="withdraw"', 'data-a="phantom"', 'data-a="botwallet"', 'data-a="settings"', 'data-tab="set"', 'data-tab="board"', 'data-tab="pos"', 'data-tab="wallet"']) assert.ok(html.includes(a), a);
  assert.ok(!js.includes('Math.random'), 'nessun dato casuale/inventato nella dashboard');
});

test('dashboard: contatori reali (token controllati, saltate), serie di vittorie e vincita migliore nello stato', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbdash-'));
  const tr = (id, pnl, t) => ({ id, symbol: 'T' + id, mint: 'M' + id, pnl, pnlPct: pnl * 10, closedAt: t, openedAt: t - 1000, costBase: 1, copy: { wallet: 'W', username: 'bob' } });
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({
    books: { SIM: { cash: 100, startEquity: 100, dayStartEquity: 100, dayKey: '2026-01-01', positions: [], trades: [tr(3, 2, 3e12), tr(2, 5, 2e12), tr(1, -1, 1e12), tr(0, 9, 5e11)], wins: 3, losses: 1, feesBase: 0, equityHist: [], cooldown: {}, realizedPnl: 15, solReserve: 0.03, killed: false } },
    counters: { analyzed: 0, rejected: 0, approved: 0, agents: {}, rules: {} }, agents: {}, log: [], userWallet: null, withdrawAddress: null, deposits: [], realTxs: [],
    copy: { followed: [], cursors: {}, stats: { W: { copied: 4 } }, dropped: [], board: [], boardAt: 0, skips: [{ t: 1, wallet: 'W', user: 'bob', mint: 'X', symbol: 'X', reason: 'r' }], events: [], activity: [] },
  }));
  const e = new Engine({ dataDir: d, keystore: new Keystore(path.join(d, 'w.json')) });
  let s = e.snapshot();
  assert.strictEqual(s.pnlBox.winStreak, 2, 'due vittorie di fila');
  assert.strictEqual(s.pnlBox.best.symbol, 'T0'); assert.strictEqual(s.pnlBox.best.pnl, 9); assert.strictEqual(s.pnlBox.best.trader, 'bob');
  const sc = s.copy.dash.scan;
  assert.strictEqual(sc.skipped, 1); assert.strictEqual(sc.buys, 5, 'copie fatte + motivi di salto già registrati'); assert.strictEqual(sc.txs, 0);
  e.copy.skip({ wallet: 'W', username: 'bob' }, { mint: 'Y' }, 'liquidità bassa', { symbol: 'Y' });
  s = e.snapshot(); assert.strictEqual(s.copy.dash.scan.skipped, 2);
  e.stop && e.stop();
});
