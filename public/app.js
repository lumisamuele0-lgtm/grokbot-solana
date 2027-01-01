/* GrokBot · Sala operativa (12 analisti → 2 trader) — interfaccia (mobile first, iPhone). Tutti i dati arrivano dal motore via SSE. */
(function () {
  'use strict';
  // pannelli della vecchia sala operativa tolti dall'HTML (copytrading): i vecchi riferimenti per id ricevono un elemento staccato invece di null
  const GONE = new Set(['anGrid','brainSum','brainT','console','execs','feed','feedHome','feedN','homeExecs','know','mCard','mCoins','mCorr','mInsight','mT','mentorDiary','news','newsT','paceBox','progBtn','progress','research','riskForm','riskStrip','sA']);
  const $ = (s, r = document) => r.querySelector(s) || (r === document && /^#[\w-]+$/.test(s) && GONE.has(s.slice(1)) ? document.createElement('div') : null);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const EUR = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const nf = (x, d = 2) => (x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('it-IT', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const eur = (x) => (x == null || !isFinite(x) ? '—' : EUR.format(x));
  const short = (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '—');
  const hhmm = (t) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  let S = null; // ultima istantanea
  let es = null;
  let pollTimer = null;
  let sheetRefresh = null;
  let tab = 'home';
  const ICONS = {
    scout: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3.5 8.5-7 10-3.5-1.5-7-5-7-10V6z"/></svg>',
    social: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"><path d="M4 10v4h3l6 4V6L7 10z"/><path d="M17 9a4 4 0 010 6"/></svg>',
    brain: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M9 4a3 3 0 00-3 3 3 3 0 00-2 5 3 3 0 002 5 3 3 0 006 0V7a3 3 0 00-3-3zM15 4a3 3 0 013 3 3 3 0 012 5 3 3 0 01-2 5 3 3 0 01-6 0"/></svg>',
    scale: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round"><path d="M12 4v16M6 7h12M6 7l-3 6h6zM18 7l-3 6h6zM8 20h8"/></svg>',
    risk: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"><path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/></svg>',
    exec: '<svg viewBox="0 0 24 24" fill="#fff"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="#111" stroke-width="2" stroke-linejoin="round"><path d="M3 5.5C5.5 4.5 9 4.5 12 6.5c3-2 6.5-2 9-1v13c-2.5-1-6-1-9 1-3-2-6.5-2-9-1z"/><path d="M12 6.5v13"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.1"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  };

  // token CSRF legato alla sessione (lo dà il server dopo l'accesso); se manca o è scaduto si rinnova una volta e si riprova
  let csrf = null;
  async function refreshCsrf() { try { const st = await (await fetch('/api/auth/status', { credentials: 'same-origin' })).json(); csrf = st.csrf || null; return st; } catch { return null; } }
  async function api(path, body, retry = true) {
    const r = await fetch(path, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-sb': '1', ...(csrf ? { 'x-csrf': csrf } : {}) }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { csrf = null; if (publishedHost) showHostError('Accesso Grok Bot richiesto. Ricarica la pagina.'); else showLogin(); throw new Error(j.error || 'Accesso richiesto'); }
    if (r.status === 403 && j.csrf && retry) { await refreshCsrf(); return api(path, body, false); }
    if (!r.ok) throw new Error(j.error || 'Errore ' + r.status);
    if (j && typeof j.csrf === 'string') csrf = j.csrf;
    return j;
  }
  function toast(msg, ms = 3200) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), ms); }
  function show(id) { ['login', 'setup', 'dash'].forEach((x) => $('#' + x).classList.toggle('hidden', x !== id)); window.scrollTo(0, 0); }

  // ---------- accesso
  let setupMode = false;
  const publishedHost = /(^|\.)apps\.grok\.bot$/i.test(location.hostname);
  function showHostError(msg) {
    show('login');
    $('#login').querySelector('.glass').classList.add('hidden');
    $('#loginSub').textContent = msg;
    $('#loginErr').textContent = '';
  }
  async function boot() {
    if (publishedHost) {
      $('#login').querySelector('.glass').classList.add('hidden');
      $('#loginSub').textContent = 'Apertura della dashboard…';
      show('login');
    }
    let st;
    st = await refreshCsrf();
    if (!st) {
      if (publishedHost) { showHostError('Dashboard non raggiungibile. Ricarica la pagina.'); return; }
      $('#loginErr').textContent = 'Server non raggiungibile'; show('login'); return;
    }
    if (publishedHost) {
      if (!st.loggedIn) { showHostError('Accesso Grok Bot richiesto. Ricarica la pagina.'); return; }
      $('#login').querySelector('.glass').classList.remove('hidden');
      await start();
      return;
    }
    if (!st.loggedIn) return showLogin(st);
    await start();
  }
  function showLogin(st) {
    if (es) { es.close(); es = null; }
    show('login');
    setupMode = st && !st.setup;
    $('#pin2Wrap').classList.toggle('hidden', !setupMode);
    $('#tokWrap').classList.toggle('hidden', !(setupMode && st && st.needsToken));
    $('#loginSub').textContent = setupMode ? (st && st.needsToken ? 'Primo avvio: inserisci il codice dei log e crea il PIN' : 'Primo avvio: crea il PIN per proteggere l\'app') : 'Inserisci il PIN per entrare';
    $('#loginBtn').textContent = setupMode ? 'Crea PIN ed entra' : 'Entra';
    setTimeout(() => $('#pin').focus(), 50);
  }
  async function doLogin() {
    $('#loginErr').textContent = '';
    const pin = $('#pin').value.trim();
    try {
      if (setupMode) { if (pin !== $('#pin2').value.trim()) throw new Error('I due PIN non coincidono'); await api('/api/auth/setup', { pin, token: $('#tok').value.trim() }); }
      else await api('/api/auth/login', { pin });
      $('#pin').value = ''; $('#pin2').value = '';
      await start();
    } catch (e) { $('#loginErr').textContent = e.message; }
  }
  $('#loginBtn').addEventListener('click', doLogin);
  $('#pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  $('#pin2').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });

  async function start() {
    S = await api('/api/state');
    if (!localStorage.getItem('sb_started')) openSetup(false); else { show('dash'); }
    render(S);
    let t0 = 'home'; try { t0 = sessionStorage.getItem('sb_tab') || 'home'; } catch {} setTab(t0);
    connect();
  }
  function connect() {
    if (es) es.close();
    es = new EventSource('/api/events');
    es.addEventListener('snap', (m) => { S = JSON.parse(m.data); render(S); if (sheetRefresh) sheetRefresh(); });
    es.addEventListener('ev', (m) => onEv(JSON.parse(m.data)));
    es.onerror = () => {
      $('#statusPill').dataset.off = '1'; if (S) renderGB(S);
      fetch('/api/auth/status').then((r) => r.json()).then((st) => { if (!st.loggedIn) showLogin(st); }).catch(() => {});
      if (!pollTimer) pollTimer = setInterval(() => { api('/api/state').then((s) => { S = s; render(S); }).catch(() => {}); }, 2000);
    };
  }

  // ---------- setup: capitale di partenza
  let capMode = 'SIM', capCur = 'USDC';
  function openSetup(back) {
    show('setup');
    capMode = S.mode; capCur = S.base;
    $$('#capMode button').forEach((b) => b.classList.toggle('on', b.dataset.v === capMode));
    const demo = !!(S.host && S.host.demo); $('#capMode [data-v="REAL"]').disabled = demo; $('#capMode [data-v="REAL"]').textContent = demo ? 'Reale (no in demo)' : 'Reale';
    $$('#capCur button').forEach((b) => b.classList.toggle('on', b.dataset.v === capCur));
    $('#capAmt').value = S.cfg.budget;
    $('#capBack').classList.toggle('hidden', !back);
    $('#capForm').classList.remove('hidden');
    $('#capBar').style.transition = 'none'; $('#capBar').style.width = '0%';
    $('#capNum').textContent = eur(0);
    capPreview();
  }
  function rateEur(cur) { if (!S) return null; return cur === 'SOL' ? (S.solUsd || 0) * S.eurPerUsd : S.eurPerUsd; }
  function capPreview() {
    const a = Number($('#capAmt').value) || 0;
    $('#capAmtLbl').textContent = `Budget massimo (${capCur})`;
    $('#capEur').textContent = `≈ ${eur(a * (rateEur(capCur) || 0))} · ${capMode === 'SIM' ? 'soldi finti, prezzi e quote Jupiter reali' : 'soldi veri: il bot non userà mai più di questo importo'}`;
    $('#capGo').textContent = capMode === 'SIM' ? 'Avvia sessione di simulazione' : 'Continua: prepara il trading reale';
  }
  $('#capMode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; capMode = b.dataset.v; $$('#capMode button').forEach((x) => x.classList.toggle('on', x === b)); capPreview(); });
  $('#capCur').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; capCur = b.dataset.v; $$('#capCur button').forEach((x) => x.classList.toggle('on', x === b)); if (capCur === 'SOL' && Number($('#capAmt').value) > 50) $('#capAmt').value = 1; if (capCur === 'USDC' && Number($('#capAmt').value) < 5) $('#capAmt').value = 100; capPreview(); });
  $('#capAmt').addEventListener('input', capPreview);
  $('#capBack').addEventListener('click', () => show('dash'));
  $('#capGo').addEventListener('click', async () => {
    $('#capErr').textContent = '';
    const budget = Number($('#capAmt').value);
    if (!(budget > 0)) { $('#capErr').textContent = 'Inserisci un importo maggiore di zero'; return; }
    try {
      if (S.trading) await api('/api/trading', { on: false });
      await api('/api/config', { budget, baseCurrency: capCur });
      if (capMode === 'SIM') {
        if (S.mode !== 'SIM') await api('/api/mode', { mode: 'SIM' });
        await api('/api/reset-sim', {});
        $('#capForm').classList.add('hidden');
        await countUp(budget * (rateEur(capCur) || 1), 1);
        localStorage.setItem('sb_started', '1');
        show('dash'); toast('Sessione pronta: premi Avvia per far lavorare i bot');
      } else {
        localStorage.setItem('sb_started', '1');
        show('dash'); realGuide();
      }
    } catch (e) { $('#capErr').textContent = e.message; }
  });
  function countUp(target, frac) {
    return new Promise((res) => {
      const bar = $('#capBar'); bar.style.transition = 'none';
      const t0 = performance.now(), d = 1700;
      const step = (now) => {
        const p = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - p, 3);
        $('#capNum').textContent = eur(target * e); bar.style.width = (e * frac * 100) + '%';
        if (p < 1) requestAnimationFrame(step); else setTimeout(res, 450);
      };
      requestAnimationFrame(step);
    });
  }

  // ---------- numeri animati
  const tw = {};
  const RMQ = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tween(key, el, target, fmt) {
    const o = tw[key] || (tw[key] = { v: target, from: target, to: target, t0: 0 });
    if (target == null || !isFinite(target)) { el.textContent = '—'; return; }
    if (o.to !== target) { o.from = o.v; o.to = target; o.t0 = performance.now(); }
    o.el = el; o.fmt = fmt;
  }
  (function tick(now) {
    for (const o of Object.values(tw)) {
      if (!o.el) continue;
      const p = RMQ ? 1 : Math.min(1, (now - o.t0) / 900), e = 1 - Math.pow(1 - p, 3);
      o.v = o.from + (o.to - o.from) * e;
      const s = o.fmt(o.v); if (o.el.textContent !== s) o.el.textContent = s;
    }
    requestAnimationFrame(tick);
  })(0);

  // ---------- pannello guadagni/perdite (in alto, aggiornato a ogni istantanea live ~2 s)
  const sgn = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');
  const fUsd = (v) => (v == null || !isFinite(v) ? '—' : sgn(v) + (Math.abs(v) < 0.995 && v !== 0 ? nf(Math.abs(v), 3) + ' $' : nf(Math.abs(v), 2) + ' $'));
  const fSol = (v) => (v == null || !isFinite(v) ? '—' : sgn(v) + '◎' + nf(Math.abs(v), 4));
  const pbLive = []; let pbLast = null;
  function pnlConv(s) {
    const pb = s.pnlBox || {}; const bu = s.baseUsd || pb.baseUsd; const su = s.solUsd || pb.solUsd;
    const usd = (x) => (x == null || !bu ? null : x * bu);
    const sol = (x) => (s.base === 'SOL' ? x : (usd(x) != null && su ? usd(x) / su : null));
    const fmt = (x) => (usd(x) != null ? fUsd(usd(x)) : sgn(x) + nf(Math.abs(x), s.base === 'SOL' ? 4 : 2) + ' ' + s.base);
    return { pb, usd, sol, fmt };
  }
  function renderPnl(s) {
    const bar = $('#pnlBar'); if (!bar || !s.pnlBox) return;
    const { pb, usd, sol, fmt } = pnlConv(s);
    const tot = pb.total; const pct = s.startEquity > 0 ? (tot / s.startEquity) * 100 : 0;
    $('#pbMode').textContent = s.mode === 'REAL' ? 'REALE' : 'SIM';
    const tEl = $('#pbTotal');
    tween('pbTotal', tEl, usd(tot) != null ? usd(tot) : tot, usd(tot) != null ? fUsd : (v) => sgn(v) + nf(Math.abs(v), s.base === 'SOL' ? 4 : 2) + ' ' + s.base);
    tEl.className = 'pb-total ' + (tot > 0 ? 'mint' : tot < 0 ? 'red' : '');
    if (pbLast != null && Math.abs(tot - pbLast) > Math.abs(s.startEquity || 1) * 1e-6) { tEl.classList.add(tot > pbLast ? 'flash-up' : 'flash-dn'); }
    pbLast = tot;
    bar.classList.toggle('up', tot > 0); bar.classList.toggle('down', tot < 0);
    $('#pbSub').textContent = `${fSol(sol(tot))} · ${sgnN(pct)}${nf(Math.abs(pct), 2)}%${s.equityEur != null ? ' · ' + (s.pnlEur >= 0 ? '+' : '−') + eur(Math.abs(s.pnlEur)) : ''}`;
    const cell = (id, v) => { const el = $(id); el.textContent = fmt(v); el.className = v > 0 ? 'mint' : v < 0 ? 'red' : ''; };
    cell('#pbDay', pb.day); cell('#pbReal', pb.realized); cell('#pbOpen', pb.unrealized);
    const closed = s.wins + s.losses;
    $('#pbWL').innerHTML = `<span class="mint">${s.wins}</span> / <span class="red">${s.losses}</span>${closed ? ` <small class="mu">${nf(s.winRate, 0)}%</small>` : ''}`;
    $('#pbGW').textContent = 'guadagni ' + fmt(pb.grossWin || 0);
    $('#pbGL').textContent = 'perdite ' + fmt(pb.grossLoss || 0);
    $('#pbDayWL').textContent = `oggi ${pb.dayWins || 0}✓ ${pb.dayLosses || 0}✗`;
    pbLive.push({ t: s.t || Date.now(), v: tot }); if (pbLive.length > 400) pbLive.shift();
    renderCap(s);
  }
  // ---------- ripartizione del capitale: Capitale totale = Disponibile + In posizioni (− commissioni SOL esterne)
  // nella valuta del bot (USDC = $, SOL = ◎), senza conversioni: gli stessi numeri del motore e del Logger
  function capFmt(s) {
    return (v) => (v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + (s.base === 'SOL' ? '◎' + nf(Math.abs(v), 4) : nf(Math.abs(v), 2) + ' $'));
  }
  function renderCap(s) {
    const c = s.capital; if (!c || !$('#pbCap')) return;
    const f = capFmt(s);
    tween('capTot', $('#capTot'), c.total, f);
    tween('capAv', $('#capAv'), c.available, f);
    tween('capIn', $('#capIn'), c.inPositions, f);
    $('#capBarAv').style.width = c.availablePct.toFixed(2) + '%'; $('#capBarIn').style.width = c.inPositionsPct.toFixed(2) + '%';
    const n = s.positions.length; const mv = c.openMove;
    $('#capSub').innerHTML = n
      ? `${nf(c.inPositionsPct, 1)}% impegnato in ${n} ${n === 1 ? 'posizione' : 'posizioni'} · investiti ${f(c.committed)} · <span class="${mv >= 0 ? 'mint' : 'red'}">${mv >= 0 ? '+' : '−'}${f(Math.abs(mv))}</span>${c.extFees > 0 ? ` · commissioni SOL ${f(c.extFees)}` : ''}`
      : `tutto disponibile · nessuna posizione aperta${c.extFees > 0 ? ` · commissioni SOL ${f(c.extFees)}` : ''}`;
  }
  // animazione: soldi che escono dal Disponibile verso la posizione (apertura) o rientrano (presa parziale/chiusura)
  function cashFx(e) {
    if (!S) return;
    const f = capFmt(S); const av = $('#capAv'); if (!av) return;
    const out = e.kind === 'open'; const good = out ? null : (e.pnl == null ? e.delta >= 0 : e.pnl >= 0);
    const col = out ? 'out' : good ? 'win' : 'loss';
    const txt = (e.delta >= 0 ? '+' : '−') + f(Math.abs(e.delta));
    const box = av.closest('.pc-i'); box.classList.remove('hit-out', 'hit-win', 'hit-loss'); void box.offsetWidth; box.classList.add('hit-' + col);
    const ar = av.getBoundingClientRect();
    const fl = document.createElement('div'); fl.className = 'capFloat ' + col; fl.textContent = txt;
    fl.style.left = ar.left + 'px'; fl.style.top = ar.top + 'px'; document.body.appendChild(fl);
    if (RMQ) { setTimeout(() => fl.remove(), 1600); return; }
    // destinazione/partenza: la card della posizione se visibile, altrimenti la sala operativa
    const card = document.querySelector(`.pcard[data-pid="${e.id}"]`); const vis = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width ? r : null; };
    const tr = vis(card) || vis($('#homePos')) || vis($('#pos'));
    const chip = document.createElement('div'); chip.className = 'capChip ' + col; chip.textContent = txt; document.body.appendChild(chip);
    const from = out ? { x: ar.left + ar.width / 2, y: ar.top + ar.height / 2 } : tr ? { x: tr.left + tr.width / 2, y: tr.top + Math.min(40, tr.height / 2) } : { x: ar.left, y: ar.top + 80 };
    const to = out ? (tr ? { x: tr.left + tr.width / 2, y: tr.top + Math.min(40, tr.height / 2) } : { x: ar.left, y: ar.top + 120 }) : { x: ar.left + ar.width / 2, y: ar.top + ar.height / 2 };
    chip.animate([{ transform: `translate(${from.x}px,${from.y}px) translate(-50%,-50%) scale(1)`, opacity: 1 }, { transform: `translate(${(from.x + to.x) / 2}px,${Math.min(from.y, to.y) - 40}px) translate(-50%,-50%) scale(1.15)`, opacity: 1, offset: 0.5 }, { transform: `translate(${to.x}px,${to.y}px) translate(-50%,-50%) scale(.6)`, opacity: 0 }], { duration: 1100, easing: 'cubic-bezier(.4,0,.2,1)' }).onfinish = () => chip.remove();
    if (card && !out) card.classList.add('drain');
    setTimeout(() => fl.remove(), 1700);
  }
  function trimHist(s) { const h = s.equityHist || []; const lt = h.length ? h[h.length - 1].t : 0; return h.map((p) => p.v - s.startEquity).concat(pbLive.filter((p) => p.t > lt).map((p) => p.v)); }
  function drawPbSpark() {
    for (const sel of ['#pbSpark', '#eqSpark']) drawSpark($(sel));
    requestAnimationFrame(drawPbSpark);
  }
  function drawSpark(c) {
    if (c && S && S.pnlBox && c.offsetParent !== null) {
      const r = c.getBoundingClientRect(); const dpr = Math.min(2.5, devicePixelRatio || 1);
      if (r.width > 0) {
        if (c.width !== Math.round(r.width * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
        const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, r.width, r.height);
        let pts = trimHist(S).slice(-160); if (pts.length < 2) pts = [0, S.pnlBox.total];
        let mn = Math.min(0, ...pts), mx = Math.max(0, ...pts); if (mx - mn < 1e-12) { mn -= 1; mx += 1; }
        const W = r.width, H = r.height, pad = 4; const Y = (v) => H - pad - ((v - mn) / (mx - mn)) * (H - pad * 2);
        x.strokeStyle = '#ffffff22'; x.setLineDash([2, 3]); x.beginPath(); x.moveTo(0, Y(0)); x.lineTo(W, Y(0)); x.stroke(); x.setLineDash([]);
        const P = pts.map((v, i) => [pad + (i / (pts.length - 1)) * (W - pad * 2), Y(v)]);
        const lastV = pts[pts.length - 1]; const col = lastV >= 0 ? '#14F195' : '#FF6B81';
        x.beginPath(); P.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b)));
        x.strokeStyle = col; x.lineWidth = 1.6; x.lineJoin = 'round'; x.stroke();
        x.lineTo(P[P.length - 1][0], Y(0)); x.lineTo(P[0][0], Y(0)); x.closePath(); x.fillStyle = lastV >= 0 ? '#14F19522' : '#FF6B8122'; x.fill();
        const [lx, ly] = P[P.length - 1]; const pulse = 2.4 + Math.sin(performance.now() / 260) * 1;
        x.fillStyle = col; x.shadowColor = col; x.shadowBlur = 10; x.beginPath(); x.arc(lx, ly, pulse, 0, 6.28); x.fill(); x.shadowBlur = 0;
      }
    }
  }
  requestAnimationFrame(drawPbSpark);
  (function () {
    const chk = () => { const b = $('#pnlBar'); if (!b || b.offsetParent === null) return; const top = parseFloat(getComputedStyle(b).top) || 0; b.classList.toggle('stuck', b.getBoundingClientRect().top <= top + 0.5 && window.scrollY > 0); };
    window.addEventListener('scroll', chk, { passive: true }); window.addEventListener('resize', chk);
    $('#pbTotal').addEventListener('animationend', (e) => e.target.classList.remove('flash-up', 'flash-dn'));
    const bar = $('#pnlBar'); const setC = (on) => { bar.classList.toggle('compact', on); $('#pbTip').textContent = on ? '▾' : '▴'; };
    setC(localStorage.getItem('sb_pnl_compact') === '1');
    bar.addEventListener('click', () => { const on = !bar.classList.contains('compact'); localStorage.setItem('sb_pnl_compact', on ? '1' : '0'); setC(on); });
  })();

  // ---------- conoscenze del MENTORE
  const pctS = (x) => (x == null ? '—' : (x >= 0 ? '+' : '−') + nf(Math.abs(x), 2) + '%');
  function knowledgeHtml(k, full) {
    if (!k) return '<div class="empty">in caricamento…</div>';
    const row = (x, good) => `<div class="kn-row"><span class="kn-dot ${good ? 'g' : 'r'}"></span><span class="kn-l">${esc(x.label)}</span><span class="kn-v ${good ? 'mint' : 'red'}">${nf(x.winRate * 100, 0)}% · ${pctS(x.exp)}</span><small>${x.n} trade</small></div>`;
    const head = `<div class="kn-head"><div><b>${k.trades}</b> trade studiati <small class="mu">(${k.sim} simulati · ${k.real} reali)</small></div><div class="mu kn-up">${k.updatedAt ? 'aggiornato ' + hhmm(k.updatedAt) : 'nessun aggiornamento'}</div></div>`;
    const status = k.active
      ? `<div class="kn-st on">Consigli attivi: riordina i candidati e blocca i setup storicamente perdenti</div>`
      : `<div class="kn-st">Sta osservando: inizia a consigliare dopo ancora <b>${k.need}</b> trade chiusi</div>`;
    const lists = (k.best.length || k.worst.length)
      ? `${k.best.length ? `<div class="lbl kn-t">Cosa funziona</div>${k.best.map((x) => row(x, true)).join('')}` : ''}${k.worst.length ? `<div class="lbl kn-t">Da evitare</div>${k.worst.map((x) => row(x, false)).join('')}` : ''}`
      : '<div class="empty" style="padding:6px 0">Nessun pattern ancora affidabile (servono almeno 5 trade con la stessa caratteristica).</div>';
    const last = k.lastLesson ? `<div class="mu kn-last">Ultima lezione: ${esc(k.lastLesson.text)}</div>` : '';
    const note = full ? '<p class="note">Il Mentore impara da ogni trade chiuso (anche in simulazione). Le percentuali sono smussate: con pochi dati restano vicine alla media. Non cambia mai il margine per operazione, i filtri minimi, lo stop-loss o il kill switch: può solo rendere i bot più selettivi.</p>' : '';
    return head + status + lists + last + note;
  }
  // ---------- strategie studiate dal MENTORE (ricerca sul web + backtest walk-forward)
  function researchHtml(r, full) {
    if (!r) return '<div class="empty">in caricamento…</div>';
    const busy = r.running || (r.lastFeeds && Date.now() - r.lastFeeds < 20000);
    const src = r.sources || {};
    const srcTxt = [src.candele && `candele ${esc(src.candele)}`, src.funding && `funding ${esc(src.funding)}`, src.openInterest && `open interest ${esc(src.openInterest)}`, src.fearGreed && `Fear & Greed ${esc(src.fearGreed)}`, src.longShort && `long/short ${esc(src.longShort)}`, src.notizie && `notizie ${esc(src.notizie)} (ogni 90 s${r.news && r.news.lastCheck ? ', ultimo controllo ' + new Date(r.news.lastCheck).toLocaleTimeString('it-IT') : ''})`, src.globale && `mercato ${esc(src.globale)}`, src.tvl && `TVL ${esc(src.tvl)}`].filter(Boolean).join(' · ') || 'in attesa della prima lettura';
    const act = r.strategies.filter((x) => x.active).length;
    const head = `<div class="rs-head"><span class="rs-globe${busy ? ' spin' : ''}" aria-hidden="true">🌐</span><div><b>${r.strategies.length}</b> strategie studiate · <b class="${act ? 'mint' : ''}">${act}</b> attive
      <div class="mu rs-up">${r.running ? 'sto studiando ora…' : r.lastBacktest ? `ultimo studio ${hhmm(r.lastBacktest)}${r.lev ? ` · leva ${r.lev}x` : ''} · si ripete ogni 2 ore` : 'primo studio tra pochi secondi'}</div></div></div>`;
    const fng = r.fng ? `<span class="rs-chip">Fear &amp; Greed <b>${r.fng.value}</b> ${esc(r.fng.label)}</span>` : '';
    const reg = r.regimes ? Object.entries(r.regimes).filter(([, v]) => v).map(([k, v]) => `<span class="rs-chip">${k} ${v === 'rialzo' ? '▲' : v === 'ribasso' ? '▼' : '↔'} ${v}</span>`).join('') : '';
    const sig = (r.liveSignals || []).map((x) => `<span class="rs-chip ${x.dir > 0 ? 'g' : 'r'}">${x.asset} ${x.dir > 0 ? 'LONG' : 'SHORT'} · ${esc((r.strategies.find((q) => q.id === x.id) || {}).name || x.id)}</span>`).join('');
    const row = (x) => {
      const b = x.best;
      const stats = b ? `${b.asset} ${b.tf} · ${b.n} op. · vincenti ${nf(b.winRate, 0)}% · resa ${pctS(b.expPct)}/op · capitale ${pctS(b.retPct)} · drawdown ${nf(b.ddPct, 1)}%` : esc(x.reason);
      const per = full && x.assets.length ? `<div class="rs-per">${x.assets.map((a) => `<span class="${a.active ? 'mint' : 'mu'}">${a.asset} ${a.tf}: ${a.n} op · ${nf(a.winRate, 0)}% · ${pctS(a.expPct)}</span>`).join('')}</div>` : '';
      return `<div class="rs-row"><div class="rs-top"><span class="rs-n">${esc(x.name)}</span><span class="rs-st ${x.active ? 'on' : 'off'}">${x.active ? 'attiva' + (x.activeOn.length ? ' · ' + x.activeOn.join('/') : '') : 'scartata'}</span></div>
        <div class="rs-s mu">${stats}</div>${full ? `<div class="rs-d mu">${esc(x.desc)}${!x.active && x.best ? ' · ' + esc(x.reason) : ''}</div>` : ''}${per}</div>`;
    };
    const chips = fng || reg || sig ? `<div class="rs-chips">${fng}${reg}${sig}</div>` : '';
    const note = `<div class="mu rs-src">Fonti: ${srcTxt}${r.lastError ? ` · <span class="red">ultimo errore: ${esc(r.lastError)}</span>` : ''}</div>`;
    const expl = full ? '<p class="note">Risultati FUORI CAMPIONE: i parametri si scelgono sul passato, poi si misura la strategia su settimane mai viste (walk-forward), con commissioni Jupiter, slittamento, prestito, la tua leva, stop prima della liquidazione e margine per operazione. Si attiva solo se resta positiva dopo lo "sconto" per pochi dati (almeno 8 operazioni, profit factor &gt; 1,1, drawdown &lt; 25%). Le attive danno un voto al CAPO; quelle contrarie possono bloccare un ingresso. I risultati passati non garantiscono quelli futuri.</p>' : '';
    return head + chips + r.strategies.map(row).join('') + note + expl;
  }
  // ---------- diario del MENTORE: post-mortem, lezioni, correzioni, ultima ricerca
  const sgnN = (x, d = 2) => (x == null ? '—' : (x >= 0 ? '+' : '−') + nf(Math.abs(x), d));
  function mentorHtml(m, r, full) {
    if (!m) return '<div class="empty">in caricamento…</div>';
    const head = `<div class="rs-head"><span class="rs-globe${m.pending ? ' spin' : ''}" aria-hidden="true">🧠</span><div><b>${m.trained}</b> trade analizzati · <b>${m.reviewed}</b> verificati${m.pending ? ` · ${m.pending} in verifica (60 min dopo l'uscita)` : ''}
      <div class="mu rs-up">ogni trade chiuso viene studiato: errore, correzione, lezione per tutti i bot</div></div></div>`;
    const errs = m.errors.length ? `<div class="lbl kn-t">Errori più frequenti</div><div class="rs-chips">${m.errors.slice(0, full ? 8 : 4).map((e) => `<span class="rs-chip r">${esc(e.label.split(' (')[0])} · ${e.n}</span>`).join('')}</div>` : '';
    const les = m.lessons.length ? `<div class="lbl kn-t">Lezioni apprese</div>${m.lessons.slice(0, full ? 8 : 3).map((l) => `<div class="md-row"><span class="kn-dot ${l.pnlPct >= 0 ? 'g' : 'r'}"></span><span>${esc(l.text)}</span><small class="mu">${hhmm(l.t)}</small></div>`).join('')}` : '<div class="empty" style="padding:6px 0">Nessuna lezione ancora: il primo post-mortem arriva 60 minuti dopo la chiusura di un trade.</div>';
    const cor = m.corrections.length ? `<div class="lbl kn-t">Errori corretti</div>${m.corrections.slice(0, full ? 8 : 3).map((c) => `<div class="md-row"><span>${c.kind === 'rollback' ? '↩' : c.kind === 'confermata' ? '✔' : '🔧'}</span><span>${esc(c.text)}</span><small class="mu">${hhmm(c.t)}</small></div>`).join('')}` : '';
    const tune = full && m.tune.length ? `<div class="lbl kn-t">Correzioni attive</div>${m.tune.map((t) => `<div class="md-row"><span>${esc(t.key.replace('|', ' '))}</span><span class="mu">stop ×${nf(t.slMult, 2)} · target ×${nf(t.tpMult, 2)} · selettività ${nf(t.level, 1)}/3${t.blocks.length ? ' · pause: ' + t.blocks.map((b) => b.kind + (b.regime ? ' ' + b.regime : '') + ' fino ' + hhmm(b.until)).join(', ') : ''}${t.evaluating != null ? ` · in prova (${t.evaluating}/6)` : ''}</span></div>`).join('')}` : '';
    let web = '';
    if (r && (r.news || r.context)) {
      const n = r.news; const ctx = r.context || {};
      const as = n ? Object.entries(n.assets).filter(([, v]) => v).map(([a, v]) => `<span class="rs-chip ${v.sentiment > 0.15 ? 'g' : v.sentiment < -0.15 ? 'r' : ''}">${a} sentiment ${sgnN(v.sentiment)}${v.risk >= 0.3 ? ` · rischio ${nf(v.risk * 100, 0)}%` : ''}</span>`).join('') : '';
      const cx = [ctx.global && `mercato 24h ${sgnN(ctx.global.mcapChange24h, 1)}%`, ctx.tvl && ctx.tvl.Solana && `TVL Solana ${sgnN(ctx.tvl.Solana.ch1d, 1)}%`, ctx.lsr && ctx.lsr.SOL && `long/short SOL ${nf(ctx.lsr.SOL.ratio, 2)}`].filter(Boolean).map((t) => `<span class="rs-chip">${t}</span>`).join('');
      const heads = n && n.latest ? n.latest.slice(0, full ? 6 : 2).map((h) => `<div class="md-row"><span class="kn-dot ${h.risk ? 'r' : h.sentiment > 0 ? 'g' : h.sentiment < 0 ? 'r' : ''}"></span><span>${esc(h.title)}</span><small class="mu">${esc(h.source)}</small></div>`).join('') : '';
      const hms = (t) => new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const every = n && n.intervalSec ? (n.intervalSec >= 60 ? `${nf(n.intervalSec / 60, n.intervalSec % 60 ? 1 : 0)} min` : `${n.intervalSec} s`) : '90 s';
      web = `<div class="lbl kn-t">Notizie crypto · lette ogni ${every}</div>${n ? `<div class="mu rs-up">ultimo controllo ${hms(n.lastCheck || n.t)} · ultimo titolo nuovo ${hhmm(n.lastNew || n.t)} · ${n.count} titoli (24h) da ${n.sources.length} fonti</div>` : ''}<div class="rs-chips">${as}${cx}</div>${heads}`;
    }
    const note = full ? '<p class="note">Le correzioni sono piccole e graduali: stop ×0,8–1,3, target ×1–1,4, selettività 0–3, pause di 2–6 ore. Se dopo 6 trade vanno peggio di prima vengono annullate. Non cambiano mai la leva (minimo 5x), il margine per operazione, lo stop prima della liquidazione o il kill switch. Le notizie si leggono ogni 90 secondi da 6 feed RSS gratuiti (solo i titoli nuovi vengono valutati). Il sentiment è un conteggio di parole nei titoli: un indizio, non una previsione.</p>' : '';
    return head + errs + les + cor + tune + web + note;
  }
  let lastMdH = '';
  function renderMentor(s) { const h = mentorHtml(s.mentor, s.research, false); if (h !== lastMdH) { lastMdH = h; $('#mentorDiary').innerHTML = h; } }
  let lastRsH = '';
  function renderResearch(s) { const h = researchHtml(s.research, false); if (h !== lastRsH) { lastRsH = h; $('#research').innerHTML = h; } }
  let lastKnH = '';
  function renderKnowledge(s) { const h = knowledgeHtml(s.knowledge, false); if (h !== lastKnH) { lastKnH = h; $('#know').innerHTML = h; } }

  // ---------- agenti (Mentore)
  function agentSheet(id) {
    const draw = () => {
      const a = S.agents.find((z) => z.id === id);
      const lines = S.log.filter((l) => l.agent === id).slice(-12).reverse();
      return `<div class="row"><span class="ic" style="width:42px;height:42px;border-radius:50%;display:grid;place-items:center;background:${a.color}">${ICONS[a.icon] || ''}</span><div><h4>${a.id}</h4><div class="mu" style="font-size:13px">${esc(a.role)} · ${a.count} ${a.unit}</div></div></div>
      ${id === 'MENTORE' ? `<div class="glass know research" style="margin-top:14px"><div class="lbl kn-t">Diario del Mentore</div>${mentorHtml(S.mentor, S.research, true)}</div><div class="glass know" style="margin-top:12px">${knowledgeHtml(S.knowledge, true)}</div><div class="glass know research" style="margin-top:12px"><div class="lbl kn-t">Strategie studiate dal Mentore</div>${researchHtml(S.research, true)}</div>` : ''}
      <div class="glass" style="margin-top:14px"><div class="lbl">Decisione attuale</div><div style="margin-top:6px;font-size:15px;line-height:1.45">${esc(a.last ? a.last.text : 'In attesa…')}</div></div>
      <div class="grp"><span class="lbl">Ultime azioni</span><div class="console mono" style="height:auto;max-height:260px">${lines.map(logLine).join('') || '<div>nessuna azione registrata</div>'}</div></div>
      <div class="btns"><button class="btn ghost" data-close>Chiudi</button></div>`;
    };
    openSheet(draw, null, true);
  }


  // ---------- SALA OPERATIVA: schede, trader, analisti, segnali
  const TABS = { home: '#vHome', board: '#vBoard', pos: '#vPos', wallet: '#vWallet', set: '#vSet' };
  let boardFilter = 'ok';
  function setTab(t) {
    if (t === 'trader' || t === 'anal') t = 'board';
    if (!TABS[t]) t = 'home'; tab = t;
    for (const [k, sel] of Object.entries(TABS)) { const el = $(sel); if (el) el.classList.toggle('hidden', k !== t); }
    $$('#nav [data-tab]').forEach((b) => { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
    window.scrollTo(0, 0);
    try { sessionStorage.setItem('sb_tab', t); } catch {}
    if (t !== 'set' && typeof repShown !== 'undefined' && repShown) { repShown = null; const rk = $('#repKey'); if (rk) rk.innerHTML = ''; }
    if (t === 'set' && S) { renderCopyRules(S); renderRepKey(); }
    if (t === 'board' && S) renderBoard(S);
  }
  $('#nav').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (g) setTab(g.dataset.go); });
  const desk = () => (S && S.desk) || { execs: [], analysts: [], feed: [], coins: [], corrections: [], risk: {} };
  const execOf = (id) => desk().execs.find((x) => x.id === id) || null;
  const anOf = (id) => desk().analysts.find((x) => x.id === id) || null;
  const botOf = (id) => execOf(id) || anOf(id);
  const botName = (id) => { const b = botOf(id); return b ? b.name : null; };
  const pnlCls = (v) => (v > 1e-9 ? 'mint' : v < -1e-9 ? 'red' : 'mu');
  const pct0 = (x) => (x == null ? '—' : nf(x, 0) + '%');
  const setH = (el, h) => { if (el && el.dataset.h !== h) { el.dataset.h = h; el.innerHTML = h; } };
  const sideTag = (side, lev) => `<span class="side ${side === 'SHORT' ? 'short' : 'long'}">${side === 'SHORT' ? '▼ SHORT' : '▲ LONG'}${lev ? ' ' + lev + 'x' : ''}</span>`;
  const xTag = (id, p) => { if (p && p.copy) return `<span class="who">${esc(p.copy.username || (p.copy.wallet||'').slice(0,4)+'…')}</span>`; const x = execOf(id); return x ? `<span class="who" style="--h:${x.hue}">${esc(x.name)}</span>` : (id === 'copy' ? '<span class="who">copia</span>' : ''); };
  function execStatus(x) {
    if (x.paused) return { t: 'in pausa', c: 'mu' };
    if (x.resting) return { t: `ricalibrazione fino alle ${hhmm(x.resting)}`, c: 'amber' };
    if (!S.trading) return { t: 'fermo · premi Avvia', c: 'mu' };
    if (desk().breaker) return { t: 'limite giornaliero: nessun nuovo ingresso', c: 'red' };
    return { t: x.open ? `${x.open} ${x.open === 1 ? 'posizione' : 'posizioni'} · cerca altri ingressi` : 'cerca ingressi', c: 'mint' };
  }
  const voteChips = (yes, no) => `${(yes || []).map((id) => `<span class="vc y">${esc((anOf(id) || {}).icon || '')} ${esc(botName(id) || id)}</span>`).join('')}${(no || []).map((id) => `<span class="vc n">${esc((anOf(id) || {}).icon || '')} ${esc(botName(id) || id)}</span>`).join('')}`;
  function decisionHtml(d) {
    if (!d) return '<div class="mu small">Nessuna decisione ancora.</div>';
    const head = d.kind === 'open' ? `✅ <b>Aperto</b> ${sideTag(d.side, d.lev)} <b>$${esc(d.symbol)}</b>` : `⏳ <b>In attesa</b> · miglior candidato $${esc(d.symbol)} ${esc(d.side || '')}`;
    const sc = d.score != null ? `<div class="cbar"><i style="width:${Math.max(0, Math.min(100, d.score * 100))}%"></i>${d.thr != null ? `<b style="left:${Math.min(100, d.thr * 100)}%"></b>` : ''}</div><div class="mu small">consenso ${nf(d.score * 100, 0)}%${d.thr != null ? ` · soglia ${nf(d.thr * 100, 0)}%` : ''} · ${hhmm(d.t)}</div>` : '';
    return `<div class="dec-h">${head}</div>${sc}${(d.yes && d.yes.length) || (d.no && d.no.length) ? `<div class="vcs">${voteChips(d.yes, d.no)}</div>` : ''}`;
  }
  function renderRisk(s) {
    const r = desk().risk || {}; const br = desk().breaker; const c = s.cfg;
    const m = (lbl, val, cur, max, sub, warn) => { const p = max > 0 ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0; return `<div class="rk${warn || (warn !== false && p >= 90) ? ' rk-w' : ''}"><span>${lbl}</span><b>${val}</b><div class="rb"><i style="width:${p}%"></i></div><small>${sub}</small></div>`; };
    const dl = Math.max(0, -(r.dayPnlPct || 0));
    const h = m('Posizioni', `${r.open || 0}/${c.maxOpen}`, r.open || 0, c.maxOpen, 'aperte ora')
      + m('Esposizione', pct0(r.exposurePct), r.exposurePct || 0, c.maxExposurePct, `max ${c.maxExposurePct}% (margine × leva)`)
      + m('Per operazione', `≤ ${c.maxTradePct}%`, c.maxTradePct, 20, 'del capitale, scala col consenso', false)
      + m('Perdita oggi', `${nf(dl, 1)}%`, dl, c.dailyLossPct, `limite ${c.dailyLossPct}%`, !!br);
    setH($('#riskStrip'), h + (br ? `<div class="rbrk">⛔ Limite di perdita giornaliera raggiunto (−${nf(br.pct, 1)}%): nessun nuovo ingresso fino a domani. Le posizioni aperte restano protette da stop e target.</div>` : ''));
  }
  function renderHomeExecs(s) {
    const h = desk().execs.map((x) => { const st = execStatus(x); return `<button class="glass xm" data-exec="${esc(x.id)}" style="--h:${x.hue}" type="button">
      <div class="xm-h"><span class="xav">${esc(x.name[0])}</span><span><b>${esc(x.name)}</b><small>${esc(x.role)}</small></span></div>
      <div class="xm-v ${pnlCls(x.pnl)}">${money(x.pnl)}</div>
      <div class="xm-s"><span>${x.winRate == null ? '—' : nf(x.winRate, 0) + '%'} vinte</span><span>${x.open} aperte</span></div>
      <div class="xm-st ${st.c}"><i></i>${esc(st.t)}</div></button>`; }).join('');
    setH($('#homeExecs'), h);
  }
  function posCard(p, s, mini) {
    const d = s.base === 'SOL' ? 4 : 2; const sh = p.side === 'SHORT'; const pp = sh || p.perp; const px = (x) => (x == null ? '—' : x >= 100 ? nf(x, 0) : x >= 1 ? nf(x, 2) : nf(x, 6));
    const lo = p.stop != null ? p.stop : p.sl, hi = p.next != null ? p.next : p.tp;
    const span = hi - lo; const k = span !== 0 && p.price ? Math.max(0, Math.min(1, (p.price - lo) / span)) : 0.5;
    const sgnP = (x) => (x >= 0 ? '+' : '−') + nf(Math.abs(x), 1) + '%';
    const cur = pp ? '$' : '';
    if (mini) return `<div class="hp" data-pid="${esc(p.id)}"><span class="hp-s"><b>$${esc(p.symbol)}</b> ${sideTag(p.side, p.lev || 1)} ${xTag(p.bot, p)}</span><span class="hp-v ${pnlCls(p.pnl)}">${p.pnl >= 0 ? '+' : ''}${nf(p.pnl, d)}<small>${nf(p.pnlPct, 2)}%</small></span></div>`;
    return `<div data-pid="${esc(p.id)}" class="pcard${sh ? ' isShort' : ''}${pp && (p.lev || 1) >= 5 ? ' hiLev' : ''}">
      <div><div class="sym">$${esc(p.symbol)} ${sideTag(p.side, p.lev || 1)} ${xTag(p.bot, p)}</div>
        <div class="sub2">${pp ? `margine ${nf(p.costBase, d)} ${s.base} · esposizione $${nf(p.sizeUsd, 2)}` : `investiti ${nf(p.costBase, d)} ${s.base}`} · ${hhmm(p.openedAt)}${p.consensus != null ? ` · consenso ${nf(p.consensus * 100, 0)}%` : ''}${p.sigOpen ? ` · <a href="https://solscan.io/tx/${esc(p.sigOpen)}" target="_blank" rel="noopener">tx</a>` : ''}</div></div>
      <div class="pnl ${p.pnl >= 0 ? 'mint' : 'red'}">${p.pnl >= 0 ? '+' : ''}${nf(p.pnl, d)}<div class="sub2">${nf(p.pnlPct, 2)}%</div></div>
      <div class="pg" style="grid-column:1/3"><span><small>Ingresso</small><b>${cur}${px(p.entryPrice)}</b></span><span><small>Attuale</small><b>${cur}${px(p.price)}</b></span><span><small>Stop</small><b class="red">${cur}${px(lo)}</b></span><span><small>Target</small><b class="mint">${cur}${px(hi)}</b></span></div>
      ${pp ? `<div class="sub2 liq" style="grid-column:1/3">☠️ liquidazione $${px(p.liqPrice)} (${sgnP(((p.liqPrice - p.entryPrice) / p.entryPrice) * 100)}) · commissioni $${nf(p.perpFeesUsd || 0, 3)}</div>` : ''}
      ${p.partialsN ? `<div class="sub2 pp" style="grid-column:1/3">💰 ${p.partialsN} ${p.partialsN === 1 ? 'presa parziale' : 'prese parziali'} (${p.soldPct}% ${sh ? 'ricomprato' : 'venduto'}) · incassato ${p.realizedPart >= 0 ? '+' : ''}${nf(p.realizedPart, d)} ${s.base}</div>` : ''}
      <div class="rng" title="stop → prossimo obiettivo"><i style="left:calc(${k * 100}% - 1px)"></i></div>
      <div class="sub2">${p.stopKind === 'trailing' ? '🪜 trailing' : p.stopKind === 'pareggio' ? '🛡 pareggio' : 'stop'} ${p.stopPct != null ? sgnP(p.stopPct) : '−' + nf(p.slPct, 1) + '%'}</div><div class="sub2" style="text-align:right">${p.nextLabel ? esc(p.nextLabel) + ' ' + sgnP(p.nextPct) : 'target +' + nf(p.tpPct, 1) + '%'} <button class="chip cl" data-closepos="${esc(p.id)}">Chiudi</button></div></div>`;
  }
  function feedItem(f) {
    const who = botOf(f.who); const isX = !!execOf(f.who);
    const ic = isX ? `<span class="xav sm" style="--h:${who.hue}">${esc(who.name[0])}</span>` : `<span class="fi-ic">${esc(who ? who.icon : '•')}</span>`;
    const body = f.kind === 'close' ? `<b>${esc(who ? who.name : f.who)}</b> ha chiuso <b>$${esc(f.symbol)}</b> <span class="${pnlCls(f.pnl)}">${money(f.pnl)}</span>`
      : f.kind === 'open' ? `<b>${esc(who ? who.name : f.who)}</b> apre ${sideTag(f.side, f.lev)} <b>$${esc(f.symbol)}</b> · consenso ${nf((f.score || 0) * 100, 0)}%`
        : `<b>${esc(who ? who.name : f.who)}</b> ${sideTag(f.side)} <b>$${esc(f.symbol)}</b> <span class="mu">· ${nf((f.conf || 0) * 100, 0)}% · ${esc(f.text || '')}</span>`;
    return `<div class="fi ${f.kind}">${ic}<span class="fi-t">${body}</span><small>${hhmm(f.t)}</small></div>`;
  }
  function renderFeed(s) {
    const f = desk().feed || [];
    setH($('#feedHome'), f.slice(0, 6).map(feedItem).join('') || '<div class="empty">Nessun segnale ancora: premi Avvia, gli analisti scansionano ogni 10 s.</div>');
    setH($('#feed'), f.slice(0, 30).map(feedItem).join('') || '<div class="empty">Nessun segnale ancora.</div>');
    $('#feedN').textContent = f.length ? `ultimi ${Math.min(30, f.length)}` : '';
  }
  // TREND 2–4H: scheda della strategia (timeframe, segnale/trend per cripto, prossimo controllo)
  function trendCard(s) {
    const t = s.trend; if (!t) return ''; const as = t.assets || [];
    const hm = (ms) => (ms ? new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '—');
    const row = (q) => !q.ready ? `<div class="kv"><span><b>${esc(q.asset)}</b> <small class="mu">${q.kind === 'perp' ? 'Alpha' : 'Omega'}</small></span><span class="mu">${esc(q.err || 'in caricamento')}</span></div>`
      : `<div class="kv"><span><b>${esc(q.asset)}</b> <small class="mu">${q.kind === 'perp' ? 'Alpha · perps' : 'Omega · spot'} · ATR ${nf(q.atrPct, 1)}%</small></span><span class="${q.signal ? 'mint' : q.trend === 'rialzo' ? 'mint' : q.trend === 'ribasso' ? 'red' : 'mu'}">${q.signal ? `<b>segnale ${q.signal === 'SHORT' ? 'SHORT ▼' : 'LONG ▲'}</b>` : esc(q.trend)}</span></div>`;
    return `<section class="glass xc" id="trendCard"><div class="row"><b>📈 Strategia TREND 2–4H</b><span class="sp"></span><small class="mu">candele a 4h</small></div>
      <p class="note">Alpha: incrocio EMA 20/100 · Omega: EMA 10/30, sempre nel verso della EMA 200. Rischio ~${s.cfg.riskPerTradePct}% del capitale per operazione. Prossimo controllo: <b>${hm(t.nextCheck)}</b> (alla chiusura della candela a 4h).</p>
      <div class="grp">${as.map(row).join('') || '<div class="empty">Candele a 4 ore in caricamento.</div>'}</div>
      <p class="note">Backtest fuori campione (walk-forward, costi inclusi): profit factor 1,11, +7,6% in 12 mesi, drawdown 22%, 2 trimestri su 4 in perdita. Strategia rischiosa: nessun guadagno è garantito.</p></section>`;
  }
  function renderExecs(s) {
    const d = s.base === 'SOL' ? 4 : 2;
    const h = desk().execs.map((x) => { const st = execStatus(x); const ps = s.positions.filter((p) => p.bot === x.id);
      return `<section class="glass xc" style="--h:${x.hue}">
        <div class="xc-h"><span class="xav lg">${esc(x.name[0])}</span><div class="xc-n"><h4>${esc(x.name)}</h4><div class="mu small">${esc(x.role)}</div></div><span class="sp"></span>
          <button class="tgl ${x.paused ? '' : 'on'}" data-xpause="${esc(x.id)}" role="switch" aria-checked="${x.paused ? 'false' : 'true'}" aria-label="${esc(x.name)} attivo"><i></i></button></div>
        <div class="xm-st ${st.c}"><i></i>${esc(st.t)}</div>
        ${x.note ? `<div class="bs-note">🔧 ${esc(x.note)}</div>` : ''}
        <div class="grid3"><div class="cell"><span>PnL</span><b class="${pnlCls(x.pnl)}">${money(x.pnl)}</b></div><div class="cell"><span>Vincenti</span><b>${x.winRate == null ? '—' : nf(x.winRate, 0) + '%'}</b></div><div class="cell"><span>Trade</span><b>${x.trades}</b></div>
          <div class="cell"><span>Aperte</span><b>${x.open}</b></div><div class="cell"><span>Esposizione</span><b>${money(x.exposure, false)}</b></div><div class="cell"><span>Soglia</span><b>${nf(x.thr * 100, 0)}%</b></div></div>
        <div class="grp"><span class="lbl">Ultima decisione</span><div class="dec">${decisionHtml(x.decision)}</div></div>
        ${mindHtml(x.id, true)}
        <div class="grp"><span class="lbl">Posizioni di ${esc(x.name)}</span><div class="hpos">${ps.map((p) => posCard(p, s, true)).join('') || '<div class="empty">Nessuna posizione aperta.</div>'}</div></div>
        ${x.history.length ? `<div class="grp"><span class="lbl">Ultime chiuse</span>${x.history.slice(0, 5).map((t) => `<div class="kv"><span>${hhmm(t.closedAt)} <b>$${esc(t.symbol)}</b> <small class="mu">${t.side === 'SHORT' ? '▼' : '▲'}${t.lev > 1 ? ' ' + t.lev + 'x' : ''} · ${esc(t.reason || '')}</small></span><b class="${pnlCls(t.pnl)}">${t.pnl >= 0 ? '+' : ''}${nf(t.pnl, d)}</b></div>`).join('')}</div>` : ''}
        <p class="note">${s.cfg.trendOn ? (x.id === 'alpha' ? `Alpha entra solo sui segnali TREND 4h di SOL, BTC, ETH (long e short con leva). Stop a 4 ATR, trailing a 8 ATR dopo +1R, nessuno stop a tempo. Allo stop perdi circa il ${s.cfg.riskPerTradePct}% del capitale (margine mai oltre il ${s.cfg.maxTradePct}%). Gli analisti a 1 minuto sono solo informativi.` : `Omega compra spot (solo long) le cripto CORE sui segnali TREND 4h. Stop a 1,5 ATR, trailing a 8 ATR dopo +1R. Allo stop perdi circa il ${s.cfg.riskPerTradePct}% del capitale (spot: mai oltre il ${s.cfg.maxTradePct}% del capitale); anti-truffa sempre attivi.`) : `${esc(x.desc)} Entra con almeno ${x.minAgree} analisti d'accordo e consenso ≥ ${nf(x.thr * 100, 0)}%. Margine = fino al ${s.cfg.maxTradePct}% del capitale × forza del consenso (40–100%).`}</p>
      </section>`; }).join('');
    setH($('#execs'), (s.cfg.trendOn ? trendCard(s) : '') + h);
  }
  function renderAnalysts(s) {
    const h = desk().analysts.map((a) => { const g = a.signal; const w = a.weight || 1;
      return `<button class="glass an${a.paused ? ' off' : ''}${g ? ' sig ' + (g.side === 'SHORT' ? 'dn' : 'up') : ''}" data-an="${esc(a.id)}" role="listitem" type="button">
        <div class="an-h"><span class="an-ic">${esc(a.icon)}</span><b>${esc(a.name)}</b></div>
        <div class="an-s">${a.paused ? '<span class="mu">in pausa</span>' : g ? `${g.side === 'SHORT' ? '▼' : '▲'} <b>$${esc(g.symbol)}</b> <span>${nf(g.conf * 100, 0)}%</span>` : '<span class="mu">nessun segnale</span>'}</div>
        <div class="cbar sm"><i style="width:${g && !a.paused ? g.conf * 100 : 0}%"></i></div>
        <div class="an-f"><span>successo ${a.hitRate == null ? '—' : nf(a.hitRate, 0) + '%'}</span><span class="${w > 1.02 ? 'mint' : w < 0.98 ? 'red' : ''}">peso ${nf(w, 2)}</span></div>
        <div class="an-br">${esc(brainLine(a.mind))}</div></button>`; }).join('');
    setH($('#anGrid'), h);
  }
  function renderMentorBox(s) {
    const g = desk(); const ins = g.insight; const corr = g.corrections || [];
    $('#mInsight').textContent = corr.length ? corr.map((c) => c.text).filter(Boolean)[0] || 'Correzioni in corso' : ins ? ins.text : (s.entryBlock || 'Il Mentore osserva: aggiorna i pesi degli analisti a ogni trade chiuso e legge le notizie ogni 90 s.');
    $('#mT').textContent = ins ? hhmm(ins.t) : '';
    $('#mCard').classList.toggle('alert', corr.length > 0);
    $('#mCoins').textContent = (g.coins || []).length ? `Radar: ${g.coins.map((c) => (c.meme ? '🐸' : '') + c.symbol).join(' · ')}` : '';
    const ch = corr.length ? corr.map((c) => { const x = execOf(c.bot); return `<div class="kv"><span>${xTag(c.bot)} <b>${esc(x ? x.name : c.bot)}</b></span><span class="mu">${esc(c.resting ? 'pausa di 2 min' : 'più selettivo')}</span></div><div class="mu small">${esc(c.text)}</div>`; }).join('') : '<div class="empty">Nessuna correzione in corso.</div>';
    setH($('#mCorr'), ch);
    const n = s.research && s.research.news;
    const nh = n && n.latest && n.latest.length ? n.latest.slice(0, 6).map((x) => `<a class="nw" href="${esc(/^https:\/\//.test(x.link || '') ? x.link : '#')}" target="_blank" rel="noopener noreferrer"><span class="nw-s ${x.sentiment > 0.15 ? 'mint' : x.sentiment < -0.15 ? 'red' : 'mu'}">${x.sentiment > 0.15 ? '▲' : x.sentiment < -0.15 ? '▼' : '•'}</span><span><b>${esc(x.title)}</b><small class="mu">${esc(x.source || '')}${x.t ? ' · ' + hhmm(x.t) : ''}${x.assets && x.assets.length ? ' · ' + esc(x.assets.join(', ')) : ''}${x.risk > 0.3 ? ' · ⚠️ rischio' : ''}</small></span></a>`).join('') : '<div class="empty">Nessuna notizia recente.</div>';
    setH($('#news'), nh);
    $('#newsT').textContent = n && n.lastCheck ? `ogni 90 s · ultimo controllo ${hhmm(n.lastCheck)}` : 'ogni 90 s';
  }
  // rischio regolabile direttamente (cursori): margine max per operazione, posizioni, esposizione, perdita giornaliera
  const RISK = [
    { k: 'maxTradePct', l: 'Margine massimo per operazione', min: 1, max: 20, step: 1, f: (v) => v + '% del capitale', n: 'Tetto rigido 20%. Con TREND 2–4H il trader ne usa la parte che serve per il rischio per operazione; senza, dal 40% al 100% in base al consenso.' },
    { k: 'riskPerTradePct', l: 'Rischio per operazione (TREND 2–4H)', min: 0.5, max: 3, step: 0.5, f: (v) => '≈ ' + String(v).replace('.', ',') + '% del capitale allo stop', n: 'Predefinito 1%. Alpha e Omega dimensionano ogni trade così che, se tocca lo stop, perdi circa questa quota del capitale (mai oltre il margine massimo del 20%).' },
    { k: 'maxOpen', l: 'Posizioni aperte insieme', min: 1, max: 15, step: 1, f: (v) => v + ' posizioni', n: 'Leva e short solo su SOL/BTC/ETH (una per mercato); le altre sono spot 1x long.' },
    { k: 'maxExposurePct', l: 'Esposizione totale massima', min: 50, max: 1000, step: 50, f: (v) => v + '% del capitale', n: 'Somma di margine × leva di tutte le posizioni. Oltre, il trade viene ridotto o bloccato.' },
    { k: 'dailyLossPct', l: 'Limite di perdita giornaliera', min: 1, max: 50, step: 1, f: (v) => '−' + v + '% in un giorno', n: 'Raggiunto il limite, nessun nuovo ingresso fino a domani (le posizioni aperte restano protette dagli stop).' },
  ];
  let riskDirty = false;
  function riskNote(c) {
    const lev = c.leverage || 5; const dist = (S.shorts && S.shorts.liqDist && S.shorts.liqDist[lev]) || 100 / lev; const stop = Math.min(6, dist * 0.4); // stop ATR, mai oltre il 6% né oltre il 40% della distanza dalla liquidazione
    return `Esempio con ${lev}x: margine ${c.maxTradePct}% → esposizione ${c.maxTradePct * lev}% del capitale; lo stop resta entro ${nf(stop, 1)}% (max 6% e mai oltre il 40% della distanza dalla liquidazione), quindi il rischio massimo per operazione è circa ${nf((c.maxTradePct * lev * stop) / 100, 1)}% del capitale (di solito meno: lo stop dipende dalla volatilità). Con ${c.maxOpen} posizioni il rischio si somma.`;
  }
  function renderRiskForm(s, force) {
    const box = $('#riskForm'); if (!box || (riskDirty && !force)) return;
    if (force) riskDirty = false;
    const c = s.cfg;
    const h = RISK.map((r) => `<label class="rs"><span class="rs-l">${r.l}<b data-rv="${r.k}">${r.f(c[r.k])}</b></span><input type="range" data-rk="${r.k}" min="${r.min}" max="${r.max}" step="${r.step}" value="${c[r.k]}" aria-label="${esc(r.l)}"><small>${r.n}</small></label>`).join('')
      + `<p class="note" id="riskEx">${riskNote(c)}</p><div class="btns"><button class="btn pri" id="riskSave" type="button" disabled>Salva rischio</button></div><div class="err" id="riskErr"></div>`;
    if (box.dataset.h !== h) { box.dataset.h = h; box.innerHTML = h; }
  }
  $('#riskForm').addEventListener('input', (e) => {
    const i = e.target.closest('[data-rk]'); if (!i) return; riskDirty = true;
    const r = RISK.find((x) => x.k === i.dataset.rk); $(`[data-rv="${r.k}"]`).textContent = r.f(Number(i.value));
    const c = { ...S.cfg }; $$('[data-rk]').forEach((x) => { c[x.dataset.rk] = Number(x.value); }); $('#riskEx').textContent = riskNote(c);
    $('#riskSave').disabled = false;
  });
  $('#riskForm').addEventListener('click', async (e) => {
    if (!e.target.closest('#riskSave')) return; const btn = $('#riskSave'); btn.disabled = true; $('#riskErr').textContent = '';
    const patch = {}; $$('[data-rk]').forEach((x) => { patch[x.dataset.rk] = Number(x.value); });
    try { await api('/api/config', patch); riskDirty = false; toast('✅ Rischio aggiornato'); S = await api('/api/state'); render(S); renderRiskForm(S, true); }
    catch (er) { $('#riskErr').textContent = er.message; btn.disabled = false; }
  });
  ($('#homeExecs')||{addEventListener(){}}).addEventListener('click', (e) => { if (e.target.closest('[data-exec]')) setTab('trader'); });
  $('#execs').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-xpause]'); if (!t) return;
    const x = execOf(t.dataset.xpause); if (!x) return; const paused = !x.paused; t.disabled = true;
    try { await api('/api/bot/pause', { id: x.id, paused }); x.paused = paused; toast(paused ? `⏸ ${x.name} in pausa (le posizioni aperte restano gestite)` : `▶ ${x.name} di nuovo al lavoro`); renderExecs(S); renderHomeExecs(S); }
    catch (er) { toast(er.message); } finally { t.disabled = false; }
  });
  $('#anGrid').addEventListener('click', (e) => { const b = e.target.closest('[data-an]'); if (b) analystSheet(b.dataset.an); });
  $('#know').addEventListener('click', () => agentSheet('MENTORE'));
  $('#research').addEventListener('click', () => agentSheet('MENTORE'));
  $('#mentorDiary').addEventListener('click', () => agentSheet('MENTORE'));
  ($('#mCard')||{addEventListener(){}}).addEventListener('click', () => setTab('anal'));
  // ---------- Ritmo (Prudente / Normale / Aggressivo)
  const PACES = [
    ['prudente', 'Prudente', 'Giro ogni 15 s · max 3 ingressi per giro (2 per trader) · soglie Alpha 26%/3, Omega 34%/3 · pausa 10 min sulla stessa cripto'],
    ['normale', 'Normale', 'Giro ogni 10 s · max 4 ingressi per giro (3 per trader) · soglie Alpha 22%/2, Omega 30%/3 · pausa 5 min sulla stessa cripto'],
    ['aggressivo', 'Aggressivo', 'Giro ogni 5 s · max 6 ingressi per giro (4 per trader) · soglie Alpha 18%/2, Omega 25%/2 · pausa 2 min sulla stessa cripto · radar più largo e a rotazione · pause del Mentore dimezzate'],
  ];
  function renderPace(s) {
    const box = $('#paceBox'); if (!box || !s) return; const cur = s.cfg.pace || 'aggressivo'; const P = PACES.find((x) => x[0] === cur) || PACES[2];
    const h = `<div class="chips" role="radiogroup" aria-label="Ritmo">${PACES.map(([k, l]) => `<button type="button" class="chip ${k === cur ? 'on' : ''}" data-pace="${k}" role="radio" aria-checked="${k === cur}">${l}</button>`).join('')}</div>
      <p class="note">${esc(P[2])}.</p><p class="note">Più veloce = più operazioni, non più sicure: stop, tetto 20% per operazione, limite di perdita giornaliera, kill switch e controlli anti-truffa restano identici in ogni Ritmo.</p>`;
    if (box.dataset.h !== h) { box.dataset.h = h; box.innerHTML = h; }
  }
  $('#paceBox').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pace]'); if (!b || b.classList.contains('on')) return; b.disabled = true;
    try { await api('/api/config', { pace: b.dataset.pace }); S = await api('/api/state'); render(S); renderPace(S); renderRiskForm(S, true); toast(`⚡ Ritmo: ${b.textContent}`); }
    catch (er) { toast(er.message); b.disabled = false; }
  });
  // ---------- chiave resoconto (sola lettura)
  let repShown = null;
  const when = (t) => (t ? new Date(t).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'mai');
  async function renderRepKey() {
    const box = $('#repKey'); if (!box) return; let st = { active: false };
    try { st = await api('/api/report-key'); } catch { return; }
    box.innerHTML = `<p class="note">Una chiave che permette <b>solo di leggere</b> un resoconto (capitale, guadagni, operazioni di oggi, posizioni aperte, copytrading e trader seguiti, stato). Non può comprare, vendere, prelevare né cambiare nulla, e non vede wallet né chiavi.</p>
      ${repShown ? `<div class="card"><span class="lbl">La tua chiave (mostrata UNA sola volta)</span><code class="tok" id="repTok">${esc(repShown)}</code><div class="btns"><button class="btn pri" id="repCopy" type="button">Copia chiave</button></div><p class="note amber">Copiala ora: dopo aver chiuso questa pagina non si potrà più rivedere (sul server resta solo un'impronta cifrata).</p></div>` : ''}
      <div class="kv"><span>Stato</span><b class="${st.active ? 'mint' : ''}">${st.active ? 'attiva' : 'nessuna chiave'}</b></div>
      ${st.active ? `<div class="kv"><span>Creata</span><b>${when(st.created)}</b></div><div class="kv"><span>Ultimo uso</span><b>${when(st.lastUsed)}</b></div>` : ''}
      <div class="btns"><button class="btn ${st.active ? 'ghost' : 'pri'}" id="repGen" type="button">${st.active ? 'Nuova chiave (sostituisce la vecchia)' : 'Genera chiave resoconto'}</button>${st.active ? '<button class="btn dan" id="repRevoke" type="button">Revoca</button>' : ''}</div><div class="err" id="repErr"></div>`;
  }
  $('#repKey').addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'repCopy') { try { await navigator.clipboard.writeText(repShown); toast('📋 Chiave copiata'); } catch { const r = document.createRange(); r.selectNodeContents($('#repTok')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Tieni premuto per copiare'); } return; }
    if (t.id === 'repGen') { t.disabled = true; try { const r = await api('/api/report-key', {}); repShown = r.token; await renderRepKey(); toast('🔑 Chiave creata: copiala adesso'); } catch (er) { $('#repErr').textContent = er.message; t.disabled = false; } return; }
    if (t.id === 'repRevoke') { if (!confirm('Revocare la chiave resoconto? Chi la usa non potrà più leggere il resoconto.')) return; t.disabled = true; try { await api('/api/report-key/revoke', {}); repShown = null; await renderRepKey(); toast('Chiave revocata'); } catch (er) { $('#repErr').textContent = er.message; t.disabled = false; } }
  });
  $('#logoutBtn').addEventListener('click', async () => { try { await api('/api/auth/logout', {}); } catch {} location.reload(); });

  // scheda di un analista
  function analystSheet(id) {
    const draw = () => {
      const a = anOf(id); if (!a) return '<div class="empty">Analista non trovato</div>';
      const g = a.signal; const items = (desk().feed || []).filter((f) => f.who === id).slice(0, 8);
      return `<div class="bs-h"><span class="an-ic lg">${esc(a.icon)}</span><div><h4>${esc(a.name)}</h4><div class="mu">Guarda: ${esc(a.scope)}</div></div>
        <span class="sp"></span><button class="tgl ${a.paused ? '' : 'on'}" id="aPause" role="switch" aria-checked="${a.paused ? 'false' : 'true'}" aria-label="Analista attivo"><i></i></button></div>
        <p class="note">${esc(a.desc)}</p>
        <div class="grid3"><div class="cell"><span>Successo</span><b>${a.hitRate == null ? '—' : nf(a.hitRate, 0) + '%'}</b></div><div class="cell"><span>Voti valutati</span><b>${a.n}</b></div><div class="cell"><span>Peso</span><b>${nf(a.weight, 2)}</b></div></div>
        <div class="grp"><span class="lbl">Segnale attuale</span><div class="glass pad">${g ? `${sideTag(g.side)} <b>$${esc(g.symbol)}</b> · fiducia ${nf(g.conf * 100, 0)}%<div class="mu small">${esc(g.why)} · ${hhmm(g.t)}</div>` : '<span class="mu">nessun segnale forte ora</span>'}</div></div>
        <div class="grp"><span class="lbl">Ultimi segnali</span><div class="glass feed">${items.map(feedItem).join('') || '<div class="empty">nessuno</div>'}</div></div>
        ${mindHtml(id, true)}
        <p class="note">Il peso parte da 1 e va da 0,4 a 1,6: sale quando il voto dell'analista era giusto sul trade chiuso, scende quando era sbagliato. Un analista in pausa non vota.</p>
        <div class="btns"><button class="btn ghost" data-close>Chiudi</button></div>`;
    };
    openSheet(draw, (body) => {
      const t = $('#aPause', body); if (t) t.addEventListener('click', async () => {
        const a = anOf(id); const paused = !a.paused; t.disabled = true;
        try { await api('/api/bot/pause', { id, paused }); a.paused = paused; toast(paused ? `⏸ ${a.name} non vota più` : `▶ ${a.name} di nuovo al lavoro`); renderAnalysts(S); }
        catch (er) { toast(er.message); } finally { t.disabled = false; }
      });
    }, true);
  }

  // ---------- WALLET: saldo, SOL, indirizzo del bot (QR + copia)
  function renderWallet(s) {
    const real = s.mode === 'REAL';
    $('#heroLbl').textContent = real ? 'Saldo di trading del bot' : 'Saldo simulato';
    tween('wBal', $('#wBal'), s.equity, baseFmt(s)); $('#wEur').textContent = eurNote(s);
    const pct = s.startEquity > 0 ? (s.pnl / s.startEquity) * 100 : 0;
    tween('wPl', $('#wPl'), s.pnl, (v) => `${v >= 0 ? '+ ' : '− '}${baseFmt(s)(Math.abs(v))} (${nf(pct, 1)}%)`);
    $('#wPl').className = s.pnl >= 0 ? 'mint' : 'red';
    $('#roi').textContent = nf(s.roi, 2) + 'x'; $('#roi').classList.toggle('neg', s.roi < 1);
    const sh = s.solHeld || {};
    $('#hSol').textContent = real ? `◎ ${nf(s.wallet.balances ? s.wallet.balances.sol : null, 4)}` : `◎ ${nf(s.solReserve, 4)} sim`;
    $('#hSolLbl').textContent = s.base === 'SOL' ? 'SOL del capitale' : real ? 'SOL in wallet (varia col prezzo, fuori dal capitale)' : 'Riserva SOL simulata per commissioni (fuori dal capitale)';
    $('#hSolPx').textContent = `${sh.eur != null && s.base !== 'SOL' ? '≈ ' + eur(sh.eur) + ' · ' : ''}SOL ${s.solUsd ? nf(s.solUsd, 2) + ' $' : '—'}`;
    const pk = s.wallet.exists ? s.wallet.publicKey : null;
    $('#wAddr').textContent = pk || 'Wallet del bot non ancora creato: tocca «Wallet bot» per crearlo (serve una password).';
    $('#wCopy').classList.toggle('hidden', !pk);
    const sc = $('#wScan'); sc.classList.toggle('hidden', !pk); if (pk) sc.href = `https://solscan.io/account/${encodeURIComponent(pk)}`;
    if (pk !== qrFor) loadQr(pk);
  }
  let qrFor; let qrBusy = false;
  async function loadQr(pk) {
    if (qrBusy) return; qrFor = pk; const img = $('#wQr');
    if (!pk) { img.classList.add('hidden'); img.removeAttribute('src'); return; }
    qrBusy = true;
    try { const r = await api('/api/wallet/qr'); if (r.qr && /^data:image\/png;base64,/.test(r.qr) && r.address === pk) { img.src = r.qr; img.classList.remove('hidden'); } }
    catch { qrFor = undefined; } finally { qrBusy = false; }
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch {}
    const ta = document.createElement('textarea'); ta.value = t; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); return ok;
  }
  $('#wCopy').addEventListener('click', async () => { const pk = S && S.wallet.exists && S.wallet.publicKey; if (!pk) return; toast((await copyText(pk)) ? '📋 Indirizzo del bot copiato' : 'Copia non riuscita: tieni premuto sull\'indirizzo per copiarlo'); });

  // ---------- eventi live
  function onEv(e) {
    const who = e.bot ? botName(e.bot) : null; const tag = who ? ` · ${who}` : '';
    if (e.type === 'log') appendLog(e);
    if (e.type === 'cash') cashFx(e);
    if (e.type === 'correct') toast(`🔧 ${e.text}`);
    if (e.type === 'breaker') toast(`⛔ ${e.text}`, 6000);
    const d = S && S.base === 'SOL' ? 4 : 2; const u = S ? S.base : '';
    if (e.type === 'trade' && e.side === 'PARTIAL') toast(`💰 Presa parziale ${e.pct}% su $${e.symbol}${tag} · ${(e.pnl >= 0 ? '+' : '') + nf(e.pnl, d)} ${u}`);
    else if (e.type === 'trade' && e.side === 'SHORT') toast(`▼ SHORT ${e.lev}x su $${e.symbol}${tag}${e.mode === 'SIM' ? ' (simulato)' : ''}`);
    else if (e.type === 'trade' && e.short) toast(`${(e.pnl || 0) >= 0 ? '✅' : '🔻'} Chiuso $${e.symbol}${tag} · ${(e.pnl >= 0 ? '+' : '') + nf(e.pnl, d)} ${u}`);
    else if (e.type === 'trade') toast(e.side === 'BUY' ? `▲ ${e.lev > 1 ? `LONG ${e.lev}x su` : 'Comprato'} $${e.symbol}${tag}${e.mode === 'SIM' ? ' (simulato)' : ''}` : `${(e.pnl || 0) >= 0 ? '✅' : '🔻'} Venduto $${e.symbol}${tag} · ${(e.pnl >= 0 ? '+' : '') + nf(e.pnl, d)} ${u}`);
  }

  let lastLogT = 0;
  function logLine(l) {
    const cls = l.level === 'warn' ? 'w' : l.level === 'error' ? 'e' : /comprato|venduto/.test(l.text) ? 'tr' : '';
    const t = esc(l.text).replace(/(https:\/\/solscan\.io\/tx\/[A-Za-z0-9]+)/g, '<a href="$1" target="_blank" rel="noopener">Solscan</a>');
    return `<div class="${cls}">${hhmm(l.t)} ${esc(l.agent)}: ${t}</div>`;
  }
  function appendLog(l) {
    if (l.t < lastLogT) return; lastLogT = l.t;
    const c = $('#console'); const stick = c.scrollTop + c.clientHeight >= c.scrollHeight - 20;
    c.insertAdjacentHTML('beforeend', logLine(l));
    while (c.children.length > 200) c.firstChild.remove();
    if (stick) c.scrollTop = c.scrollHeight;
  }

  document.addEventListener('error', (e) => { const t = e.target; if (t && t.tagName === 'IMG' && t.closest('.coin')) t.replaceWith(Object.assign(document.createElement('i'), { className: 'cdot' })); }, true); // logo non disponibile
  const baseFmt = (s) => (v) => (s.base === 'SOL' ? '◎' + nf(v, 4) : nf(v, 2) + ' $');
  const eurNote = (s) => (s.equityEur == null ? '' : s.base === 'SOL' ? `≈ ${eur(s.equityEur)} · il valore in € varia col prezzo di SOL, il capitale in ◎ no` : `≈ ${eur(s.equityEur)} al cambio €/$ di oggi (indicativo)`);
  const money = (v, sign = true) => { const d = S && S.base === 'SOL' ? 4 : 2; return (sign ? (v >= 0 ? '+' : '−') : '') + nf(Math.abs(v || 0), d) + (S && S.base === 'SOL' ? ' ◎' : ' $'); };
  // ---------- render
  let firstRender = true;

  // ---------- MENTE: cervello neurale, pensiero, memoria, ricerca web, progresso
  const mindOf = (id) => (S && S.mind && S.mind.bots && S.mind.bots[id]) || null;
  const pcs = (x) => (x == null ? '—' : nf(x * 100, 0) + '%');
  const ago = (t) => { if (!t) return 'mai'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'ora' : m < 60 ? m + ' min fa' : m < 1440 ? Math.round(m / 60) + ' h fa' : Math.round(m / 1440) + ' g fa'; };
  function brainLine(m) { const b = m && m.brain; if (!b) return ''; return b.ready ? `🧠 v${b.ver} attivo · ${pcs(b.valAcc)} · ${b.samples} es.` : b.samples >= b.minReady && b.lastTrain ? `🧠 v${b.ver} in prova · ${b.samples} es.` : `🧠 in formazione · ${b.samples}/${b.minReady} es.`; }
  function mindHtml(id, full) {
    const m = mindOf(id); if (!m) return '';
    const b = m.brain; const th = m.thought;
    const brain = `<div class="grp"><span class="lbl">🧠 Cervello</span><div class="glass pad mind-b">
      <div class="grid3"><div class="cell"><span>Versione</span><b>v${b.ver}</b></div><div class="cell"><span>Precisione fuori campione</span><b>${pcs(b.valAcc)}</b></div><div class="cell"><span>Esempi</span><b>${b.samples}</b></div>
      <div class="cell"><span>Da trade veri</span><b>${b.trades}</b></div><div class="cell"><span>Da storico</span><b>${b.replay}</b></div><div class="cell"><span>Allenamenti</span><b>${b.trainings}</b></div></div>
      <div class="mu small">${b.ready ? `Influenza attiva: ${nf(b.edge * 100, 0)}% del massimo (${id === 'alpha' || id === 'omega' ? '±5 punti di consenso' : '±20% di fiducia'}). Livello da battere: ${pcs(b.valMaj)} (la risposta più frequente).` : (b.samples >= b.minReady && b.lastTrain ? `Influenza spenta: in validazione non batte ancora la risposta più frequente (${pcs(b.valMaj)}). Continua ad allenarsi.` : `Influenza spenta finché non ha ${b.minReady} esempi e non batte in validazione la risposta più frequente.`)} Ultimo allenamento: ${ago(b.lastTrain)}${b.rollbacks ? ` · ${b.rollbacks} ripristini automatici` : ''}.</div>
      ${full ? `<div class="btns two"><button class="btn ghost" data-blab="${esc(id)}" type="button">🧪 Prova sfidanti ora</button><button class="btn ghost" data-broll="${esc(id)}" type="button">↩ Versione precedente</button></div>` : ''}</div></div>`;
    const think = `<div class="grp"><span class="lbl">💭 Pensiero</span><div class="glass pad think">${th ? `<div>${esc(th.text)}</div><div class="mu small">${esc(th.symbol || '')} · ${hhmm(th.t)}</div>` : '<span class="mu">Ancora nessun ragionamento: premi Avvia.</span>'}</div></div>`;
    const mem = `<div class="grp"><span class="lbl">📚 Memoria (${m.memN} lezioni)</span><div class="glass pad">${m.memory.length ? m.memory.map((l) => `<div class="les ${l.sign > 0 ? 'up' : l.sign < 0 ? 'dn' : ''}"><span>${l.sign > 0 ? '✔' : l.sign < 0 ? '✖' : '•'}</span><span>${esc(l.text)}<small class="mu"> · ${esc(l.src)} · importanza ${nf(l.imp * 100, 0)}%${l.n > 1 ? ' · confermata ' + l.n + '×' : ''}</small></span></div>`).join('') : '<span class="mu">Nessuna lezione ancora: si riempie con i trade chiusi, i segnali verificati e la ricerca web.</span>'}</div></div>`;
    const web = `<div class="grp"><span class="lbl">🌐 Ricerca web</span><div class="switch"><span>Ricerca web per ${esc(id === 'alpha' ? 'Alpha' : id === 'omega' ? 'Omega' : (anOf(id) || { name: id }).name)}${S.mind.webResearch ? '' : ' (spenta in Impostazioni)'}</span><span class="toggle ${m.webOff ? '' : 'on'}" data-bweb="${esc(id)}" role="switch" aria-checked="${m.webOff ? 'false' : 'true'}"></span></div>
      <div class="glass pad">${m.web.length ? m.web.map((f) => `<div class="les ${f.sentiment > 0.15 ? 'up' : f.sentiment < -0.15 || f.risk >= 0.5 ? 'dn' : ''}"><span>${f.risk >= 0.5 ? '⚠️' : f.sentiment > 0.15 ? '▲' : f.sentiment < -0.15 ? '▼' : '•'}</span><span>${esc(f.title)}<small class="mu"> · ${esc(f.source)} · ${hhmm(f.t)}</small></span></div>`).join('') : `<span class="mu">${m.webOn ? 'Prima ricerca entro qualche minuto (un bot ogni 90 s).' : 'Ricerca web spenta per questo bot.'}</span>`}</div></div>`;
    return think + brain + mem + web;
  }
  function chartSvg(curve) {
    if (!curve || curve.length < 2) return '<div class="empty">La curva di apprendimento compare dopo i primi 2 cicli del laboratorio (ogni bot viene valutato almeno una volta al giorno o ogni 120 nuovi esempi).</div>';
    const W = 340, H = 120, P = 6; const xs = curve.map((c) => c.t); const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
    const X = (t) => P + ((t - x0) / Math.max(1, x1 - x0)) * (W - 2 * P);
    const line = (k, lo, hi) => curve.map((c, i) => `${i ? 'L' : 'M'}${X(c.t).toFixed(1)},${(H - P - ((Math.max(lo, Math.min(hi, c[k])) - lo) / (hi - lo)) * (H - 2 * P)).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 ${W} ${H}" class="pchart" role="img" aria-label="Curva di apprendimento"><path d="${line('acc', 0.4, 1)}" class="l1"/><path d="${line('exp', -1, 1)}" class="l2"/><line x1="${P}" x2="${W - P}" y1="${H / 2}" y2="${H / 2}" class="l0"/></svg><div class="legend"><span class="k1">● precisione fuori campione</span><span class="k2">● aspettativa per operazione (−1…+1%)</span></div>`;
  }
  function renderBrain(s) {
    const M = s.mind; if (!M || !$('#brainSum')) return; const sm = M.summary; const pr = M.progress; const last = pr.curve[pr.curve.length - 1];
    $('#brainT').textContent = M.on ? (M.webResearch ? 'attivo · ricerca web accesa' : 'attivo · ricerca web spenta') : 'spento';
    setH($('#brainSum'), `<div class="grid3"><div class="cell"><span>Cervelli pronti</span><b>${sm.ready}/${sm.total}</b></div><div class="cell"><span>Precisione media</span><b>${pcs(sm.avgAcc)}</b></div><div class="cell"><span>Esempi</span><b>${sm.samples}</b></div>
      <div class="cell"><span>Lezioni in memoria</span><b>${sm.lessons}</b></div><div class="cell"><span>Segnali in verifica</span><b>${sm.journal}</b></div><div class="cell"><span>Ultimo allenamento</span><b>${ago(sm.lastTrain)}</b></div></div>
      <p class="note">Ogni bot ha una piccola rete neurale che impara dai suoi risultati (segnali verificati dopo 30 min, trade chiusi, storico a 1 minuto di SOL/BTC/ETH), una memoria delle lezioni più utili e una ricerca web su fonti gratuite. Il cervello può solo correggere un po' fiducia e consenso: stop, limiti di rischio, anti-truffa e blocchi REALE restano sempre gli stessi. Nessun guadagno garantito.</p>`);
    const T = pr.totals;
    setH($('#progress'), `${chartSvg(pr.curve)}<div class="grid3"><div class="cell"><span>Cicli del laboratorio</span><b>${T.runs}</b></div><div class="cell"><span>Promossi</span><b class="mint">${T.promotions}</b></div><div class="cell"><span>Scartati</span><b>${T.rejections}</b></div></div>
      ${last ? `<div class="mu small">Ultimo punto: precisione ${pcs(last.acc)} aspettativa ${nf(last.exp, 2)}% per operazione, profit factor ${nf(last.pf, 2)} · senza cervello ${nf(last.base, 2)}%</div>` : ''}
      ${pr.runs.slice(0, 4).map((r) => `<div class="prow"><b>${esc(bName(r.bot))} <small class="mu">v${r.ver} · ${hhmm(r.t)}</small></b><span class="${r.promoted ? 'mint' : 'mu'}">${r.promoted ? '🏆 sfidante promosso' : 'campione confermato'}</span><small class="mu">aspettativa campione ${nf(r.champ.exp, 2)}%${r.best ? ' · miglior sfidante ' + nf(r.best.exp, 2) + '%' : ''}</small></div>`).join('')}`);
  }
  const bName = (id) => botName(id) || id;
  function progressSheet() {
    openSheet(() => { const pr = S.mind.progress; const ids = Object.keys(pr.bots);
      return `<div class="bs-h"><span class="an-ic lg">📈</span><div><h4>Progresso dell'apprendimento</h4><div class="mu">campione contro sfidanti, misurato su dati mai visti</div></div></div>
        <p class="note">Ogni giorno (o ogni ${pr.rules.newMin} nuovi esempi) il laboratorio allena 3 <b>sfidanti</b> per ogni bot (neuroni, passo di apprendimento, regolarizzazione, caratteristiche usate) e li confronta con il <b>campione</b> sugli stessi dati: si allena sul ${nf(pr.rules.split * 100, 0)}% più vecchio e si misura sul ${nf(100 - pr.rules.split * 100, 0)}% più recente, con commissioni e slippage. Uno sfidante viene promosso solo se ha aspettativa positiva e guadagna almeno ${nf(pr.rules.margin, 2)} punti di aspettativa per operazione su almeno ${pr.rules.minTaken} operazioni simulate senza perdere precisione; altrimenti viene scartato. Le ultime 3 versioni restano salvate per il ripristino.</p>
        ${chartSvg(pr.curve)}
        ${ids.map((id) => { const b = pr.bots[id]; return `<div class="grp"><span class="lbl">${esc(bName(id))} · v${b.ver} · ${b.newSince} nuovi esempi</span>${b.versions.length ? b.versions.slice(0, 4).map((v) => `<div class="kv"><span>v${v.ver} <small class="mu">${hhmm(v.t)} · ${esc(v.status)}</small></span><span class="small">${v.oos ? `${pcs(v.oos.acc)} · asp. ${nf(v.oos.exp, 2)}% · PF ${nf(v.oos.pf, 2)} · PnL sim ${nf(v.oos.pnl, 1)}% (${v.oos.taken} op.)` : '—'}${v.live ? ` · reale/sim ${v.live.n} trade ${nf(v.live.pnl, 2)}` : ''}</span></div>`).join('') : '<div class="mu small">Nessuna valutazione ancora.</div>'}</div>`; }).join('')}
        <p class="note">PnL sim = somma delle rese % delle operazioni che il cervello avrebbe preso nei dati di prova (non è denaro). «reale/sim» = trade veri della sala operativa aperti con quella versione del trader.</p>
        <div class="btns"><button class="btn ghost" data-close>Chiudi</button></div>`; }, null, true);
  }
  document.addEventListener('click', async (e) => {
    const w = e.target.closest('[data-bweb]'), r = e.target.closest('[data-broll]'), l = e.target.closest('[data-blab]'); if (!w && !r && !l) return;
    try {
      if (w) { const id = w.dataset.bweb; const on = !w.classList.contains('on'); await api('/api/brain/web', { id, on }); w.classList.toggle('on', on); toast(on ? `🌐 Ricerca web attiva per ${bName(id)}` : `Ricerca web spenta per ${bName(id)}`); }
      if (r) { if (!window.confirm('Ripristinare la versione precedente del cervello di questo bot?')) return; const x = await api('/api/brain/rollback', { id: r.dataset.broll }); toast(`↩ ${bName(x.id)}: versione ${x.ver} ripristinata`); }
      if (l) { l.disabled = true; const x = await api('/api/brain/lab', { id: l.dataset.blab }); toast(x.promoted ? `🧪 ${bName(x.id)}: sfidante promosso` : `🧪 ${bName(x.id)}: il campione resta il migliore`); }
      S = await api('/api/state'); render(S);
    } catch (er) { toast(er.message, 4500); } finally { if (l) l.disabled = false; }
  });
  $('#progBtn').addEventListener('click', progressSheet);
  $('#progress').addEventListener('click', progressSheet);

  // pannello «Perché non entra»: il blocco principale spiegato in italiano + i migliori candidati dell'ultimo giro

  function copyOf(s) { return (s && s.copy) || { board: [], followed: [], dash: {}, why: null, sources: {}, rules: {} }; }
  function wrTxt(v) { return v == null ? 'n/d' : nf(v, 0) + '%'; }
  function holdTxt(m) { if (m == null) return 'n/d'; if (m < 1) return '< 1 min'; if (m < 120) return nf(m, 0) + ' min'; if (m < 2880) return nf(m / 60, 1) + ' h'; return nf(m / 1440, 1) + ' g'; }
  function pnlSolTxt(v) { if (v == null) return 'n/d'; const a = Math.abs(v); const s = (v >= 0 ? '+' : '−') + nf(a, a >= 10 ? 2 : 3); return s + ' SOL'; }

  function renderDash(s) {
    const c = copyOf(s); const d = c.dash || {};
    const fmt = baseFmt(s);
    tween('bal', $('#bal'), s.equity, fmt);
    const day = (s.pnlBox && s.pnlBox.day) != null ? s.pnlBox.day : d.pnlToday;
    const tot = (s.pnlBox && s.pnlBox.total) != null ? s.pnlBox.total : (s.pnl);
    const pct = s.startEquity > 0 ? (tot / s.startEquity) * 100 : 0;
    if ($('#eqDay')) { $('#eqDay').textContent = (day >= 0 ? '+' : '−') + fmt(Math.abs(day || 0)); $('#eqDay').className = 'sc-v ' + (day >= 0 ? 'mint' : 'red'); }
    $('#cToday') && $('#cToday').classList.toggle('up', day >= 0); $('#cToday') && $('#cToday').classList.toggle('down', day < 0);
    if ($('#eqTot')) { $('#eqTot').textContent = (tot >= 0 ? '+' : '−') + fmt(Math.abs(tot || 0)); $('#eqTot').className = 'sc-v ' + (tot >= 0 ? 'mint' : 'red'); }
    if ($('#eqTotSub')) {
      const sol = s.base === 'SOL' ? '' : (s.solUsd && tot ? ' · ≈ ' + nf(tot / s.solUsd, 3) + ' SOL' : '');
      $('#eqTotSub').textContent = `${pct >= 0 ? '+' : '−'}${nf(Math.abs(pct), 2)}% dal capitale iniziale${sol}`;
    }
    $('#cTot') && $('#cTot').classList.toggle('up', tot >= 0); $('#cTot') && $('#cTot').classList.toggle('down', tot < 0);
    if ($('#eqWr')) $('#eqWr').textContent = s.winRate == null ? '—' : nf(s.winRate, 0) + '%';
    if ($('#eqWrSub')) $('#eqWrSub').textContent = s.winRate == null ? 'nessuna copia chiusa' : `${s.wins} vinte / ${s.losses} perse`;
    if ($('#eqOpen')) $('#eqOpen').textContent = String((s.positions || []).length);
    if ($('#eqFol')) $('#eqFol').textContent = String((c.followed || []).length);
    const fol = $('#homeFollowed');
    if (fol) {
      const rows = (c.followed || []);
      fol.innerHTML = rows.length ? rows.map((f) => {
        const st = f.stats || {}; const pnl = st.pnl || 0;
        const tr = f.trader; const meta = tr ? `score ${tr.score == null ? '–' : tr.score} · win ${tr.winRate == null ? 'n/d' : nf(tr.winRate, 0) + '%'} · ultimo swap ${tr.inactiveH == null ? 'n/d' : tr.inactiveH < 1 ? '< 1 h fa' : nf(tr.inactiveH, 0) + ' h fa'}` : 'statistiche in calcolo';
        return `<div class="glass fmini"><div><b>${esc(f.username || f.short)}${f.auto ? ' <i class="pill-sug">auto</i>' : ''}</b><div class="sub mono">${esc(f.short)} · ${st.copied || 0} copie</div><div class="sub">${esc(meta)}</div>${(() => { const row = (c.board || []).find((t) => t.wallet === f.wallet); return row && !row.eligible && row.why ? `<div class="fm-why">⚠ ${esc(row.why)}</div>` : ''; })()}</div><b class="${pnl >= 0 ? 'mint' : 'red'}">${(pnl>=0?'+':'')}${fmt(pnl)}</b></div>`;
      }).join('') : '<div class="empty">Nessun trader seguito. Apri la Classifica e premi «Segui» su chi supera i filtri.</div>';
    }
    const sk = $('#skipFeed');
    if (sk) {
      const xs = (c.skips || []).slice(0, 8);
      if ($('#skipMeta')) $('#skipMeta').textContent = xs.length ? `ultimi ${xs.length}` : '';
      sk.innerHTML = xs.length ? xs.map((x) => `<div class="fd-r"><span class="fd-t">${hhmm(x.t)}</span><div><b>${esc(x.symbol || '—')}</b> <span class="mu">di ${esc(x.user || '')}</span><div class="fd-x">${esc(x.reason)}</div></div></div>`).join('')
        : '<div class="empty">Ancora nessun acquisto scartato. Quando un trader che segui compra e non copiamo, qui trovi il motivo (prezzo già salito, liquidità, token troppo nuovo, controlli anti-truffa, limiti).</div>';
    }
    const ev = $('#copyEvents');
    if (ev) {
      const xs = (c.events || []).slice(0, 8);
      ev.innerHTML = xs.length ? xs.map((x) => `<div class="fd-r"><span class="fd-t">${hhmm(x.t)}</span><div class="fd-x ${x.kind === 'copy' ? 'mint' : ''}">${esc(x.text)}</div></div>`).join('')
        : '<div class="empty">Copie, chiusure e cambi automatici di trader compariranno qui.</div>';
    }
    const hh = $('#homeHist');
    if (hh) {
      const tr = (s.trades || []).slice(0, 8);
      hh.innerHTML = tr.length ? `<table class="h">${tr.map((x) => {
        const who = x.copy && (x.copy.username || (x.copy.wallet || '').slice(0, 4));
        return `<tr><td>${esc(x.symbol || '—')}</td><td class="r ${ (x.pnl||0)>=0?'mint':'red'}">${x.pnl == null ? 'aperta' : ((x.pnl>=0?'+':'')+fmt(x.pnl))}</td><td class="r mu">${esc(who || '—')}</td></tr>`;
      }).join('')}</table>` : '<div class="empty">Ancora nessuna copia. Quando un trader che segui compra, e il token passa i filtri, compare qui.</div>';
    }
  }

  function renderBoard(s) {
    const c = copyOf(s); const box = $('#boardList'); if (!box) return;
    const src = c.sources || {};
    const pump = src.pumpfun || {};
    const when = c.boardAt ? new Date(c.boardAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : 'mai';
    if ($('#boardMeta')) $('#boardMeta').textContent = c.boardErr
      ? ('Classifica non disponibile: ' + c.boardErr)
      : `${(c.board||[]).length} trader in comune tra settimana e mese · ${ (c.board||[]).filter((t)=>t.eligible).length} superano i filtri · aggiornata alle ${when}`;
    let rows = c.board || [];
    if (boardFilter === 'ok') rows = rows.filter((t) => t.eligible);
    if (boardFilter === 'sug') rows = rows.filter((t) => t.suggested);
    if (boardFilter === 'mine') rows = rows.filter((t) => t.followed);
    box.innerHTML = rows.length ? rows.map((t) => {
      const st = t.stats; const wr = st && st.winRate != null ? `${nf(st.winRate, 0)}% <small>(${st.trades})</small>` : (st ? 'pochi dati' : 'in calcolo');
      const sc = t.score; const scCls = sc == null ? 'na' : sc >= 65 ? 'hi' : sc >= 45 ? 'mid' : 'lo';
      const stBox = st ? `<div class="tc-st"><div class="tc-sh">Calcolate da noi · ${st.swaps} swap firmati in ~${st.windowH == null ? '0' : nf(st.windowH, 0)} h${t.scoredAt ? ' · ' + hhmm(t.scoredAt) : ''}</div>
          <div class="tc-g">
            <div><span>Win rate</span><b>${wr}</b></div>
            <div><span>Tenuta mediana</span><b>${holdTxt(st.medianHoldMin)}</b></div>
            <div><span>Taglia mediana</span><b>${st.medianBuySol == null ? 'n/d' : nf(st.medianBuySol, st.medianBuySol >= 10 ? 1 : 2) + ' SOL'}</b></div>
            <div><span>Trade migliore</span><b>${st.top1Pct == null ? 'n/d' : nf(st.top1Pct, 0) + '% utile'}</b></div>
            <div><span>Giorni in utile</span><b>${st.activeDays ? st.greenDays + '/' + st.activeDays : 'n/d'}</b></div>
            <div><span>Sniper · bundle</span><b>${st.sniperPct == null ? '–' : nf(st.sniperPct, 0) + '%'} · ${st.bundlePct == null ? '–' : nf(st.bundlePct, 0) + '%'}</b></div>
          </div>${st.spamSigs > 500 ? '<div class="sub">molte transazioni spam sul wallet: dati parziali</div>' : ''}</div>`
        : '<div class="tc-st"><div class="tc-sh">Statistiche calcolate: in arrivo (lette con calma dal RPC gratuito)</div></div>';
      return `<article class="glass tcard${t.suggested ? ' sug' : ''}" data-w="${esc(t.wallet)}">
        <div class="tc-top">
          <div class="av">${esc((t.username || t.short || '?').slice(0, 2).toUpperCase())}</div>
          <div class="sp"><div class="nm">${esc(t.username || t.short)}</div><div class="sub mono">${esc(t.short)}${t.verified ? ' · verificato' : ''}</div><div class="src">${t.suggested ? '<i class="pill-sug">★ Consigliato</i> ' : ''}<i class="srcb ${/phantom/i.test(t.source || '') ? 'ph' : 'pf'}">${esc(t.source || 'Pump.fun')}</i> · mese + settimana</div></div>
          <div class="score ${scCls}" title="Punteggio calcolato 0–100"><b>${sc == null ? '–' : sc}</b><span>score</span></div>
          <button class="follow ${t.followed ? 'off' : ''}" type="button" data-follow="${esc(t.wallet)}" data-on="${t.followed ? '1' : '0'}">${t.followed ? 'Seguito' : 'Segui'}</button>
        </div>
        <div class="tc-g">
          <div><span>PnL mese</span><b class="${(t.pnlSol||0)>=0?'mint':'red'}">${pnlSolTxt(t.pnlSol)}</b></div>
          <div><span>Rendimento</span><b>${t.pnlPct == null ? 'n/d' : nf(t.pnlPct, 0) + '%'}</b></div>
          <div><span>Posizioni</span><b>${t.positions == null ? 'n/d' : t.positions}</b></div>
          <div><span>Settimana</span><b>${t.weeklyPositions == null ? 'n/d' : t.weeklyPositions}</b></div>
        </div>
        ${stBox}
        <div class="tc-foot"><span>Nostre copie: <b>${t.our && t.our.copied ? t.our.copied : 0}</b>${t.our && t.our.copied ? ` · ${t.our.pnl >= 0 ? '+' : ''}${nf(t.our.pnl || 0, 2)}` : ''}</span></div>
        ${t.why && !t.followed ? `<div class="why">${esc(t.why)}</div>` : ''}
      </article>`;
    }).join('') : '<div class="empty">Nessun trader da mostrare in questo filtro. Premi Aggiorna oppure allarga le soglie in Impostazioni.</div>';
  }

  const RULE_HELP = [
    { k: 'minDays', label: 'Giorni minimi di coerenza', help: 'Un trader entra in classifica solo se è sia nella top mensile sia in quella settimanale di Pump.fun: è il modo onesto di chiedere risultati su almeno 14 giorni, perché Pump.fun non pubblica la serie giorno per giorno.' },
    { k: 'minTrades', label: 'Posizioni minime nel mese', help: 'Pump.fun pubblica il numero di posizioni, non il conteggio esatto dei fill. Sotto questa soglia il risultato può essere fortuna su poche operazioni.' },
    { k: 'minPnlSol', label: 'PnL realizzato minimo (SOL / mese)', help: 'Utile realizzato nel mese, non il valore di posizioni ancora aperte.' },
    { k: 'minPnlPct', label: 'Rendimento minimo nel mese (%)', help: 'PnL rispetto a quanto ha speso in acquisti, come pubblicato da Pump.fun.' },
    { k: 'minWinRate', label: 'Win rate minimo (%)', help: 'Calcolato da noi sugli swap firmati dal wallet (servono almeno 3 trade chiusi). Pump.fun non lo pubblica: con pochi dati resta «n/d» e non inventiamo il numero.' },
    { k: 'maxTop1Pct', label: 'Colpo fortunato: max utile da un trade (%)', help: 'Escludiamo chi ha fatto più di questa parte dell\'utile con un solo trade.' },
    { k: 'maxSniperPct', label: 'Sniper: max acquisti nei primi secondi (%)', help: 'Escludiamo chi compra spesso nei primi secondi di vita del token (primi blocchi): tipico dei bot sniper.' },
    { k: 'sniperBuySec', label: 'Sniper: primi quanti secondi', help: 'Un acquisto entro questi secondi dalla nascita del token (età da DexScreener) conta come sniper.' },
    { k: 'maxInactiveH', label: 'Inattivo dopo (ore senza swap)', help: 'Chi non fa swap firmati da più di queste ore non viene copiato né consigliato.' },
    { k: 'minHoldMin', label: 'Tenuta minima (minuti, mediana)', help: 'Chi rivende in pochi secondi è quasi sempre un bot: con il nostro ritardo di qualche secondo non si riesce a copiarlo.' },
    { k: 'minScore', label: 'Punteggio minimo per i consigli', help: 'Punteggio 0–100 calcolato da win rate, profit factor, giorni in utile, utile non concentrato in un solo trade e attività.' },
    { k: 'maxTradesPerDay', label: 'Max posizioni al giorno', help: 'Oltre questa media mensile il portafoglio è troppo frequente: spesso è un bot.' },
    { k: 'sniperMinAgeMin', label: 'Età minima del token (minuti)', help: '0 = spento (predefinito): copiamo anche i token appena nati, come fa il trader. Con un valore più alto non copiamo i token nati da meno di questi minuti.' },
    { k: 'minLiqUsd', label: 'Liquidità minima del pool ($)', help: 'Per i token già in un pool (PumpSwap, Raydium…): sotto questa liquidità non copiamo. Predefinito 1.000 $ (molto basso, per copiare gli stessi acquisti dei trader); alzalo per più prudenza.' },
    { k: 'minCurveLiqUsd', label: 'Liquidità minima sulla curva Pump.fun ($)', help: 'Per i token ancora sulla curva di Pump.fun (non ancora in un pool): contiamo i SOL veri dentro la curva, cioè quanto si può rivendere. La curva arriva al massimo a ~85 SOL (≈ 6.000 $ con SOL a 70 $), poi migra. Predefinito 0 $: copiamo anche sulle curve appena aperte. Se la liquidità non si può leggere, in SIMULAZIONE copiamo lo stesso al prezzo della quote Jupiter.' },
    { k: 'copyPct', label: 'Dimensione di ogni copia (% del capitale)', help: 'Quanto del saldo usiamo per ogni operazione copiata. Valore piccolo di default; puoi alzarlo, con tetto al 20%.' },
    { k: 'maxOpen', label: 'Posizioni aperte massime', help: 'Quante copie possono stare aperte insieme.' },
    { k: 'slippageBps', label: 'Slippage massimo (punti base)', help: '100 = 1%. Se la quota Jupiter supera questo scostamento, la copia non parte.' },
    { k: 'partialPct', label: 'Presa parziale a (+%)', help: 'Quando la copia guadagna questa percentuale vendiamo una parte (sotto) e lasciamo correre il resto.' },
    { k: 'partialFrac', label: 'Quota venduta alla presa parziale (%)', help: 'Predefinito 50%: metà in tasca, metà resta aperta con il trailing stop.' },
    { k: 'trailPct', label: 'Trailing stop sul resto (%)', help: 'Dopo la presa parziale, chiudiamo il resto se il prezzo scende di questa percentuale dal massimo raggiunto.' },
    { k: 'tpPct', label: 'Target finale (%)', help: 'A questo guadagno chiudiamo tutto, anche se il trader è ancora dentro.' },
    { k: 'deadHours', label: 'Token fermo: dopo quante ore', help: 'Se dopo queste ore il prezzo si è mosso poco (sotto), chiudiamo: il capitale torna libero per copie migliori.' },
    { k: 'deadMovePct', label: 'Token fermo: movimento massimo (±%)', help: 'Movimento entro cui un token è considerato fermo.' },
    { k: 'maxChasePct', label: 'Non inseguire oltre (+%)', help: 'Se il prezzo è già salito più di così sopra il prezzo pagato dal trader, non copiamo (arriveremmo tardi).' },
    { k: 'maxLagSec', label: 'Ritardo massimo della copia (secondi)', help: 'Acquisti del trader più vecchi di così non vengono copiati.' },
    { k: 'slPct', label: 'Stop loss (%)', help: 'Chiudiamo in perdita a questo movimento, per limitare il danno di una copia sbagliata.' },
    { k: 'maxExposurePerTraderPct', label: 'Esposizione massima per trader (%)', help: 'Quanto del capitale può essere impegnato sulle copie di un singolo trader.' },
    { k: 'dropDrawdownPct', label: 'Togli il trader dopo un drawdown (%)', help: 'Se le nostre copie di quel trader perdono più di questa percentuale del capitale, smettiamo di seguirlo in automatico.' },
    { k: 'cooldownMin', label: 'Pausa dopo una chiusura (minuti)', help: 'Dopo che una copia si chiude, aspettiamo prima di ricomprare lo stesso token dallo stesso trader.' },
    { k: 'maxFollowed', label: 'Trader seguiti al massimo', help: 'Un numero basso aiuta a non inseguire troppi portafogli insieme.' },
    { k: 'pollSec', label: 'Controllo nuovi swap (secondi)', help: 'Il websocket del RPC pubblico ci avvisa subito di una transazione nuova (via principale). Se per un wallet non sta funzionando, lo controlliamo ogni tanti secondi (minimo 2, consigliato 3), una chiamata alla volta e solo le firme nuove dopo l\'ultima vista; se l\'RPC gratuito risponde «troppe richieste» rallentiamo da soli.' },
    { k: 'dailyLossPct', label: 'Limite perdita giornaliera (%)', help: 'Oltre questa perdita (sul capitale di oggi) nessuna nuova copia fino a mezzanotte. Le posizioni aperte restano protette.' },
    { k: 'maxLossPct', label: 'Kill switch: perdita totale (%)', help: 'Oltre questa perdita dal capitale iniziale il bot vende tutto e si ferma, finché non lo riarmi tu.' },
  ];

  function renderCopyRules(s) {
    const box = $('#copyRules'); if (!box || !s || !s.cfg) return;
    const c = s.cfg;
    const bools = [
      { k: 'excludeSnipers', label: 'Escludi i trader sniper', help: 'Non copiamo i trader che comprano quasi sempre nei primissimi secondi di vita dei token (statistiche calcolate da noi). L\'età del token si regola a parte («Età minima del token»).' },
      { k: 'exitWhenLeaderExits', label: 'Esci quando il trader vende', help: 'Se il trader vende lo stesso token usciamo nella stessa proporzione: vende il 40%, vendiamo il 40%; vende quasi tutto, chiudiamo.' },
      { k: 'autoReplace', label: 'Cambio automatico dei trader (SIM)', help: 'In simulazione sostituiamo da soli un trader seguito che peggiora (inattivo, colpo fortunato, win rate basso, fuori classifica) con il miglior consigliato. Mai prima di 6 ore e mai con copie aperte. In REALE solo consigli.' },
    ];
    const bh = bools.map((r) => `<div class="copy-rule"><div class="cr-h"><span>${r.label}</span><button type="button" class="sw ${c[r.k] ? 'on' : ''}" data-cfgb="${r.k}" aria-pressed="${c[r.k]?'true':'false'}"></button></div><div class="cr-x">${r.help}</div></div>`).join('');
    const nh = RULE_HELP.map((r) => `<label class="copy-rule"><div class="cr-h"><span>${r.label}</span></div><div class="cr-x">${r.help}</div><input class="in" data-cfg="${r.k}" type="number" inputmode="decimal" step="any" value="${c[r.k] != null ? c[r.k] : ''}"></label>`).join('');
    box.innerHTML = bh + nh;
  }

  function renderWhy(s) {
    const w = s.why; const box = $('#whyBox'); if (!box) return;
    if (!w) { box.classList.add('hidden'); return; } box.classList.remove('hidden');
    box.dataset.level = w.level; $('#whyT').textContent = w.level === 'ok' ? 'Stato: al lavoro' : 'Stato del copytrading';
    $('#whyX').textContent = w.text;
    const sc = w.scan || null; $('#whyAt').textContent = sc ? 'giro delle ' + hhmm(sc.t) : '';
    $('#whyB').innerHTML = sc && sc.best && sc.best.length ? sc.best.slice(0, 3).map((x) => `<div class="why-r"><span>${esc(x.name)} · ${esc(x.symbol)} ${x.side === 'SHORT' ? '▼' : '▲'}</span><div class="cbar"><i style="width:${Math.max(0, Math.min(100, x.score * 100))}%"></i><b style="left:${Math.min(100, x.thr * 100)}%"></b></div><span class="mu small">${nf(Math.max(0, x.score) * 100, 0)}% / ${nf(x.thr * 100, 0)}% · ${x.yes}/${x.need} analisti</span></div>`).join('') : '';
    $('#whyAct').innerHTML = w.action === 'start' ? '<button class="btn pri sm" data-a="toggle" type="button">▶ Avvia</button>' : w.action === 'rearm' ? '<button class="btn sm" data-a="rearm" type="button">Riarma il bot</button>' : '';
  }
  // ---- «Cosa sta facendo adesso»
  const NOW_IC = { stale: ['⏩', 'mute'], resume: ['▶️', 'info'], 'leader-sell': ['↩️', 'info'], 'seen-buy': ['👀', 'info'], 'seen-sell': ['👀', 'info'], notswap: ['·', 'mute'], copy: ['✅', 'good'], skip: ['⏭️', 'warn'], tp: ['💰', 'good'], stop: ['🛑', 'bad'], 'leader-exit': ['↩️', 'info'], close: ['🏁', 'info'], replace: ['🔁', 'info'], drop: ['🚫', 'warn'], quiet: ['⏳', 'mute'], start: ['▶️', 'good'], pause: ['⏸️', 'warn'], kill: ['⛔', 'bad'], watch: ['👁️', 'info'] };
  const romeT = (t) => new Date(t).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
  const agoT = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s} s fa` : s < 3600 ? `${Math.round(s / 60)} min fa` : s < 86400 ? `${Math.round(s / 3600)} h fa` : `${Math.round(s / 86400)} g fa`; };
  let nowAv = null;
  // latenza media (ultime 30): dal blocco del trader alla nostra copia; «visto» = quando abbiamo letto la sua transazione
  const sec1 = (x) => String(Math.round(x * 10) / 10).replace('.', ',');
  const latTxt = (l) => { if (!l || (!l.copy && !l.seen)) return ''; const c = l.copy; const v = l.seen; return `<span>⚡ ${c ? `copia in media dopo <b>${sec1(c.avgSec)} s</b> (ultime ${Math.min(30, c.n)})` : 'nessuna copia ancora'}${v ? ` · acquisti visti in media dopo ${sec1(v.avgSec)} s` : ''}</span>`; };
  function nowStatus() {
    const el = $('#nowSt'); if (!el || !nowAv) return;
    const a = nowAv; const src = a.sources || {};
    const bad = [['rpc', 'RPC Solana'], ['dexscreener', 'DexScreener'], ['pumpfun', 'Pump.fun']].filter(([k]) => src[k] === false).map(([, n]) => n);
    const next = a.nextCheck ? Math.round((a.nextCheck - Date.now()) / 1000) : null;
    el.innerHTML = `<span>🔄 ultimo controllo ${a.lastCheck ? `${romeT(a.lastCheck)} (${agoT(a.lastCheck)})` : '—'}</span><span>${next == null ? 'prossimo: alla ripartenza' : next > 0 ? `prossimo tra ${next} s` : 'controllo in corso…'}${src.ws ? ` · avvisi istantanei ${a.wsTotal ? `${a.wsCovered}/${a.wsTotal}` : 'attivi'}` : ''}${a.slowed ? ` · RPC lento: controllo ogni ${a.pollFastSec} s` : ''}</span>${latTxt(a.latency)}<span class="${bad.length ? 'amber' : 'mint'}">${bad.length ? `⚠ non rispondono: ${esc(bad.join(', '))}` : '● fonti dati ok'}</span>`;
  }
  function renderNow(s) {
    const a = s.copy && s.copy.activity; if (!a || !$('#nowCard')) return;
    nowAv = a;
    $('#nowCard').dataset.level = a.now.level || 'ok';
    $('#nowT').textContent = a.now.text;
    $('#nowTr').innerHTML = a.traders.length ? a.traders.map((t) => `<div class="now-trl"><b>${esc(t.user)}</b><span class="mu">${t.lastActivity ? `ultima attività ${romeT(t.lastActivity)} (${agoT(t.lastActivity)})` : 'nessuna attività vista finora'}</span><span>${esc(t.doing)}</span></div>`).join('') : '';
    $('#nowTl').innerHTML = a.items.length ? a.items.slice(0, 10).map((x) => { const ic = NOW_IC[x.kind] || ['•', 'info']; const cls = x.kind === 'close' && x.pnl != null ? (x.pnl >= 0 ? 'good' : 'bad') : ic[1]; return `<li class="tl-${cls}"><span class="tl-i" aria-hidden="true">${ic[0]}</span><span class="tl-x">${esc(x.text)}</span><time class="mono">${romeT(x.t)}</time></li>`; }).join('') : '<li class="tl-mute"><span class="tl-i" aria-hidden="true">⏳</span><span class="tl-x">Qui compariranno, in parole semplici, le cose che faccio: acquisti visti, copie, acquisti saltati con il motivo, uscite.</span></li>';
    nowStatus();
  }
  setInterval(nowStatus, 1000);
  // ---------- notifiche push (Web Push standard, gratis): avviso quando il bot copia un trade, chiude, stop-loss, presa di profitto
  const PUSH_KINDS = [['copy', 'Copia eseguita'], ['close', 'Copia chiusa (il trader esce o target)'], ['stop', 'Stop-loss'], ['tp', 'Presa di profitto']];
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;
  const b64key = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
  const sameKey = (a, b) => { if (!a || !b) return false; const x = new Uint8Array(a); if (x.length !== b.length) return false; for (let i = 0; i < x.length; i++) if (x[i] !== b[i]) return false; return true; };
  let pushSt = null; let pushBusy = false; let pushInit = false;
  async function pushSub() { if (!pushOk()) return null; const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
  async function pushRefresh() {
    const card = $('#pushCard'); if (!card) return;
    const t = $('#pushT'); const act = $('#pushAct'); const prefs = $('#pushPrefs'); const st = $('#pushSt');
    prefs.innerHTML = ''; act.innerHTML = ''; st.textContent = ''; st.className = 'push-st';
    if (!pushOk()) {
      if (isIOS && !standalone()) t.innerHTML = 'Su iPhone le notifiche arrivano solo dall\'app sulla <b>schermata Home</b> (iOS 16.4 o successivo): in Safari tocca <b>Condividi</b> → <b>Aggiungi alla schermata Home</b>, apri GrokBot dalla nuova icona e torna qui per premere «Attiva notifiche».';
      else if (isIOS) t.textContent = 'Questo iPhone non supporta ancora le notifiche delle app web: aggiorna iOS alla versione 16.4 o successiva.';
      else t.textContent = 'Questo browser non supporta le notifiche push (serve una connessione HTTPS e un browser recente).';
      st.textContent = 'non disponibili'; return;
    }
    if (Notification.permission === 'denied') {
      t.innerHTML = 'Hai bloccato le notifiche per GrokBot. Per riattivarle: <b>Impostazioni</b> dell\'iPhone → <b>Notifiche</b> → <b>GrokBot</b> → <b>Consenti notifiche</b> (su computer: icona del lucchetto accanto all\'indirizzo). Poi riapri l\'app.';
      st.textContent = 'bloccate'; st.classList.add('bad'); return;
    }
    let sub = null; try { sub = await pushSub(); } catch {}
    try { pushSt = await api('/api/push/status' + (sub ? '?endpoint=' + encodeURIComponent(sub.endpoint) : '')); } catch { pushSt = null; }
    const on = !!(sub && pushSt && pushSt.subscribed);
    if (!on) {
      t.innerHTML = 'Ti avviso con una notifica quando il bot <b>copia un trade</b>, per esempio «Copiato gar0u: ho comprato 0,05 SOL di $Huang (dopo 4 s)», e se vuoi anche quando chiude una copia. Arrivano anche con l\'app chiusa. Gratis, nessun servizio a pagamento.';
      act.innerHTML = '<button class="btn pri sm" type="button" data-push="on">🔔 Attiva notifiche</button>';
      st.textContent = 'spente'; return;
    }
    st.textContent = 'attive su questo dispositivo'; st.classList.add('good');
    t.textContent = `Riceverai una notifica per gli avvenimenti accesi qui sotto${pushSt.devices > 1 ? ` (dispositivi iscritti: ${pushSt.devices})` : ''}.`;
    prefs.innerHTML = PUSH_KINDS.map(([k, l]) => `<div class="push-pr"><span>${esc(l)}</span><button type="button" class="sw ${pushSt.prefs[k] ? 'on' : ''}" data-push-pref="${k}" aria-pressed="${pushSt.prefs[k] ? 'true' : 'false'}" aria-label="${esc(l)}"></button></div>`).join('');
    act.innerHTML = '<button class="btn sm" type="button" data-push="test">Invia una prova</button><button class="btn sm ghost" type="button" data-push="off">Disattiva</button>';
  }
  async function pushEnable() {
    // la richiesta del permesso deve partire dal tocco sul pulsante (regola di iOS)
    let perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast(perm === 'denied' ? 'Notifiche rifiutate: puoi riattivarle dalle Impostazioni' : 'Permesso non concesso'); return; }
    const { publicKey } = await api('/api/push/public'); const key = b64key(publicKey);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options && sub.options.applicationServerKey, key)) { await sub.unsubscribe().catch(() => {}); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push/subscribe', { subscription: sub.toJSON() });
    toast('Notifiche attive ✅');
  }
  async function pushDisable() {
    const sub = await pushSub().catch(() => null);
    if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
    toast('Notifiche disattivate su questo dispositivo');
  }
  $('#pushCard') && $('#pushCard').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-push],[data-push-pref]'); if (!b || pushBusy) return;
    pushBusy = true; b.disabled = true;
    try {
      if (b.dataset.pushPref) { const k = b.dataset.pushPref; await api('/api/push/prefs', { prefs: { [k]: !(pushSt && pushSt.prefs[k]) } }); }
      else if (b.dataset.push === 'on') await pushEnable();
      else if (b.dataset.push === 'off') await pushDisable();
      else if (b.dataset.push === 'test') { const r = await api('/api/push/test', {}); toast(r.sent ? 'Prova inviata: guarda le notifiche' : 'Nessun dispositivo raggiunto: riattiva le notifiche'); }
    } catch (err) { toast(err.message || 'Operazione non riuscita'); }
    finally { pushBusy = false; b.disabled = false; pushRefresh().catch(() => {}); }
  });

  // ---------- DASHBOARD «Grok Bot» (Home): saldo, vincita migliore, win rate, schede copie, grafico a candele, andamento saldo, registro
  // Tutti i numeri arrivano dallo stato del bot (posizioni, operazioni chiuse, curva del saldo, motivi di salto): niente dati inventati.
  const gbSel = { key: null }; const gbCandles = {}; let gbLastCandleAt = 0;
  const hue = (str) => { let h = 0; for (const ch of String(str || '?')) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  const pxF = (v) => { if (v == null || !isFinite(v) || v <= 0) return '—'; const d = v >= 1 ? 4 : Math.min(12, Math.max(4, Math.ceil(-Math.log10(v)) + 3)); return nf(v, d); };
  const heldTxt = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h ' + (m % 60 ? (m % 60) + 'm' : '').trim() : Math.floor(m / 1440) + 'g ' + Math.floor((m % 1440) / 60) + 'h'; };
  const pctSg = (x, d = 0) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '−') + nf(Math.abs(x), d) + '%');
  const hmR = (t) => new Date(t).toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
  const gbAmt = (s, v) => (s.base === 'SOL' ? '◎' + nf(v, 4) : nf(v, 2) + ' $');
  const gbSigned = (s, v) => (v >= 0 ? '+' : '−') + gbAmt(s, Math.abs(v));
  const shortReason = (r, n = 46) => { r = String(r || '').replace(/^Il trader /, 'trader ').replace(/\s+/g, ' ').trim(); return r.length > n ? r.slice(0, n - 1) + '…' : r; };

  // elenco delle schede: copie aperte + ultime chiuse
  function gbItems(s) {
    const out = [];
    for (const p of s.positions || []) out.push({ key: 'p' + p.id, open: true, sym: p.symbol, mint: p.mint, pct: p.pnlPct, p });
    for (const t of s.trades || []) { if (out.length >= 6) break; if (t.perp) continue; out.push({ key: 't' + t.id, open: false, sym: t.symbol, mint: t.mint, pct: t.pnlPct, t }); }
    return out;
  }
  function gbRenderTabs(s, items, sel) {
    const el = $('#gTabs'); if (!el) return;
    el.innerHTML = items.length ? items.map((it) => `<button type="button" role="tab" class="g-tab${it === sel ? ' on' : ''}${it.open ? '' : ' closed'}" data-gk="${esc(it.key)}" aria-selected="${it === sel}"><i class="g-av" style="--h:${hue(it.sym)}">${esc((it.sym || '?').slice(0, 1).toUpperCase())}</i><b>$${esc(it.sym)}</b><span class="${it.pct >= 0 ? 'mint' : 'red'}">${pctSg(it.pct, 1)}</span></button>`).join('') : '<span class="g-s mu">Nessuna copia ancora: compare qui appena un trader seguito compra e il token passa i filtri.</span>';
  }
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-gk]'); if (!b) return; gbSel.key = b.dataset.gk; gbLastCandleAt = 0; if (S) renderGB(S); });

  function gbPair(s, it) {
    const el = $('#gPair'); if (!el) return;
    if (!it) { setH(el, '<span class="g-s mu">Nessuna copia selezionata</span>'); return; }
    const price = it.open ? it.p.price : it.t.exitPrice; const pct = it.pct;
    setH(el, `<i class="g-av" style="--h:${hue(it.sym)}">${esc((it.sym || '?').slice(0, 1).toUpperCase())}</i><b>$${esc(it.sym)} / ${esc(s.base)}</b><span class="g-px mono">${pxF(price)}</span><span class="gchip ${pct >= 0 ? 'up' : 'down'}">${pctSg(pct, 1)}</span>${it.open ? '' : '<span class="g-s mu">chiusa</span>'}`);
  }
  function gbPos(s, it) {
    const el = $('#gPos'); if (!el) return;
    if (!it) { setH(el, '<div class="g-ph"><span class="g-k">POSIZIONE</span></div><div class="g-s mu">—</div>'); return; }
    const bu = s.baseUsd; const usd = (v) => (bu ? v * bu : null);
    let rows, pnl, badge;
    if (it.open) {
      const p = it.p; pnl = p.pnl; badge = '<span class="g-b open">APERTA</span>';
      const trader = p.copy ? (p.copy.username || short(p.copy.wallet)) : '—';
      const stopTxt = p.stopKind === 'stop' ? pctSg(-Math.abs(p.slPct), 0) : `${pctSg(p.stopPct, 0)} · ${p.stopKind}`;
      rows = [['trader', esc(trader)], ['ingresso', pxF(p.entryPrice)], ['taglia', gbAmt(s, p.costBase)], ['take profit', pctSg(p.tpPct, 0)], [`<span title="${esc(p.nextLabel)}">obiettivo</span>`, pctSg(p.nextPct, 0)], ['stop loss', `<span class="red">${stopTxt}</span>`], ['tenuta', heldTxt(s.t - p.openedAt)]];
    } else {
      const t = it.t; pnl = t.pnl; badge = '<span class="g-b done">CHIUSA</span>';
      const trader = t.copy ? (t.copy.username || short(t.copy.wallet)) : '—';
      rows = [['trader', esc(trader)], ['ingresso', pxF(t.entryPrice)], ['uscita', pxF(t.exitPrice)], ['taglia', gbAmt(s, t.costBase)], ['motivo', esc(shortReason(t.reason, 34))], ['tenuta', heldTxt((t.closedAt || 0) - (t.openedAt || 0))]];
    }
    const big = usd(pnl) != null ? fUsd(usd(pnl)) : gbSigned(s, pnl);
    setH(el, `<div class="g-ph"><span class="g-k">POSIZIONE</span>${badge}</div><div class="g-kv">${rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div><div class="g-pnl"><span class="g-s mu">P&amp;L</span><b class="${pnl >= 0 ? 'mint' : 'red'}">${big}</b>${usd(pnl) != null ? `<span class="g-s ${pnl >= 0 ? 'mint' : 'red'}">${gbSigned(s, pnl)}</span>` : ''}</div>`);
  }

  // candele (1 minuto dal motore, accorpate a 5 o 15 minuti se sono tante)
  async function gbLoadCandles(it) {
    if (!it || !it.mint) return;
    const c = gbCandles[it.mint]; const now = Date.now();
    if (c && now - c.at < (it.open ? 20000 : 120000)) return;
    gbCandles[it.mint] = { at: now, data: c ? c.data : [] };
    try { const d = await api('/api/candles?mint=' + encodeURIComponent(it.mint)); gbCandles[it.mint] = { at: Date.now(), data: Array.isArray(d) ? d : [] }; if (S) gbDrawCandles(S, gbSelected(S)); } catch { /* resta quello che c'è */ }
  }
  function gbAgg(arr, tf) {
    if (tf <= 1) return arr.slice();
    const out = []; const ms = tf * 60000;
    for (const k of arr) { const t = Math.floor(k.t / ms) * ms; const l = out[out.length - 1]; if (l && l.t === t) { l.h = Math.max(l.h, k.h); l.l = Math.min(l.l, k.l); l.c = k.c; } else out.push({ t, o: k.o, h: k.h, l: k.l, c: k.c }); }
    return out;
  }
  function gbSetup(cv, minH) {
    const r = cv.getBoundingClientRect(); const dpr = Math.min(2.5, devicePixelRatio || 1);
    const W = Math.round(r.width), H = Math.round(r.height || minH); if (W < 20) return null;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const x = cv.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H); return { x, W, H };
  }
  const tag = (x, txt, px, py, fg, bg, align = 'left') => { x.font = '700 10px ui-monospace,SFMono-Regular,Menlo,monospace'; const w = x.measureText(txt).width + 10; const X = align === 'right' ? px - w : px; x.fillStyle = bg; x.beginPath(); (x.roundRect || x.rect).call(x, X, py - 8, w, 16, 5); x.fill(); x.fillStyle = fg; x.textBaseline = 'middle'; x.fillText(txt, X + 5, py + 0.5); return w; };
  function gbDrawCandles(s, it) {
    const cv = $('#candle'); if (!cv || cv.offsetParent === null) return;
    const g = gbSetup(cv, 260); if (!g) return; const { x, W, H } = g;
    const emp = $('#candleEmpty'); const tfEl = $('#chTf');
    if (!it) { emp.textContent = 'Nessuna copia da mostrare'; emp.classList.remove('hidden'); tfEl.textContent = ''; return; }
    const bu = s.baseUsd || 1; const now = s.t || Date.now();
    const raw = ((gbCandles[it.mint] || {}).data || []).map((k) => ({ t: k.t, o: k.o / bu, h: k.h / bu, l: k.l / bu, c: k.c / bu }));
    const opened = it.open ? it.p.openedAt : it.t.openedAt; const closedAt = it.open ? null : it.t.closedAt;
    const entry = it.open ? it.p.entryPrice : it.t.entryPrice; const last = it.open ? it.p.price : it.t.exitPrice;
    const t1 = (closedAt || now) + 6 * 60000; const t0 = Math.min(opened - 12 * 60000, t1 - 40 * 60000);
    let sub = raw.filter((k) => k.t >= t0 && k.t <= t1); if (sub.length < 8) sub = raw.slice(-40).filter((k) => !closedAt || k.t <= t1 + 3600000);
    emp.classList.toggle('hidden', sub.length > 0);
    if (!sub.length) { emp.textContent = 'Nessuna candela disponibile per questo token (il prezzo non è più seguito dal bot)'; tfEl.textContent = ''; return; }
    const tf = sub.length > 300 ? 15 : sub.length > 70 ? 5 : 1; const cs = gbAgg(sub, tf).slice(-70);
    tfEl.textContent = `candele ${tf}m · Solana`;
    const stop = it.open ? it.p.stop : null; const tp = it.open ? it.p.next : null;
    let lo = Math.min(...cs.map((k) => k.l), entry || Infinity, stop || Infinity, last || Infinity); let hi = Math.max(...cs.map((k) => k.h), entry || 0, last || 0);
    const span0 = Math.max(hi - lo, hi * 0.02); let tpIn = false;
    if (tp && tp <= hi + span0 * 1.2) { hi = Math.max(hi, tp); tpIn = true; }
    const pad = (hi - lo) * 0.08 || hi * 0.02; lo -= pad; hi += pad;
    const L = 8, R = 74, T = 14, B = 22; const pw = W - L - R, ph = H - T - B;
    const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph; const n = cs.length; const step = pw / n; const X = (i) => L + step * (i + 0.5);
    // griglia e asse prezzi
    x.font = '10px ui-monospace,SFMono-Regular,Menlo,monospace'; x.textBaseline = 'middle'; x.strokeStyle = 'rgba(190,160,255,.08)'; x.lineWidth = 1; x.fillStyle = 'rgba(200,185,235,.5)';
    for (let i = 0; i < 5; i++) { const v = lo + ((hi - lo) * i) / 4; const y = Math.round(Y(v)) + 0.5; x.beginPath(); x.moveTo(L, y); x.lineTo(L + pw, y); x.stroke(); x.fillText(pxF(v), L + pw + 6, y); }
    // zona tra ingresso e prezzo attuale
    const bi = cs.findIndex((k, i) => opened >= k.t && (i === n - 1 || opened < cs[i + 1].t)); const bx = bi >= 0 ? X(bi) : L;
    if (entry && last) { const up = last >= entry; x.fillStyle = up ? 'rgba(20,241,149,.10)' : 'rgba(255,92,114,.10)'; x.fillRect(bx, Math.min(Y(entry), Y(last)), L + pw - bx, Math.abs(Y(last) - Y(entry)) || 1); }
    // candele
    for (let i = 0; i < n; i++) { const k = cs[i]; const up = k.c >= k.o; const col = up ? '#14F195' : '#ff5c72'; const cx = X(i); const bw = Math.max(2, Math.min(14, step * 0.62));
      x.strokeStyle = col; x.lineWidth = 1.2; x.beginPath(); x.moveTo(cx, Y(k.h)); x.lineTo(cx, Y(k.l)); x.stroke();
      x.fillStyle = col; const y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c)); x.fillRect(cx - bw / 2, y1, bw, Math.max(1.5, y2 - y1)); }
    // linee ENTRY / stop / obiettivo / prezzo
    const dash = (v, col, label, bg, side) => { if (!v) return; const y = Math.max(T + 8, Math.min(T + ph - 8, Y(v))); x.setLineDash([5, 4]); x.strokeStyle = col; x.lineWidth = 1; x.beginPath(); x.moveTo(L, y); x.lineTo(L + pw, y); x.stroke(); x.setLineDash([]); if (label) tag(x, label, side === 'l' ? L + 2 : L + pw - 4, y, col === '#fff' ? '#1a0f2e' : '#0b0616', bg, side === 'l' ? 'left' : 'right'); };
    if (entry) dash(entry, '#e9e3f7', 'ENTRY', '#e9e3f7', 'l');
    if (stop) dash(stop, '#ff5c72', `SL ${pctSg(it.p.stopPct, 0)}`, '#ff8da0', 'r');
    if (tp) { if (tpIn) dash(tp, '#14F195', `TP ${pctSg(it.p.nextPct, 0)}`, '#5af7bd', 'r'); else { x.fillStyle = '#5af7bd'; tag(x, `▲ TP ${pctSg(it.p.nextPct, 0)}`, L + pw - 4, T + 8, '#0b0616', '#5af7bd', 'right'); } }
    if (!it.open && last) dash(last, '#ffc65c', 'USCITA', '#ffc65c', 'r');
    if (last) { const y = Y(last); tag(x, pxF(last), L + pw + 3, y, '#04140d', it.pct >= 0 ? '#14F195' : '#ff7a8c'); }
    // marcatore BUY
    if (bi >= 0 && entry) { const cx = X(bi), cy = Math.min(T + ph - 4, Y(cs[bi].l) + 12); x.fillStyle = '#14F195'; x.beginPath(); x.moveTo(cx, cy - 6); x.lineTo(cx - 5, cy + 3); x.lineTo(cx + 5, cy + 3); x.closePath(); x.fill(); x.fillStyle = 'rgba(200,185,235,.7)'; x.font = '700 9px ui-monospace,monospace'; x.textAlign = 'center'; x.fillText('BUY', cx, Math.min(H - B + 4, cy + 12)); x.textAlign = 'left'; }
    // asse tempo
    x.fillStyle = 'rgba(200,185,235,.5)'; x.font = '10px ui-monospace,monospace'; x.textBaseline = 'alphabetic'; x.textAlign = 'center';
    for (const f of [0.1, 0.5, 0.9]) { const i = Math.min(n - 1, Math.floor(n * f)); if (bi >= 0 && Math.abs(X(i) - bx) < 48) continue; x.fillText(hmR(cs[i].t), X(i), H - 6); }
    if (bi >= 0) { const w = 44; x.fillStyle = 'rgba(233,227,247,.14)'; x.fillRect(bx - w / 2, H - 19, w, 15); x.fillStyle = '#e9e3f7'; x.fillText(hmR(opened), bx, H - 8); }
    x.textAlign = 'left';
  }

  // andamento del saldo
  function gbDrawEq(s) {
    const cv = $('#eqChart'); if (!cv || cv.offsetParent === null) return;
    const g = gbSetup(cv, 190); if (!g) return; const { x, W, H } = g;
    let pts = (s.equityHist || []).map((p) => ({ t: p.t, v: p.v })); const nowT = s.t || Date.now();
    if (!pts.length || pts[pts.length - 1].t < nowT - 1000) pts.push({ t: nowT, v: s.equity });
    const span = $('#eqSpan');
    if (pts.length < 2) { span.textContent = ''; x.fillStyle = 'rgba(200,185,235,.5)'; x.font = '12px ui-monospace,monospace'; x.fillText('Il grafico parte dopo le prime misure del saldo', 14, H / 2); return; }
    const tA = pts[0].t, tB = pts[pts.length - 1].t; const sm = Math.round((tB - tA) / 60000); span.textContent = sm >= 60 ? `${Math.floor(sm / 60)}h ${sm % 60}m` : `${sm}m`;
    let lo = Math.min(s.startEquity, ...pts.map((p) => p.v)), hi = Math.max(s.startEquity, ...pts.map((p) => p.v)); if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
    const pd = (hi - lo) * 0.14; lo -= pd; hi += pd;
    const L = 8, R = 62, T = 34, B = 22; const pw = W - L - R, ph = H - T - B; const X = (t) => L + ((t - tA) / (tB - tA || 1)) * pw; const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * ph;
    x.font = '10px ui-monospace,SFMono-Regular,Menlo,monospace'; x.textBaseline = 'middle'; x.strokeStyle = 'rgba(190,160,255,.07)'; x.fillStyle = 'rgba(200,185,235,.5)';
    for (let i = 0; i < 4; i++) { const v = lo + ((hi - lo) * i) / 3; const y = Math.round(Y(v)) + 0.5; x.beginPath(); x.moveTo(L, y); x.lineTo(L + pw, y); x.stroke(); x.fillText(s.base === 'SOL' ? nf(v, 3) : nf(v, 0), L + pw + 6, y); }
    const y0 = Y(s.startEquity); x.setLineDash([3, 4]); x.strokeStyle = 'rgba(233,227,247,.28)'; x.beginPath(); x.moveTo(L, y0); x.lineTo(L + pw, y0); x.stroke(); x.setLineDash([]); x.fillStyle = 'rgba(200,185,235,.55)'; x.fillText('inizio', L + pw + 6, Math.min(H - B - 4, Math.max(T, y0 + 12)));
    const up = pts[pts.length - 1].v >= s.startEquity; const col = up ? '#14F195' : '#ff5c72';
    const gr = x.createLinearGradient(0, T, 0, H - B); gr.addColorStop(0, up ? 'rgba(20,241,149,.32)' : 'rgba(255,92,114,.30)'); gr.addColorStop(1, 'rgba(20,241,149,0)');
    x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo(X(p.t), Y(p.v)) : x.moveTo(X(p.t), Y(p.v)))); x.lineTo(X(tB), H - B); x.lineTo(X(tA), H - B); x.closePath(); x.fillStyle = gr; x.fill();
    x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo(X(p.t), Y(p.v)) : x.moveTo(X(p.t), Y(p.v)))); x.strokeStyle = col; x.lineWidth = 2; x.lineJoin = 'round'; x.shadowColor = col; x.shadowBlur = 12; x.stroke(); x.shadowBlur = 0;
    const eqAt = (t) => { let b = pts[0]; for (const p of pts) { if (p.t <= t) b = p; else break; } return b.v; };
    // operazioni chiuse sulla curva
    const best = s.pnlBox && s.pnlBox.best; let bestPt = null;
    for (const t of (s.trades || []).filter((q) => q.closedAt && q.closedAt >= tA && q.closedAt <= tB)) {
      const cx = X(t.closedAt), cy = Y(eqAt(t.closedAt)); const isBest = best && t.symbol === best.symbol && Math.abs(t.pnl - best.pnl) < 1e-12;
      if (isBest) bestPt = { cx, cy, t }; x.fillStyle = t.pnl >= 0 ? '#14F195' : '#ff5c72'; x.strokeStyle = '#0b0616'; x.lineWidth = 1.2; x.beginPath(); x.arc(cx, cy, isBest ? 4.5 : 2.8, 0, 6.3); x.fill(); x.stroke();
    }
    if (bestPt) { const lab = `$${bestPt.t.symbol} ${pctSg(bestPt.t.pnlPct, 0)}`; x.font = '700 10px ui-monospace,monospace'; const w = x.measureText(lab).width + 14; const bx = Math.min(L + pw - w, Math.max(L, bestPt.cx - w / 2)); const by = Math.max(6, bestPt.cy - 30);
      x.fillStyle = '#ffc65c'; x.beginPath(); (x.roundRect || x.rect).call(x, bx, by, w, 18, 9); x.fill(); x.fillStyle = '#1a0f05'; x.textBaseline = 'middle'; x.fillText(lab, bx + 7, by + 9.5); x.strokeStyle = '#ffc65c'; x.lineWidth = 1; x.beginPath(); x.moveTo(bestPt.cx, by + 18); x.lineTo(bestPt.cx, bestPt.cy - 5); x.stroke(); }
    const ly = Y(pts[pts.length - 1].v); x.fillStyle = col; x.shadowColor = col; x.shadowBlur = 10; x.beginPath(); x.arc(X(tB), ly, 3.4, 0, 6.3); x.fill(); x.shadowBlur = 0;
    tag(x, s.base === 'SOL' ? nf(pts[pts.length - 1].v, 4) : nf(pts[pts.length - 1].v, 2), L + pw + 3, Math.min(H - B - 8, Math.max(T + 8, ly)), '#04140d', col);
    x.fillStyle = 'rgba(200,185,235,.5)'; x.font = '10px ui-monospace,monospace'; x.textBaseline = 'alphabetic'; x.textAlign = 'center';
    for (const f of [0.05, 0.5, 0.95]) x.fillText(hmR(tA + (tB - tA) * f), L + pw * f, H - 6); x.textAlign = 'left';
  }

  // registro in stile codice, generato dalla vera attività del bot
  function gbLog(s) {
    const box = $('#gCode'); if (!box) return;
    const r = (s.copy && s.copy.rules) || {}; const ev = [];
    const buy = (sym, cost, tpPct, slPct, entry, who, t) => { ev.push({ t, o: 0, h: `<span class="k">buy</span>(<span class="s">"$${esc(sym)}"</span>, ${esc(gbAmt(s, cost))}, tp=${pctSg(tpPct, 0)}, sl=${pctSg(-Math.abs(slPct), 0)})`, n: `<span class="c">  # filled ${pxF(entry)} · ${esc(who || '—')} · ${hmR(t)}</span>` }); };
    for (const p of s.positions || []) buy(p.symbol, p.costBase, p.tpPct, p.slPct, p.entryPrice, p.copy && (p.copy.username || short(p.copy.wallet)), p.openedAt);
    for (const t of s.trades || []) {
      if (t.perp) continue;
      buy(t.symbol, t.costBase, t.tpPct != null ? t.tpPct : r.tpPct, t.slPct != null ? t.slPct : r.slPct, t.entryPrice, t.copy && (t.copy.username || short(t.copy.wallet)), t.openedAt);
      for (const q of t.partials || []) ev.push({ t: q.t, o: 1, h: `<span class="k y">sell</span>(<span class="s">"$${esc(t.symbol)}"</span>, ${q.pct}%) <span class="c"># presa parziale ${pctSg(q.change, 0)}</span>`, n: `<span class="${q.pnl >= 0 ? 'g' : 'r'}">  → pnl ${esc(gbSigned(s, q.pnl))}</span>` });
      const big = s.pnlBox && s.pnlBox.best && t.symbol === s.pnlBox.best.symbol && Math.abs(t.pnl - s.pnlBox.best.pnl) < 1e-12;
      const win = t.pnl >= 0;
      ev.push({ t: t.closedAt || t.openedAt, o: 2, big, h: `<span class="k ${win ? 'y' : 'r'}">${win ? 'sell' : 'stop'}</span>(<span class="s">"$${esc(t.symbol)}"</span>) <span class="c"># ${esc(shortReason(t.reason))} ${pctSg(t.pnlPct, 0)}${big ? ' <b class="bigtag">BIG</b>' : ''}</span>`, n: `<span class="${win ? 'g' : 'r'}">  → pnl ${esc(gbSigned(s, t.pnl))} · tenuta ${heldTxt((t.closedAt || 0) - (t.openedAt || 0))}</span>` });
    }
    for (const k of (s.copy && s.copy.skips) || []) ev.push({ t: k.t, o: 3, h: `<span class="k">check</span>(<span class="s">"${/^[1-9A-HJ-NP-Za-km-z]{32,}$/.test(k.symbol || '') ? esc(short(k.symbol)) : '$' + esc(k.symbol || '?')}"</span>) <span class="c"># ${esc(k.user || '')} · ${hmR(k.t)}</span>`, n: `<span class="m">  → skip: ${esc(shortReason(k.reason, 70))}</span>` });
    ev.sort((a, b) => a.t - b.t || a.o - b.o);
    const keep = ev.slice(-44); const base = ev.length - keep.length; let ln = base * 2;
    const html = keep.map((e) => { ln++; const a = `<div class="ln${e.big ? ' big' : ''}"><i>${ln}</i><span>${e.h}</span></div>`; ln++; return a + `<div class="ln${e.big ? ' big' : ''}"><i>${ln}</i><span>${e.n}</span></div>`; }).join('') || '<div class="ln"><i>1</i><span class="c"># nessuna operazione ancora: appena un trader seguito compra, appare qui</span></div>';
    if (box.dataset.h !== html) { const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30 || !box.dataset.h; box.dataset.h = html; box.innerHTML = html; if (stick) box.scrollTop = box.scrollHeight; }
    const bd = $('#logBadge'); const run = s.killed ? ['stop', 'err'] : !s.trading ? ['in pausa', 'warn'] : ['running', 'ok']; bd.textContent = run[0]; bd.className = 'g-badge ' + run[1];
    const sk = (((s.copy || {}).dash || {}).scan || {}).skipped || 0; $('#logCnt').textContent = `${s.wins + s.losses} chiuse · ${sk} saltate`;
    const lb = $('#logBal'); tween('logBal', lb, s.equity, baseFmt(s)); $('#logLive').classList.toggle('off', !s.live || !s.trading);
    const lx = $('#logX'); lx.textContent = 'x' + nf(s.roi, 2); lx.className = 'gchip ' + (s.roi >= 1 ? 'up' : 'down');
  }

  function gbSelected(s) { const items = gbItems(s); return items.find((i) => i.key === gbSel.key) || items[0] || null; }
  function renderGB(s) {
    if (!$('#gb')) return;
    const items = gbItems(s); let sel = items.find((i) => i.key === gbSel.key); if (!sel) { sel = items[0] || null; gbSel.key = sel ? sel.key : null; }
    const pb = s.pnlBox || {}; const fmt = baseFmt(s);
    // pillole
    const dsh = ((s.copy || {}).dash || {}); const sc = dsh.scan || { txs: 0, buys: 0 };
    $('#scanN').textContent = nf(sc.buys || 0, 0); $('#pScan').title = `${nf(sc.buys || 0, 0)} acquisti dei trader seguiti controllati · ${nf(sc.txs || 0, 0)} transazioni lette`;
    const st = pb.winStreak || 0; $('#streakN').textContent = st; $('#pStreak').classList.toggle('hot', st > 0);
    const sp = $('#statusPill'); const off = sp.dataset.off === '1';
    const sv = off ? ['OFFLINE', 'warn'] : s.killed ? ['STOP', 'bad'] : !s.trading ? ['PAUSA', 'warn'] : !s.live ? ['IN ATTESA', 'warn'] : s.mode === 'REAL' ? ['LIVE · REALE', 'real'] : ['SIM', 'ok'];
    $('#statusT').textContent = sv[0]; sp.className = 'gpill st ' + sv[1];
    // saldo
    const d = s.equity - s.startEquity; const chip = $('#balChip'); chip.textContent = `${gbSigned(s, d)} · x${nf(s.roi, 2)}`; chip.className = 'gchip ' + (d >= 0 ? 'up' : 'down');
    $('#balFrom').textContent = 'da ' + gbAmt(s, s.startEquity);
    const eq = [s.baseUsd ? `≈ ${nf(s.equity * s.baseUsd, 2)} $` : null, s.equityEur != null ? `≈ ${eur(s.equityEur)}` : null].filter(Boolean).join(' · ');
    $('#eqEur').textContent = (s.mode === 'REAL' ? 'REALE · ' : 'SIM · ') + eq;
    // vincita migliore
    const b = pb.best; $('#winAmt').textContent = b ? gbSigned(s, b.pnl) : '—';
    $('#winTok').textContent = b ? `$${b.symbol} ${pctSg(b.pnlPct, 0)}` : 'nessuna vincita ancora';
    $('#winBy').textContent = b ? `${b.trader ? 'di ' + b.trader + ' · ' : ''}${b.closedAt ? hmR(b.closedAt) : ''}` : '';
    // win rate
    const cl = s.wins + s.losses; const wr = s.winRate; $('#wrPct').textContent = wr == null ? '—' : nf(wr, 0) + '%';
    $('#wrArc').setAttribute('stroke-dasharray', `${wr == null ? 0 : (113.1 * wr) / 100} 113.1`); $('#wrArc').style.opacity = wr ? 1 : 0;
    $('#wrWL').innerHTML = cl ? `<b class="mint">${s.wins}</b> V · <b class="red">${s.losses}</b> P` : '<span class="mu">nessuna chiusa</span>';
    gbRenderTabs(s, items, sel); gbPair(s, sel); gbPos(s, sel);
    gbLoadCandles(sel); gbDrawCandles(s, sel); gbDrawEq(s); gbLog(s);
  }
  window.addEventListener('resize', () => { if (S) { gbDrawCandles(S, gbSelected(S)); gbDrawEq(S); } });
  // orologio (ora italiana) e altezza dell'intestazione fissa
  (function () {
    const clk = () => { const e = $('#clockT'); if (e) e.textContent = new Date().toLocaleString('it-IT', { timeZone: 'Europe/Rome', weekday: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ''); };
    clk(); setInterval(clk, 15000);
    const tb = $('#topbar'); const setH2 = () => document.documentElement.style.setProperty('--tbh', tb.offsetHeight + 'px');
    if (window.ResizeObserver) new ResizeObserver(setH2).observe(tb); window.addEventListener('resize', setH2); setH2();
  })();

  function render(s) {
    if (!s) return;
    const real = s.mode === 'REAL';
    document.body.classList.toggle('is-real', real);
    $('#demoPill').classList.toggle('hidden', !(s.host && s.host.demo));
    const loopBox = $('#hostLoop');
    if (loopBox) {
      const blocked = !!(s.host && s.host.published && s.host.loop === false);
      loopBox.classList.toggle('hidden', !blocked);
      loopBox.textContent = blocked ? 'Questo hosting non tiene acceso un processo continuo: la dashboard e lo storico SIM restano, ma le copie non possono girare in background. Premere Avvia non avvia il ciclo.' : '';
    }
    $('#statusPill').dataset.off = '0';
    renderDash(s);
    try { renderGB(s); } catch (err) { console.error('dashboard', err); }
    try { renderNow(s); } catch {}
    if (!pushInit) { pushInit = true; pushRefresh().catch(() => {}); }
    renderBoard(s);
    $('#heroMeta').textContent = `${nf(s.equity, s.base === 'SOL' ? 4 : 2)} ${s.base} · vincenti ${s.winRate == null ? '—' : nf(s.winRate, 0) + '%'} (${s.wins}/${s.wins + s.losses}) · commissioni ${nf(s.fees, s.base === 'SOL' ? 5 : 3)} ${s.base} · ROI ${nf(s.roi, 2)}x`;
    const kb = $('#killBox'); kb.classList.toggle('hidden', !s.killed);
    if (s.killed) kb.innerHTML = `<b>Kill switch attivo.</b> ${esc(s.killReason || '')} · Il bot ha venduto tutto e si è fermato. Per ripartire: Impostazioni → Riarma.`;
    const g = s.desk || { execs: [], analysts: [], corrections: [] };
    const eb = $('#entryBlock'); const blockTxt = s.entryBlock ? '⏸ ' + (g.realWaiting || s.entryBlock) + ' Le posizioni già aperte restano gestite.' : g.realNote ? 'ℹ️ ' + g.realNote : '';
    eb.classList.toggle('hidden', !blockTxt); eb.textContent = blockTxt;
    if ($('#sA')) tween('sA', $('#sA'), s.counters.analyzed, (v) => Math.round(v).toLocaleString('it-IT'));
    renderPnl(s);
    if (tab === 'set') renderCopyRules(s);
    $('#secSpot').textContent = s.cfg.realSpot ? 'ACCESO (swap veri)' : 'spento'; $('#secSpot').className = s.cfg.realSpot ? 'red' : 'mint';
    renderWallet(s);
    renderWhy(s);
    const ob = $('#otherBook'); if (ob) { ob.classList.toggle('hidden', !s.otherBook);
      if (s.otherBook) ob.textContent = `⚠️ ${s.otherBook.open} ${s.otherBook.open === 1 ? 'posizione aperta' : 'posizioni aperte'} nel conto ${s.otherBook.mode === 'REAL' ? 'REALE' : 'SIMULAZIONE'} (${s.otherBook.symbols.map((x) => '$' + x).join(', ')}): non sono nel capitale mostrato qui. Passa a quella modalità per vederle.`; }
    const pb = $('#posBadge'); if (pb) { pb.classList.toggle('hidden', !s.positions.length); pb.textContent = s.positions.length; }
    // posizioni
    const d = s.base === 'SOL' ? 4 : 2;
    $('#posN').textContent = `${s.positions.length} / ${s.cfg.maxOpen}`; $('#homePosN').textContent = `${s.positions.length}/${s.cfg.maxOpen}`;
    $('#pos').innerHTML = s.positions.map((p) => posCard(p, s, false)).join('') || '<div class="empty">Nessuna posizione aperta: le copie partono quando un trader seguito compra un token che passa i filtri.</div>';
    setH($('#homePos'), s.positions.slice(0, 5).map((p) => posCard(p, s, true)).join('') + (s.positions.length > 5 ? `<button class="lnk more" data-go="pos" type="button">+${s.positions.length - 5} altre ›</button>` : '') || '<div class="empty glass">Nessuna posizione aperta.</div>');
    $('#histN').textContent = s.trades.length ? `${s.trades.length} chiuse` : '';
    $('#hist').innerHTML = s.trades.length ? `<table class="h">${s.trades.slice(0, 25).map((t) => `<tr><td>${hhmm(t.closedAt)}</td><td><b>$${esc(t.symbol)}</b> <span class="side ${t.side === 'SHORT' ? 'short' : 'long'}">${t.side === 'SHORT' ? '▼ S' : '▲ L'}${t.lev > 1 ? ' ' + t.lev + 'x' : ''}</span><div class="mu" style="font-size:11px">${esc(t.reason)}</div></td><td class="r ${t.pnl >= 0 ? 'mint' : 'red'}">${t.pnl >= 0 ? '+' : ''}${nf(t.pnl, d)}<div style="font-size:11px">${nf(t.pnlPct, 2)}%</div></td><td class="r">${t.sigClose ? `<a href="https://solscan.io/tx/${t.sigClose}" target="_blank" rel="noopener">tx</a>` : '<span class="mu">sim</span>'}</td></tr>`).join('')}</table>` : '<div class="empty">Ancora nessuna operazione chiusa.</div>';
    // portafogli
    const wb = s.wallet.balances; const ub = s.user.balances;
    $('#wallet').innerHTML = `
      <div class="kv"><span>Wallet del bot</span><span class="addr">${s.wallet.exists ? `<a href="https://solscan.io/account/${s.wallet.publicKey}" target="_blank" rel="noopener">${short(s.wallet.publicKey)}</a> ${s.wallet.unlocked ? '🔓' : '🔒'}` : 'non creato'}</span></div>
      ${wb ? `<div class="kv"><span>Saldo bot</span><span>${nf(wb.sol, 4)} SOL · ${nf(wb.usdc, 2)} USDC</span></div>` : ''}
      <div class="kv"><span><i class="srcb ph">Phantom</i></span><span class="addr">${s.user.address ? short(s.user.address) : 'non collegato'}</span></div>
      ${ub ? `<div class="kv"><span>Saldo Phantom</span><span>${nf(ub.sol, 4)} SOL · ${nf(ub.usdc, 2)} USDC</span></div>` : ''}
      <div class="kv"><span>Prelievi verso</span><span class="addr">${s.user.withdrawAddress ? short(s.user.withdrawAddress) : '— (impostato al primo deposito)'}</span></div>
      ${s.realTxs.length ? `<div class="lbl" style="margin-top:6px">Transazioni reali</div>${s.realTxs.slice(0, 6).map((x) => `<div class="kv"><span>${hhmm(x.t)} ${esc(x.label)}</span><a href="${x.url}" target="_blank" rel="noopener">${x.err ? '⚠ ' : ''}Solscan</a></div>`).join('')}` : ''}
      ${s.lastErr ? `<div class="mu" style="font-size:11px">Ultimo avviso: ${esc(s.lastErr)}</div>` : ''}`;
    // pulsante Avvia/Pausa
    const run = $('#runBtn'); run.classList.toggle('on', s.trading);
    run.innerHTML = s.trading ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg><span>Pausa</span>' : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><span>Avvia</span>';
    $('#navPh').textContent = s.user.address ? short(s.user.address).slice(0, 6) : 'Phantom';
  }

  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-closepos]'); if (!b) return;
    b.disabled = true;
    try { await api('/api/close', { id: b.dataset.closepos }); toast('Posizione chiusa'); } catch (er) { toast(er.message); b.disabled = false; }
  });

  // ---------- bottom sheet
  function openSheet(html, mount, live) {
    const body = $('#sheetBody');
    const paint = () => { body.innerHTML = typeof html === 'function' ? html() : html; $$('[data-close]', body).forEach((b) => b.addEventListener('click', closeSheet)); mount && mount(body); };
    paint();
    sheetRefresh = live ? () => { if (!body.contains(document.activeElement) || document.activeElement === document.body) paint(); } : null;
    $('#sheetBg').classList.remove('hidden'); requestAnimationFrame(() => { $('#sheetBg').classList.add('open'); $('#sheet').classList.add('open'); });
  }
  function closeSheet() { sheetRefresh = null; $('#sheet').classList.remove('open'); $('#sheetBg').classList.remove('open'); setTimeout(() => $('#sheetBg').classList.add('hidden'), 250); }
  $('#sheetBg').addEventListener('click', closeSheet);

  // ---------- Phantom
  function provider() {
    const p = (window.phantom && window.phantom.solana) || window.solana;
    return p && p.isPhantom ? p : null;
  }
  function phantomDeepLink() { return `https://phantom.app/ul/browse/${encodeURIComponent(location.href)}?ref=${encodeURIComponent(location.origin)}`; }
  async function connectPhantom() {
    const p = provider();
    if (!p) {
      if (isMobile) {
        openSheet(`<h4>Apri in Phantom</h4><p class="note">Su iPhone il collegamento funziona dentro l'app Phantom. Tocca il pulsante: si aprirà questa pagina nel browser interno di Phantom, dove potrai collegare il wallet e firmare il deposito. Lì dovrai inserire di nuovo il PIN.</p>
          <div class="btns"><a class="btn pri" href="${phantomDeepLink()}">Apri in Phantom</a><button class="btn ghost" data-close>Annulla</button></div>
          <p class="note">Se Phantom non si apre, installalo dall'App Store, poi in Phantom tocca la lente (Esplora) e incolla questo indirizzo: <span class="addr">${esc(location.origin)}</span></p>`);
      } else {
        openSheet(`<h4>Phantom non trovato</h4><p class="note">Installa l'estensione Phantom per il tuo browser (Chrome, Brave, Edge o Firefox) da <a href="https://phantom.com/download" target="_blank" rel="noopener">phantom.com/download</a>, poi ricarica questa pagina.</p><div class="btns"><button class="btn ghost" data-close>Ok</button></div>`);
      }
      return null;
    }
    const r = await p.connect();
    const addr = r.publicKey.toString();
    await api('/api/user-wallet', { address: addr });
    toast('Phantom collegato: ' + short(addr));
    return addr;
  }
  let web3p = null;
  function loadWeb3() {
    if (window.solanaWeb3) return Promise.resolve(window.solanaWeb3);
    if (!web3p) web3p = new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/vendor/web3.js'; s.onload = () => res(window.solanaWeb3); s.onerror = () => rej(new Error('Libreria Solana non caricata')); document.head.appendChild(s); });
    return web3p;
  }
  async function doDeposit(amount, currency, out) {
    const p = provider(); if (!p) { await connectPhantom(); return; }
    if (!p.isConnected || !p.publicKey || p.publicKey.toString() !== S.user.address) await connectPhantom();
    out.textContent = 'Preparo la transazione…';
    const r = await api('/api/deposit/build', { amount, currency });
    const w3 = await loadWeb3();
    const bytes = Uint8Array.from(atob(r.transaction), (c) => c.charCodeAt(0));
    const tx = w3.VersionedTransaction.deserialize(bytes);
    out.textContent = 'Conferma la transazione in Phantom…';
    const { signature } = await p.signAndSendTransaction(tx);
    out.innerHTML = `Inviata. Attendo conferma on-chain… <a href="https://solscan.io/tx/${signature}" target="_blank" rel="noopener">Solscan</a>`;
    await api('/api/deposit/confirm', { signature });
    out.innerHTML = `✅ Deposito confermato. <a href="https://solscan.io/tx/${signature}" target="_blank" rel="noopener">Vedi su Solscan</a>`;
    toast('Deposito confermato');
  }


  // ---------- azioni (barra in alto e scheda Sicurezza)
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); if (!b || !S) return;
    const a = b.dataset.a;
    try {
      if (a === 'phantom') { if (S.user.address) phantomSheet(); else await connectPhantom(); }
      if (a === 'budget') openSetup(true);
      if (a === 'deposit') depositSheet();
      if (a === 'toggle') {
        b.disabled = true;
        try {
          if (S.trading) { await api('/api/trading', { on: false }); toast('⏸ Bot in pausa: le posizioni aperte restano protette da stop e target'); }
          else { await api('/api/trading', { on: true }); toast('🚀 Copytrading avviato: copio i trader che segui'); }
        } finally { b.disabled = false; }
      }
      if (a === 'rearm') { await api('/api/rearm', {}); toast('Bot riarmato: ora premi Avvia'); }
      if (a === 'withdraw') withdrawSheet();
      if (a === 'settings') settingsSheet();
      if (a === 'guide') realGuide();
      if (a === 'botwallet') { settingsSheet(); setTimeout(() => { const pw = $('#sPw'); if (pw) pw.closest('.grp').scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 120); }
    } catch (er) { toast(er.message, 4500); }
  });


  function phantomSheet() {
    openSheet(() => `<h4>Phantom</h4>
      <div class="card wallet" style="margin-top:10px"><div class="kv"><span>Collegato</span><span class="addr">${esc(S.user.address || '—')}</span></div>
      ${S.user.balances ? `<div class="kv"><span>Saldo</span><span>${nf(S.user.balances.sol, 4)} SOL · ${nf(S.user.balances.usdc, 2)} USDC</span></div>` : ''}
      <div class="kv"><span>Prelievi verso</span><span class="addr">${esc(S.user.withdrawAddress || '— (al primo deposito)')}</span></div></div>
      <div class="btns"><button class="btn pri" id="phRe">Ricollega / cambia account</button><button class="btn ghost" data-close>Chiudi</button></div>
      <p class="note">L'indirizzo di prelievo viene fissato al primo deposito. Per cambiarlo serve la password del wallet del bot (Wallet → Wallet bot).</p>`, (b) => {
      $('#phRe', b).addEventListener('click', async () => { try { await connectPhantom(); closeSheet(); } catch (er) { toast(er.message); } });
    });
  }

  function depositSheet() {
    const cur = S.base;
    openSheet(`<h4>Deposita sul bot</h4>
      <p class="note">Sposti fondi dal tuo Phantom al wallet dedicato del bot. Firmi tu in Phantom: nessuno può muovere i tuoi fondi senza la tua conferma. Aggiungo ${S.cfg.feeReserveSol} SOL di riserva per le commissioni.</p>
      ${S.mode === 'SIM' ? '<div class="warn">Sei in SIMULAZIONE: il deposito è reale ma il bot userà i fondi solo dopo che attivi la modalità REALE.</div>' : ''}
      <div class="field"><span>Valuta</span><div class="seg" id="dCur"><button data-v="USDC" class="${cur === 'USDC' ? 'on' : ''}">USDC</button><button data-v="SOL" class="${cur === 'SOL' ? 'on' : ''}">SOL</button></div></div>
      <label class="field"><span>Importo (il tuo budget)</span><input class="in" id="dAmt" type="number" inputmode="decimal" step="any" value="${S.cfg.budget}"></label>
      <div class="note" id="dInfo"></div>
      <div class="btns"><button class="btn pri" id="dGo">Firma in Phantom e deposita</button><button class="btn ghost" data-close>Annulla</button></div>
      <div class="note" id="dOut"></div>`, (b) => {
      let c = cur;
      const info = () => { const a = Number($('#dAmt', b).value) || 0; $('#dInfo', b).textContent = `Da ${S.user.address ? short(S.user.address) : 'Phantom (da collegare)'} → bot ${S.wallet.exists ? short(S.wallet.publicKey) : '(da creare in Impostazioni)'} · ≈ ${eur(a * (rateEur(c) || 0))}${c !== S.base ? ` · attenzione: la valuta base del bot è ${S.base}` : ''}`; };
      $('#dCur', b).addEventListener('click', (e) => { const x = e.target.closest('button'); if (!x) return; c = x.dataset.v; $$('#dCur button', b).forEach((y) => y.classList.toggle('on', y === x)); info(); });
      $('#dAmt', b).addEventListener('input', info); info();
      $('#dGo', b).addEventListener('click', async (e) => {
        e.target.disabled = true;
        try {
          if (!S.wallet.exists) throw new Error('Crea prima il wallet del bot: Wallet → Wallet bot');
          if (!S.user.address) { await connectPhantom(); if (!provider()) return; }
          await doDeposit(Number($('#dAmt', b).value), c, $('#dOut', b));
        } catch (er) { $('#dOut', b).innerHTML = `<span class="red">${esc(er.message)}</span>`; }
        e.target.disabled = false;
      });
    });
  }

  function withdrawSheet() {
    if (S.mode === 'SIM') {
      openSheet(`<h4>Preleva tutto (simulazione)</h4><p class="note">In simulazione non ci sono fondi veri: chiudo tutte le posizioni simulate al prezzo di mercato attuale e metto in pausa i bot.</p>
        <div class="btns"><button class="btn pri" id="wGo">Chiudi tutto</button><button class="btn ghost" data-close>Annulla</button></div><div class="note" id="wOut"></div>`, (b) => {
        $('#wGo', b).addEventListener('click', async (e) => { e.target.disabled = true; try { const r = await api('/api/withdraw', {}); $('#wOut', b).textContent = `Fatto. Saldo simulato: ${nf(r.cash, 4)} ${S.base}`; } catch (er) { $('#wOut', b).textContent = er.message; } });
      });
      return;
    }
    openSheet(`<h4>Preleva tutto</h4>
      <p class="note">Il bot si ferma, vende tutte le posizioni, poi invia tutti gli USDC e i SOL al tuo Phantom:</p>
      <div class="card addr" style="margin-top:8px">${esc(S.user.withdrawAddress || 'nessun indirizzo: fai prima un deposito')}</div>
      <label class="field"><span>Password del wallet del bot</span><input class="in" id="wPw" type="password" autocomplete="current-password"></label>
      <div class="btns"><button class="btn dan" id="wGo">Vendi tutto e preleva</button><button class="btn ghost" data-close>Annulla</button></div><div class="note" id="wOut"></div>`, (b) => {
      $('#wGo', b).addEventListener('click', async (e) => {
        e.target.disabled = true; $('#wOut', b).textContent = 'Vendo le posizioni e invio i fondi… può richiedere un minuto.';
        try { const r = await api('/api/withdraw', { password: $('#wPw', b).value }); $('#wOut', b).innerHTML = '✅ Prelievo completato: ' + r.steps.map((s) => `<a href="https://solscan.io/tx/${s.sig}" target="_blank" rel="noopener">${s.step}</a>`).join(' · '); }
        catch (er) { $('#wOut', b).innerHTML = `<span class="red">${esc(er.message)}</span>`; e.target.disabled = false; }
      });
    });
  }

  // guida alla modalità reale (checklist che si aggiorna da sola)
  function realGuide() {
    const draw = () => {
      const w = S.wallet, bal = w.balances; const need = S.cfg.budget;
      const have = bal ? (S.base === 'SOL' ? Math.max(0, bal.sol - S.cfg.feeReserveSol) : bal.usdc) : 0;
      const fund = need > 0 ? Math.min(1, have / need) : 0;
      const step = (ok, n, t, body) => `<div class="card" style="margin-top:10px"><div class="row"><b style="color:${ok ? 'var(--mint)' : '#fff'}">${ok ? '✓' : n}</b><b>${t}</b></div>${ok ? '' : `<div style="margin-top:8px">${body}</div>`}</div>`;
      return `<h4>Trading reale</h4><p class="note">Quattro passi. Il bot opera solo con il wallet dedicato e non userà mai più di ${nf(need, 4)} ${S.base}.</p>
      ${step(w.exists && w.unlocked, '1', w.exists ? 'Sblocca il wallet del bot' : 'Crea il wallet del bot', `<input class="in" id="g1" type="password" placeholder="${w.exists ? 'Password del wallet' : 'Nuova password (min. 8 caratteri)'}"><button class="btn pri" style="margin-top:8px" id="g1b">${w.exists ? 'Sblocca' : 'Crea wallet cifrato'}</button>`)}
      ${step(!!S.user.address, '2', 'Collega Phantom', '<button class="btn pri" id="g2b">Collega Phantom</button>')}
      <div class="card" style="margin-top:10px"><div class="row"><b style="color:${fund >= 1 ? 'var(--mint)' : '#fff'}">${fund >= 1 ? '✓' : '3'}</b><b>Deposita il budget</b><span class="sp"></span><span class="mu">${nf(have, 4)} / ${nf(need, 4)} ${S.base}</span></div>
        <div class="bar" style="margin-top:10px"><i style="width:${fund * 100}%"></i></div>${fund >= 1 ? '' : '<button class="btn pri" style="margin-top:10px" id="g3b">Deposita da Phantom</button>'}</div>
      ${step(S.mode === 'REAL', '4', 'Attiva la modalità reale', `<div class="warn">Soldi veri: puoi perderli. La strategia non garantisce profitti. Il PC deve restare acceso.</div><input class="in" id="g4" placeholder="Scrivi: ATTIVA REALE" style="margin-top:8px" autocapitalize="characters"><button class="btn dan" style="margin-top:8px" id="g4b">Attiva modalità reale</button>`)}
      <div class="btns"><button class="btn ghost" data-close>Chiudi</button></div><div class="err" id="gErr"></div>`;
    };
    openSheet(draw, (b) => {
      const err = (e) => { const x = $('#gErr', b); if (x) x.textContent = e.message; };
      const g1 = $('#g1b', b); if (g1) g1.addEventListener('click', async () => { try { await api(S.wallet.exists ? '/api/wallet/unlock' : '/api/wallet/create', { password: $('#g1', b).value }); toast(S.wallet.exists ? 'Wallet sbloccato' : 'Wallet creato e cifrato'); S = await api('/api/state'); sheetRefresh && sheetRefresh(); } catch (e) { err(e); } });
      const g2 = $('#g2b', b); if (g2) g2.addEventListener('click', () => connectPhantom().catch(err));
      const g3 = $('#g3b', b); if (g3) g3.addEventListener('click', depositSheet);
      const g4 = $('#g4b', b); if (g4) g4.addEventListener('click', async () => { try { await api('/api/mode', { mode: 'REAL', confirm: $('#g4', b).value.trim() }); toast('Modalità REALE attiva. Premi Avvia quando vuoi.'); closeSheet(); } catch (e) { err(e); } });
    }, true);
  }

  // ---------- impostazioni
  function settingsSheet() {
    const c = S.cfg;
    const num = (k, label, step = 'any') => `<label class="field"><span>${label}</span><input class="in" data-k="${k}" type="number" inputmode="decimal" step="${step}" value="${c[k]}"></label>`;
    const core = [['SOL', 'So11111111111111111111111111111111111111112'], ['BTC', 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij'], ['ETH', '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs'], ['JUP', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'], ['RAY', '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R'], ['KMNO', 'KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS'], ['JTO', 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL'], ['PYTH', 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3'], ['ORCA', 'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE'], ['RENDER', 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof'], ['HNT', 'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux'], ['W', '85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ']];
    const custom = c.tokens.filter((m) => !core.some(([, x]) => x === m));
    openSheet(`<h4>Impostazioni</h4>
      <div class="grp"><span class="lbl">Modalità</span>
        <div class="card"><div class="row"><b>${S.mode === 'REAL' ? 'REALE · soldi veri' : 'SIMULAZIONE'}</b><span class="sp"></span><button class="chip" id="sMode">${S.mode === 'REAL' ? 'Passa a simulazione' : 'Passa a reale…'}</button></div></div></div>
      <div class="grp"><span class="lbl">Gestione del rischio</span><div class="grid2">
        ${num('maxLossPct', 'Kill switch: perdita totale %')}${num('maxLossAbs', `Kill switch: perdita max (${S.base}, 0=off)`)}
        ${num('cycleSec', 'Scansione ogni (secondi)', '1')}${num('slippageBps', 'Slippage (bps, 100=1%)', '1')}
        ${num('maxPriceImpactPct', 'Impatto prezzo max %')}${num('cooldownMin', 'Pausa dopo un token (min)', '1')}
        ${num('maxHoldMin', 'Durata max posizione (min)', '1')}${num('feeReserveSol', 'Riserva SOL commissioni')}</div>
        <p class="note">Margine per operazione, posizioni max, esposizione e limite giornaliero si regolano con i cursori in Impostazioni → Rischio della sala (ora: ${c.maxTradePct}% · ${c.maxOpen} posizioni · ${c.maxExposurePct}% · −${c.dailyLossPct}%/giorno). Stop-loss e target sono calcolati sulla volatilità (ATR).</p></div>
      <div class="grp"><span class="lbl">Strategia</span>
        <div class="switch"><span>TREND 2–4H: Alpha e Omega entrano solo sui segnali a 4 ore</span><span class="toggle ${c.trendOn ? 'on' : ''}" data-t="trendOn"></span></div>
        <p class="note">Scelta di Samuele. Backtest fuori campione: profit factor 1,11, +7,6% in 12 mesi, drawdown 22%, 2 trimestri su 4 in perdita: rischiosa, nessun guadagno garantito. Spento = vecchia logica a consenso 1 minuto (in perdita nei test).</p></div>
      <div class="grp"><span class="lbl">Short (LONG + SHORT)</span>
        <div class="switch"><span>Short su SOL, BTC, ETH (Jupiter Perps, collaterale USDC)</span><span class="toggle ${c.shortsOn ? 'on' : ''}" data-t="shortsOn"></span></div>
        <div class="switch"><span>Long con leva su SOL, BTC, ETH (spento = solo short)</span><span class="toggle ${c.perpLongs ? 'on' : ''}" data-t="perpLongs"></span></div>
        <span class="field"><span>Leva perps (minimo 5x)</span></span>
        <div class="seg" id="sLev">${[5, 10].map((l) => `<button type="button" class="${(c.leverage || 5) === l ? 'on' : ''} hot" data-lev="${l}">${l}x</button>`).join('')}</div>
        <input type="hidden" data-k="leverage" value="${c.leverage || 5}">
        <div class="note" id="sLevNote"></div>
        <p class="note">Margine = fino al ${c.maxTradePct}% del capitale × forza del consenso (non cambia con la leva). Commissioni Jupiter: 0,06% apertura + 0,06% chiusura sull'esposizione + prestito orario (oggi ~0,0001%/h, in simulazione contiamo 0,001%/h). Lo stop-loss resta sempre entro il 40% della distanza dalla liquidazione e il bot chiude comunque all'80%; con più leva stop, prese parziali e trailing diventano più stretti. Mai un long e uno short insieme sullo stesso asset.</p>
        ${S.shorts && !S.shorts.realEnabled ? `<p class="note warnTxt">⚠️ ${esc(S.shorts.realMsg)}</p>` : ''}</div>
      <div class="grp"><span class="lbl">Uscite furbe</span>
        <div class="switch"><span>Uscite furbe (prese parziali, trailing, uscite rapide)</span><span class="toggle ${c.smartExits ? 'on' : ''}" data-t="smartExits"></span></div>
        <div class="switch"><span>Prese di profitto parziali</span><span class="toggle ${c.partialTp ? 'on' : ''}" data-t="partialTp"></span></div>
        <div class="grid2">${num('tp1R', 'Presa 1 a × stop (R)')}${num('tp1Pct', 'Presa 1: % venduta', '1')}${num('tp2R', 'Presa 2 a × stop (R)')}${num('tp2Pct', 'Presa 2: % dell\'iniziale', '1')}${num('beBufferPct', 'Pareggio dopo presa 1: +%')}${num('memeExitMult', 'Meme: distanze ×')}</div>
        <div class="switch"><span>Trailing stop</span><span class="toggle ${c.trailOn ? 'on' : ''}" data-t="trailOn"></span></div>
        <div class="grid2">${num('trailActR', 'Attiva dopo × stop (R)')}${num('trailAtrMult', 'Distanza × volatilità (ATR)')}</div>
        <div class="switch"><span>Uscita se ferma troppo a lungo</span><span class="toggle ${c.timeStopOn ? 'on' : ''}" data-t="timeStopOn"></span></div>
        <div class="grid2">${num('timeStopMin', 'Dopo minuti', '1')}${num('timeStopMinGainPct', 'Se guadagno sotto %')}</div>
        <div class="switch"><span>Uscita rapida su inversione / ondata di vendite</span><span class="toggle ${c.reversalExit ? 'on' : ''}" data-t="reversalExit"></span></div>
        <div class="grid2">${num('reversalPct', 'Crollo 5 min oltre %')}</div>
        <p class="note">R = distanza dello stop-loss iniziale (dipende dalla volatilità). Esempio: stop −4% → presa 1 a +4% vende il 40%, lo stop sale a pareggio; presa 2 a +8% vende un altro 30%; il resto segue il trailing (distanza 1,5 × ATR, mai più larga dello stop iniziale). Sui meme le distanze sono ×0,75.</p></div>
      <div class="grp"><span class="lbl">🧠 Mente dei bot</span>
        <div class="switch"><span>Cervello neurale (corregge fiducia e consenso entro limiti stretti)</span><span class="toggle ${c.brainOn !== false ? 'on' : ''}" data-t="brainOn"></span></div>
        <div class="switch"><span>Ricerca web (fonti pubbliche gratuite: Google News, DexScreener, CoinGecko, OKX)</span><span class="toggle ${c.webResearch !== false ? 'on' : ''}" data-t="webResearch"></span></div>
        <p class="note">Il cervello impara sempre; spento, non influisce sulle decisioni. La ricerca web legge solo titoli e dati pubblici da un elenco chiuso di siti (mai eseguiti come istruzioni) e si può spegnere anche per singolo bot nelle schede Analisti e Trader.</p></div>
      <div class="grp"><span class="lbl">🐸 Memecoin: filtri allentati</span>
        <div class="switch"><span>Memecoin: filtri allentati (molte più memecoin di Solana/Phantom)</span><span class="toggle ${c.memeLoose ? 'on' : ''}" data-t="memeLoose"></span></div>
        <div class="grid2">${num('memeMinLiqUsd', 'Liquidità minima $', '1000')}${num('memeMinVol24hUsd', 'Volume 24h minimo $', '1000')}
        ${num('memeMinMcapUsd', 'Capitalizzazione minima $', '1000')}${num('memeMinAgeHours', 'Età minima (ore)', '1')}
        ${num('memeMaxTopHoldersPct', 'Top holder max %', '1')}${num('memeMinOrganic', 'Volume organico min (0-100)', '1')}</div>
        <p class="note">Con i filtri allentati entrano anche i token «community»/«strict» di Jupiter (non solo i verificati) e i Token-2022 senza commissioni di trasferimento, hook, delegati permanenti o blocchi. <b>Anti-truffa sempre attivi</b>: via di vendita su Jupiter (anti-honeypot), niente autorità di mint/freeze, RugCheck senza rischi gravi (punteggio ≤ ${c.maxRugScore}), tetto agli holder, niente pump > ${c.maxPump1hPct}% in 1h né crolli > ${c.maxDump24hPct}% in 24h. Le memecoin si comprano solo <b>spot 1x long</b>, ${c.maxTradePct}% per operazione, con uscite furbe; in REALE serve «Spot REALE». Le memecoin sono molto volatili: nessun guadagno garantito.</p></div>
      <div class="grp"><span class="lbl">Cripto su cui lavorano i bot</span>
        <div class="chips" style="margin-top:4px">${['SOL', 'BTC', 'ETH'].map((x) => `<span class="chip on">${x} · ${c.leverage || 5}x L/S</span>`).join('')}<span class="chip">tutte le altre · spot 1x long</span></div>
        <p class="note">Gli analisti guardano <b>SOL, BTC, ETH più fino a 12 cripto spot</b> scelte ogni 2 minuti fra tutte quelle scambiabili su Solana con Phantom/Jupiter (anche quelle nel tuo Phantom) che superano i filtri di sicurezza: verificate su Jupiter, niente autorità di mint/freeze, niente Token-2022, liquidità ≥ ${Math.round(c.uniMinLiqUsd / 1000)}k $, volume 24h ≥ ${Math.round(c.uniMinVol24hUsd / 1000)}k $, capitalizzazione ≥ ${Math.round(c.uniMinMcapUsd / 1e6)}M $, età ≥ ${c.uniMinAgeDays} giorni, RugCheck e via di vendita su Jupiter. <b>Leva e short solo su SOL, BTC, ETH</b> (Jupiter Perps, min 5x); sulle altre cripto <b>spot 1x, solo long</b>, stessa dimensione (${c.maxTradePct}%) e uscite furbe.</p>
        <div class="switch"><span>Spot 1x solo long sulle cripto senza leva</span><span class="toggle ${c.spotLongs ? 'on' : ''}" data-t="spotLongs"></span></div>
        <div class="switch"><span>Spot REALE (swap veri su Jupiter, soldi veri)</span><span class="toggle ${c.realSpot ? 'on' : ''}" data-t="realSpot" id="sRealSpot"></span></div>
        <p class="note warnTxt">In REALE lo spot compra cripto vere col wallet del bot (rispetta budget, kill switch e limiti giornalieri). È spento finché non lo accendi tu. Leva e short reali restano bloccati fino al test con 5-10 USDC.</p></div>
      <div class="grp"><span class="lbl">Rete Solana</span>${`<label class="field"><span>RPC (gratuito di default; puoi usarne uno tuo)</span><input class="in" data-k="rpcUrl" value="${esc(c.rpcUrl)}"></label>`}</div>
      <div class="btns"><button class="btn pri" id="sSave">Salva impostazioni</button></div><div class="err" id="sErr"></div>
      <div class="grp"><span class="lbl">Portafoglio del bot</span><div class="card wallet">
        <div class="kv"><span>Indirizzo</span><span class="addr">${S.wallet.exists ? esc(S.wallet.publicKey) : 'non creato'}</span></div>
        <div class="kv"><span>Stato</span><span>${S.wallet.exists ? (S.wallet.unlocked ? '🔓 sbloccato' : '🔒 bloccato') : '—'}</span></div></div>
        <label class="field"><span>Password del wallet</span><input class="in" id="sPw" type="password" placeholder="${S.wallet.exists ? 'password' : 'nuova password (min. 8)'}"></label>
        <div class="btns">${S.wallet.exists ? `<button class="btn" id="sUnlock">${S.wallet.unlocked ? 'Blocca' : 'Sblocca'}</button><button class="btn ghost" id="sExport">Esporta chiave privata…</button><button class="btn ghost" id="sWAddr">Imposta indirizzo di prelievo = Phantom collegato</button>` : '<button class="btn pri" id="sCreate">Crea wallet cifrato</button>'}</div>
        ${S.host && !S.host.persistent ? '<div class="warn">Questo server ha un disco temporaneo: a ogni riavvio i file si cancellano. Dopo aver creato il wallet premi “Backup cifrato” e incolla il testo nella variabile WALLET_ENC_JSON dell\'hosting, altrimenti perderai l\'accesso ai fondi del bot.</div>' : ''}
        ${S.wallet.exists ? '<div class="btns"><button class="btn ghost" id="sBackup">Backup cifrato (per l\'hosting)</button></div>' : ''}
        <p class="note">La chiave è cifrata sul server dove gira il bot (scrypt + AES-256-GCM) e non viene mai inviata altrove. Se perdi la password non si recupera: tieni il wallet vuoto quando non serve.</p><div class="note" id="sWOut"></div></div>
      <div class="grp"><span class="lbl">Apri da iPhone</span><div id="sLan" class="note">Carico…</div></div>
      <div class="grp"><span class="lbl">Sessione</span><div class="btns">
        <button class="btn" id="sGuide">Guida trading reale</button>
        <button class="btn" id="sRearm" ${S.killed ? '' : 'disabled'}>Riarma dopo kill switch</button>
        <button class="btn dan" id="sKill">STOP di emergenza (vendi tutto)</button>
        <button class="btn ghost" id="sReset">Nuova sessione di simulazione</button>
        <button class="btn ghost" id="sLogout">Esci</button><button class="btn ghost" data-close>Chiudi</button></div></div>`, (b) => {
      const pw = () => $('#sPw', b).value;
      const out = (t) => { $('#sWOut', b).innerHTML = t; };
      $$('.toggle', b).forEach((t) => t.addEventListener('click', () => {
        if (t.dataset.t === 'realSpot' && !t.classList.contains('on') && !window.confirm('Attivare lo spot REALE? In modalità REALE il bot comprerà cripto vere (solo long, 1x) con il wallet del bot, entro budget e limiti. Ricordati di premere Salva.')) return;
        t.classList.toggle('on');
      }));
      // selettore leva 5x / 10x (minimo 5x) con avviso rosso
      const levNote = (l) => {
        const dist = (S.shorts && S.shorts.liqDist && S.shorts.liqDist[l]) || (100 / l - 0.32);
        const n = $('#sLevNote', b); if (!n) return;
        const txt = `Con ${l}x: liquidazione a circa ${nf(dist, 1)}% di movimento contrario · stop-loss al massimo ${nf(dist * 0.4, 1)}% · chiusura forzata a ${nf(dist * 0.8, 1)}% · esposizione ${nf(c.maxTradePct * l, 0)}% del capitale.`;
        n.className = l >= 5 ? 'note levWarn' : 'note';
        n.textContent = l >= 5 ? `⚠️ Leva alta. ${txt} Un movimento di ${nf(dist, 1)}% contro di te azzera il margine: le perdite sono ${l} volte il movimento del prezzo.` : txt;
      };
      $$('#sLev button', b).forEach((x) => x.addEventListener('click', () => { $$('#sLev button', b).forEach((y) => y.classList.toggle('on', y === x)); $('[data-k="leverage"]', b).value = x.dataset.lev; levNote(Number(x.dataset.lev)); }));
      levNote(c.leverage || 5);
      $('#sSave', b).addEventListener('click', async () => {
        const patch = {}; $$('[data-k]', b).forEach((i) => { patch[i.dataset.k] = i.dataset.k === 'rpcUrl' ? i.value.trim() : Number(i.value); });
        $$('.toggle', b).forEach((t) => { patch[t.dataset.t] = t.classList.contains('on'); });
        try { await api('/api/config', patch); toast('Impostazioni salvate'); closeSheet(); } catch (e) { $('#sErr', b).textContent = e.message; }
      });
      $('#sMode', b).addEventListener('click', async () => { if (S.mode === 'REAL') { try { await api('/api/mode', { mode: 'SIM' }); toast('Modalità simulazione'); closeSheet(); } catch (e) { toast(e.message); } } else { closeSheet(); setTimeout(realGuide, 280); } });
      const on = (id, f) => { const x = $(id, b); if (x) x.addEventListener('click', async () => { try { await f(); } catch (e) { out(`<span class="red">${esc(e.message)}</span>`); } }); };
      on('#sCreate', async () => { const r = await api('/api/wallet/create', { password: pw() }); out('✅ Wallet creato: ' + esc(r.publicKey)); });
      on('#sUnlock', async () => { if (S.wallet.unlocked) { await api('/api/wallet/lock', {}); out('Wallet bloccato'); } else { await api('/api/wallet/unlock', { password: pw() }); out('✅ Sbloccato'); } });
      on('#sExport', async () => { const c2 = prompt('ATTENZIONE: chi ha questa chiave può prendere tutti i fondi del bot. Non condividerla mai.\nScrivi HO CAPITO per continuare:'); if (!c2) return; const r = await api('/api/wallet/export', { password: pw(), confirm: c2.trim() }); out(`<div class="warn">Chiave privata (base58), importabile in Phantom:<br><span class="addr" style="user-select:all">${esc(r.secret)}</span></div>`); });
      on('#sBackup', async () => { const r = await api('/api/wallet/backup', { password: pw() }); out(`<div class="warn">Backup CIFRATO (serve comunque la password per usarlo). Copialo nella variabile <b>WALLET_ENC_JSON</b>:<br><textarea class="in mono" rows="4" readonly style="font-size:11px">${esc(r.walletEncJson)}</textarea></div>`); });
      on('#sWAddr', async () => { if (!S.user.address) throw new Error('Collega prima Phantom'); await api('/api/withdraw-address', { address: S.user.address, password: pw() }); out('✅ Prelievi verso ' + esc(S.user.address)); });
      on('#sGuide', async () => { closeSheet(); setTimeout(realGuide, 280); });
      on('#sRearm', async () => { await api('/api/rearm', {}); toast('Bot riarmato'); closeSheet(); });
      on('#sKill', async () => { if (!confirm('Vendere tutte le posizioni e fermare il bot?')) return; await api('/api/kill', {}); toast('Kill switch attivato'); closeSheet(); });
      on('#sReset', async () => { if (!confirm('Azzerare la simulazione e ripartire dal budget?')) return; await api('/api/reset-sim', {}); toast('Nuova simulazione'); closeSheet(); });
      on('#sLogout', async () => { await api('/api/auth/logout', {}); location.reload(); });
      api('/api/lan').then((r) => { $('#sLan', b).innerHTML = r.urls.length ? `Con l'iPhone sulla stessa Wi-Fi apri <b class="addr">${esc(r.urls[0])}</b> in Safari, entra con il PIN, poi Condividi → <b>Aggiungi alla schermata Home</b>.${r.qr ? `<img class="qr" alt="QR" src="${r.qr}">` : ''}Per usarlo fuori casa leggi la sezione “Accesso da fuori casa” nel file LEGGIMI.` : 'Nessuna rete locale trovata.'; }).catch(() => {});
    });
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').then((reg) => reg.update()).catch(() => {});
  }
  boot();

  document.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-follow]');
    if (f && S) {
      const w = f.dataset.follow; const on = f.dataset.on === '1';
      f.disabled = true;
      try {
        if (on) { await api('/api/copy/unfollow', { wallet: w }); toast('Non lo segui più'); }
        else { await api('/api/copy/follow', { wallet: w }); toast('Trader seguito: copierò i suoi acquisti che passano i filtri'); }
      } catch (er) { toast(er.message, 4500); }
      finally { f.disabled = false; }
      return;
    }
    const ch = e.target.closest('#boardChips [data-bf]');
    if (ch) { boardFilter = ch.dataset.bf; $$('#boardChips [data-bf]').forEach((b) => b.classList.toggle('on', b === ch)); if (S) renderBoard(S); }
    const sw = e.target.closest('[data-cfgb]');
    if (sw && S) {
      const k = sw.dataset.cfgb; const v = !S.cfg[k];
      try { await api('/api/config', { [k]: v }); toast(v ? 'Attivato' : 'Disattivato'); } catch (er) { toast(er.message, 4000); }
    }
  });
  const br = document.getElementById('boardRef');
  if (br) br.addEventListener('click', async () => {
    br.disabled = true; br.textContent = 'Aggiorno…';
    try { await api('/api/copy/refresh', {}); toast('Classifica aggiornata'); } catch (er) { toast(er.message, 4000); }
    finally { br.disabled = false; br.textContent = 'Aggiorna'; }
  });
  document.addEventListener('change', async (e) => {
    const inp = e.target.closest('#copyRules [data-cfg]');
    if (!inp || !S) return;
    const k = inp.dataset.cfg; const n = Number(inp.value);
    if (!Number.isFinite(n)) { toast('Valore non valido'); return; }
    try { await api('/api/config', { [k]: n }); toast('Regola salvata'); } catch (er) { toast(er.message, 4000); }
  });

})();
