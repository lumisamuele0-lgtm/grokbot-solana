'use strict';
// RPC Solana in sola lettura per il copytrading: JSON-RPC semplice (supporta le transazioni versione 0 e 1),
// più endpoint gratuiti in ordine, ritmo limitato e pausa automatica sugli errori 429. Nessuna chiave.
const DEFAULT_ENDPOINTS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ReadRpc {
  constructor({ endpoints, minGapMs = 60, timeoutMs = 12000, fetchFn } = {}) {
    this.endpoints = [...new Set((endpoints || DEFAULT_ENDPOINTS).filter((u) => /^https:\/\//.test(u || '')))];
    this.minGapMs = minGapMs; this.timeoutMs = timeoutMs; this.fetch = fetchFn || ((...a) => fetch(...a));
    this.last = 0; this.backoff = {}; this.calls = 0; this.errors = 0; this.lastOk = null; this.lastErr = null; this.queue = Promise.resolve();
  }
  // le chiamate passano in fila, con almeno minGapMs tra una e l'altra (limiti dei piani gratuiti)
  call(method, params) {
    const run = async () => {
      const wait = this.last + this.minGapMs - Date.now(); if (wait > 0) await sleep(wait);
      this.last = Date.now();
      return this._call(method, params);
    };
    const p = this.queue.then(run, run); this.queue = p.catch(() => {}); return p;
  }
  async _call(method, params) {
    let lastErr = null;
    for (const url of this.endpoints) {
      if ((this.backoff[url] || 0) > Date.now()) continue;
      try {
        this.calls++;
        const r = await this.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(this.timeoutMs) });
        if (r.status === 429) { this.backoff[url] = Date.now() + 10000; lastErr = new Error(`429 da ${host(url)}`); continue; }
        if (!r.ok) { lastErr = new Error(`HTTP ${r.status} da ${host(url)}`); continue; }
        const j = await r.json();
        if (j.error) { lastErr = new Error(`${host(url)}: ${String(j.error.message || JSON.stringify(j.error)).slice(0, 120)}`); continue; }
        this.lastOk = Date.now(); return j.result;
      } catch (e) { lastErr = e; }
    }
    this.errors++; this.lastErr = String((lastErr && lastErr.message) || 'RPC non raggiungibile').slice(0, 140);
    throw lastErr || new Error('RPC non raggiungibile');
  }
  signatures(wallet, { limit = 100, until, before } = {}) { const o = { limit }; if (until) o.until = until; if (before) o.before = before; return this.call('getSignaturesForAddress', [wallet, o]); }
  account(addr) { return this.call('getAccountInfo', [addr, { encoding: 'base64', commitment: 'confirmed' }]); }
  tx(sig) { return this.call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]); }
  status() { return { ok: !!this.lastOk && (!this.lastErr || this.lastOk > Date.now() - 120000), lastOk: this.lastOk, lastErr: this.lastErr, calls: this.calls, errors: this.errors, endpoints: this.endpoints.map(host) }; }
}
function host(u) { try { return new URL(u).host; } catch { return 'rpc'; } }
// il firmatario della transazione è il wallet? (le transazioni che lo citano soltanto non sono sue operazioni)
function signedBy(tx, wallet) {
  const keys = (tx && tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || [];
  const k = keys.find((x) => (typeof x === 'string' ? x : x.pubkey) === wallet);
  if (!k) return false; if (typeof k === 'string') return keys[0] === wallet; return !!k.signer;
}
module.exports = { ReadRpc, DEFAULT_ENDPOINTS, signedBy, host };
