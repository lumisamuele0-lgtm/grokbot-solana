'use strict';
// Notifiche push: chiavi VAPID solo nell'archivio cifrato, iscrizione con sessione + CSRF, solo servizi push ufficiali
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { boot, req, post, apost, login } = require('./helpers');
const { readJson, isEncrypted } = require('../../src/store');
const { Push, validSubscription } = require('../../src/push');

const P256 = 'B' + 'A'.repeat(86); const AUTH = 'C'.repeat(22);
const sub = (ep = 'https://web.push.apple.com/QGx-abc123') => ({ endpoint: ep, keys: { p256dh: P256, auth: AUTH } });

test('push: chiavi VAPID generate una volta, salvate cifrate (mai in chiaro su disco), stessa chiave al riavvio', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbpush-'));
  const a = new Push(d); const pub = a.publicKey(); const priv = a.st.vapid.privateKey;
  assert.match(pub, /^[A-Za-z0-9_-]{80,90}$/);
  assert.ok(isEncrypted(path.join(d, 'push.json')), 'file cifrato');
  for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p, 'latin1').includes(priv), `${f}: niente chiave privata in chiaro`); }
  assert.strictEqual(new Push(d).publicKey(), pub, 'stessa chiave dopo il riavvio');
  assert.strictEqual(readJson(path.join(d, 'push.json'), null).vapid.privateKey, priv);
  const gi = fs.readFileSync(path.join(__dirname, '../../.gitignore'), 'utf8'); assert.match(gi, /^\/push\.json$/m);
});

test('push: solo servizi push ufficiali (niente SSRF), chiavi nel formato giusto', () => {
  assert.ok(validSubscription(sub()));
  assert.ok(validSubscription(sub('https://fcm.googleapis.com/fcm/send/x')));
  for (const ep of ['http://web.push.apple.com/x', 'https://127.0.0.1/x', 'https://evil.example/x', 'https://web.push.apple.com.evil.example/x', 'file:///etc/passwd', 'https://169.254.169.254/latest'])
    assert.throws(() => validSubscription(sub(ep)), /push/i, ep);
  assert.throws(() => validSubscription({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'x', auth: AUTH } }), /Chiavi/);
  assert.throws(() => validSubscription(null));
});

test('push: preferenze rispettate; iscrizioni scadute (410) rimosse; prova sempre inviata', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sbpush-')); const sent = [];
  const p = new Push(d, { sender: async (s, payload, opts) => { if (s.endpoint.endsWith('gone')) { const e = new Error('gone'); e.statusCode = 410; throw e; } sent.push({ s, payload: JSON.parse(payload), opts }); } });
  p.subscribe(sub()); p.subscribe(sub('https://web.push.apple.com/gone'));
  assert.strictEqual(await p.notify('copy', { title: 'GrokBot · copia (SIM)', body: 'Copiato gar0u: ho comprato 0,05 SOL di $Huang (dopo 4 s)' }), 1);
  assert.strictEqual(p.status().devices, 1, 'iscrizione scaduta rimossa');
  assert.strictEqual(sent[0].payload.body, 'Copiato gar0u: ho comprato 0,05 SOL di $Huang (dopo 4 s)'); assert.ok(sent[0].opts.vapidDetails.privateKey);
  p.setPrefs({ copy: false }); assert.strictEqual(await p.notify('copy', { body: 'x' }), 0, 'copia spenta: niente notifica');
  assert.strictEqual(await p.notify('test', { body: 'prova' }), 1);
  assert.strictEqual(new Push(d).status().prefs.copy, false, 'preferenze salvate');
});

test('API push: chiave pubblica senza sessione; iscrizione/preferenze/prova solo con sessione e CSRF; status senza chiave privata', async () => {
  const s = await boot(); const got = [];
  try {
    s.push.sender = async (sb, payload) => { got.push(JSON.parse(payload)); };
    const pk = await req(s.base, '/api/push/public'); assert.strictEqual(pk.status, 200); assert.strictEqual(pk.json.publicKey, s.push.publicKey());
    assert.ok(!pk.text.includes(s.push.st.vapid.privateKey));
    assert.strictEqual((await post(s.base, '/api/push/subscribe', { subscription: sub() })).status, 401, 'senza sessione');
    assert.strictEqual((await req(s.base, '/api/push/status')).status, 401);
    const l = await login(s.base);
    assert.strictEqual((await post(s.base, '/api/push/subscribe', { subscription: sub() }, { cookie: l.cookie })).status, 403, 'senza CSRF');
    assert.strictEqual((await apost(s.base, l, '/api/push/subscribe', { subscription: sub('https://evil.example/x') })).status, 400);
    const r = await apost(s.base, l, '/api/push/subscribe', { subscription: sub() }); assert.strictEqual(r.status, 200); assert.strictEqual(r.json.subscribed, true);
    const st = await req(s.base, '/api/push/status?endpoint=' + encodeURIComponent(sub().endpoint), { cookie: l.cookie });
    assert.strictEqual(st.json.subscribed, true); assert.ok(!st.text.includes(s.push.st.vapid.privateKey) && !st.text.includes(AUTH), 'nessun segreto nello stato');
    const t = await apost(s.base, l, '/api/push/test', {}); assert.strictEqual(t.json.sent, 1); assert.match(got[0].body, /funzionano/);
    // il motore emette «notify» → arriva al telefono
    s.engine.emit('notify', { kind: 'copy', title: 'GrokBot · copia (SIM)', body: 'Copiato x' }); await new Promise((z) => setTimeout(z, 20));
    assert.strictEqual(got[1].body, 'Copiato x');
    await apost(s.base, l, '/api/push/prefs', { prefs: { close: false } }); assert.strictEqual(s.push.st.prefs.close, false);
    const u = await apost(s.base, l, '/api/push/unsubscribe', { endpoint: sub().endpoint }); assert.strictEqual(u.json.devices, 0);
  } finally { await s.close(); }
});

test('service worker: mostra le notifiche push e il tocco apre l\'app', () => {
  const sw = fs.readFileSync(path.join(__dirname, '../../public/sw.js'), 'utf8');
  assert.match(sw, /addEventListener\('push'/); assert.match(sw, /showNotification/); assert.match(sw, /addEventListener\('notificationclick'/); assert.match(sw, /openWindow/);
  const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8'); assert.match(html, /id="pushCard"/); assert.ok(!/<script>[^<]/.test(html), 'nessuno script inline');
  const js = fs.readFileSync(path.join(__dirname, '../../public/app.js'), 'utf8'); assert.match(js, /Attiva notifiche/); assert.match(js, /Notification\.permission === 'denied'/); assert.match(js, /Aggiungi alla schermata Home/);
});
