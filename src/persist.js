'use strict';
// Stato del bot sul Postgres dell'app pubblicata. I file locali restano la copia di lavoro;
// ogni scrittura viene salvata anche nel database, così un riavvio del processo non perde lo storico SIM.
const fs = require('fs');
const path = require('path');
const { sql, dbEnabled } = require('./db');
const store = require('./store');

const DOC_RE = /^[A-Za-z0-9._-]{1,80}$/;
let queue = Promise.resolve();
let prefix = '';

function docName(file) {
  const base = path.basename(file);
  if (!DOC_RE.test(base) || base === '.sb-datakey') return null;
  return prefix + base;
}

function enqueue(work) {
  queue = queue.then(work, work);
  return queue;
}

async function flush() {
  await queue;
}

async function hydrate(dataDir, stage) {
  prefix = stage === 'preview' ? 'preview:' : '';
  if (!dbEnabled()) return;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const rows = await sql('select name, body from bot_docs where name like $1', [prefix + '%']);
  for (const row of rows) {
    const base = prefix ? String(row.name).slice(prefix.length) : String(row.name);
    if (!DOC_RE.test(base)) continue;
    const body = typeof row.body === 'string' ? row.body : JSON.stringify(row.body);
    fs.writeFileSync(path.join(dataDir, base), body, { mode: 0o600 });
  }
  store.setPersistHook((file, obj) => {
    const name = docName(file);
    if (!name) return;
    enqueue(() => sql(
      'insert into bot_docs (name, body, updated_at) values ($1, $2::jsonb, now()) on conflict (name) do update set body = excluded.body, updated_at = now()',
      [name, JSON.stringify(obj)],
    ));
  });
}

module.exports = { hydrate, flush };
