'use strict';
// NOTIFICHE PUSH (Web Push standard, gratuito): l'iPhone (app aggiunta alla schermata Home, iOS 16.4+) riceve un avviso
// quando il bot copia un trade e, se vuoi, quando chiude una copia, scatta lo stop-loss o una presa di profitto.
// Chiavi VAPID generate qui sul server alla prima accensione e salvate SOLO nell'archivio cifrato della cartella dati
// (<dati>/push.json, mai in git). Iscrizioni: solo verso i servizi push ufficiali (Apple, Google, Mozilla, Microsoft),
// massimo 10 dispositivi; quelle scadute (404/410) si cancellano da sole.
const path = require('path');
const webpush = require('web-push');
const store = require('./store');

const KINDS = { copy: 'Copia eseguita', close: 'Copia chiusa (il trader esce o target)', stop: 'Stop-loss', tp: 'Presa di profitto' };
const DEFAULT_PREFS = { copy: true, close: true, stop: true, tp: true };
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^(updates\.)?push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^android\.googleapis\.com$/];
const MAX_SUBS = 10;
const b64url = /^[A-Za-z0-9_-]+=*$/;

function validSubscription(s) {
  if (!s || typeof s !== 'object') throw new Error('Iscrizione non valida');
  const ep = String(s.endpoint || ''); let u;
  try { u = new URL(ep); } catch { throw new Error('Indirizzo push non valido'); }
  if (u.protocol !== 'https:' || ep.length > 1000 || !PUSH_HOSTS.some((re) => re.test(u.hostname))) throw new Error('Servizio push non riconosciuto');
  const k = s.keys || {}; const p256dh = String(k.p256dh || ''); const auth = String(k.auth || '');
  if (!b64url.test(p256dh) || p256dh.length < 80 || p256dh.length > 100 || !b64url.test(auth) || auth.length < 16 || auth.length > 32) throw new Error('Chiavi push non valide');
  return { endpoint: ep, keys: { p256dh, auth } };
}

class Push {
  constructor(dataDir, { subject = 'mailto:grokbot@example.invalid', sender, log = () => {} } = {}) {
    this.file = path.join(dataDir, 'push.json'); this.log = log; this.subject = subject;
    this.st = store.readJson(this.file, null) || {};
    if (!this.st.vapid || !this.st.vapid.publicKey || !this.st.vapid.privateKey) { this.st.vapid = webpush.generateVAPIDKeys(); this.st.vapid.createdAt = Date.now(); this.save(); }
    if (!Array.isArray(this.st.subs)) this.st.subs = [];
    this.st.prefs = { ...DEFAULT_PREFS, ...(this.st.prefs || {}) };
    this.sender = sender || ((sub, payload, opts) => webpush.sendNotification(sub, payload, opts));
    this.sent = 0; this.failed = 0; this.lastErr = null;
  }
  save() { store.writeJson(this.file, this.st); }
  publicKey() { return this.st.vapid.publicKey; }
  status(endpoint) {
    return { publicKey: this.publicKey(), devices: this.st.subs.length, subscribed: endpoint ? this.st.subs.some((s) => s.endpoint === endpoint) : null, prefs: { ...this.st.prefs }, kinds: KINDS, sent: this.sent, failed: this.failed, lastErr: this.lastErr };
  }
  subscribe(sub, ua = '') {
    const s = validSubscription(sub);
    this.st.subs = this.st.subs.filter((x) => x.endpoint !== s.endpoint);
    this.st.subs.unshift({ ...s, ua: String(ua).slice(0, 120), createdAt: Date.now() });
    if (this.st.subs.length > MAX_SUBS) this.st.subs.length = MAX_SUBS;
    this.save(); return this.status(s.endpoint);
  }
  unsubscribe(endpoint) { const n = this.st.subs.length; this.st.subs = this.st.subs.filter((x) => x.endpoint !== String(endpoint || '')); if (this.st.subs.length !== n) this.save(); return this.status(endpoint); }
  setPrefs(p) { for (const k of Object.keys(KINDS)) if (typeof (p || {})[k] === 'boolean') this.st.prefs[k] = p[k]; this.save(); return this.status(); }
  // invia a tutti i dispositivi; kind = copy | close | stop | tp | test
  async notify(kind, { title, body, tag, url = '/' } = {}) {
    if (kind !== 'test' && !this.st.prefs[kind]) return 0;
    if (!this.st.subs.length) return 0;
    const payload = JSON.stringify({ title: String(title || 'GrokBot').slice(0, 80), body: String(body || '').slice(0, 300), tag: tag || kind, url, kind, t: Date.now() });
    const opts = { TTL: kind === 'copy' ? 600 : 3600, urgency: 'high', vapidDetails: { subject: this.subject, publicKey: this.st.vapid.publicKey, privateKey: this.st.vapid.privateKey } };
    let ok = 0; const gone = [];
    await Promise.all(this.st.subs.map(async (s) => {
      try { await this.sender({ endpoint: s.endpoint, keys: s.keys }, payload, opts); ok++; this.sent++; }
      catch (e) { this.failed++; this.lastErr = `${e.statusCode || ''} ${String(e.body || e.message || '').slice(0, 80)}`.trim(); if (e.statusCode === 404 || e.statusCode === 410) gone.push(s.endpoint); }
    }));
    if (gone.length) { this.st.subs = this.st.subs.filter((x) => !gone.includes(x.endpoint)); this.save(); this.log(`notifiche: ${gone.length} dispositivo/i non più iscritto/i, rimosso/i`); }
    return ok;
  }
}
module.exports = { Push, validSubscription, KINDS, DEFAULT_PREFS };
