'use strict';
// Postgres sul hosting pubblicato (DATABASE_URL). In locale, PGlite solo se USE_PGLITE=1.
// I test e il server locale restano sui file cifrati, come prima.
const { readdir, readFile } = require('node:fs/promises');

const databaseUrl = () => (process.env.DATABASE_URL || '').trim();
const published = () => (process.env.CURSOR_APP_ID || '').trim() !== '';

const cache = globalThis;

async function sql(text, params = []) {
  if (databaseUrl() !== '') {
    if (!cache.grokPgPool) {
      const pg = require('pg');
      cache.grokPgPool = new pg.Pool({ connectionString: databaseUrl(), max: 5 });
    }
    return (await cache.grokPgPool.query(text, params)).rows;
  }
  if (process.env.USE_PGLITE === '1') {
    cache.grokPglite ??= startLocal().catch((error) => {
      cache.grokPglite = undefined;
      throw error;
    });
    return (await (await cache.grokPglite).query(text, params)).rows;
  }
  const building = process.env.npm_lifecycle_event === 'build';
  if (published() && !building) {
    throw new Error('DATABASE_URL is not set: declare the database in cursor-app.json and publish again');
  }
  throw new Error('Nessun database configurato');
}

async function startLocal() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(process.env.NODE_ENV === 'production' ? undefined : '.pglite');
  try {
    await db.exec('create table if not exists schema_migrations (name text primary key)');
    const done = new Set((await db.query('select name from schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir('migrations').catch(() => [])).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files.filter((f) => !done.has(f))) {
      const migration = await readFile(`migrations/${file}`, 'utf8');
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query('insert into schema_migrations (name) values ($1)', [file]);
      });
    }
    return db;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

function dbEnabled() {
  return databaseUrl() !== '' || process.env.USE_PGLITE === '1' || published();
}

module.exports = { sql, dbEnabled, published };
