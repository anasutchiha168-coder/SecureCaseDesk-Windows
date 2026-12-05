// SECURECASEDESK_ARRESTING_OFFICER - section 2.2 tests (real SQLite, schema taken from db.ts).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeDb } from './helpers/node-env';
import { initPersonsSchema } from '../src/database/persons-schema';
import { initAuditSchema } from '../src/database/audit-schema';
import { initSyncSchema } from '../src/database/sync-schema';
import * as core from '../src/modules/detainees/detainees-core';
import { buildDetentionInput } from '../src/modules/detainees/detainees-form';

const NOW = new Date(2026, 10, 10, 12, 0, 0).getTime();
const ADM = new Date(2026, 10, 1).getTime();
const ctx = { now: NOW };

function baseSchemaBlocks(): string[] {
  const src = readFileSync(join(process.cwd(), 'src/database/db.ts'), 'utf8');
  const start = src.indexOf('export async function initDatabase()');
  const end = src.indexOf('await initCaseHistorySchema(database);');
  assert.ok(start > 0 && end > start, 'cannot locate the base schema block in db.ts');
  return [...src.slice(start, end).matchAll(/execAsync\(`([\s\S]*?)`\)/g)].map((m) => m[1]);
}

const one = (db: NodeDb, sql: string, ...p: unknown[]) =>
  db.raw.prepare(sql).get(...(p as never[])) as Record<string, unknown>;

async function setup() {
  const db = new NodeDb();
  db.raw.exec('PRAGMA foreign_keys = ON;');
  for (const b of baseSchemaBlocks()) db.raw.exec(b);
  db.raw.exec(`INSERT INTO users (id, username, password_hash, role, created_at, is_active) VALUES
    ('u1','admin','x','admin',1,1), ('u2','viewer1','x','viewer',1,1), ('u3','officer-khaled','x','investigator',1,1), ('u4','old-officer','x','investigator',1,0)`);
  db.raw.exec(`INSERT INTO detainee_categories (id, name, created_at) VALUES ('catA','cat-a',1) ON CONFLICT DO NOTHING`);
  db.raw.exec(`UPDATE detainee_categories SET is_active = 1 WHERE id = 'catA'`);
  await initPersonsSchema(db as never);
  await initAuditSchema(db as never);
  await initSyncSchema(db as never);
  return db;
}

const base = (over: Record<string, unknown> = {}) => ({
  fullName: 'name-one', referenceNumber: 'R-1', allegedOffense: 'offense',
  categoryId: 'catA', detainingAuthority: 'auth-a', admissionDate: ADM, ...over,
});

describe('arresting officer (2.2)', () => {
  test('columns are added once and the migration is idempotent', async () => {
    const db = await setup();
    await initPersonsSchema(db as never);
    const cols = (db.raw.prepare('PRAGMA table_info(detainees)').all() as { name: string }[]).map((c) => c.name);
    assert.equal(cols.filter((c) => c === 'arresting_officer_id').length, 1);
    assert.equal(cols.filter((c) => c === 'arresting_officer_name').length, 1);
  });

  test('picked user: name snapshot is stored, responsible officer stays separate', async () => {
    const db = await setup();
    const r = await core.createDetention(db as never, 'u1', base({ period: { arresting_officer_id: 'u3', arresting_officer_name: 'ignored-text' } }) as never, ctx);
    const d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, 'u3');
    assert.equal(d.arresting_officer_name, 'officer-khaled');
    assert.equal(d.officer_id, null);
  });

  test('manual name: stored as text, id stays empty', async () => {
    const db = await setup();
    const r = await core.createDetention(db as never, 'u1', base({ period: { arresting_officer_name: '  manual officer  ' } }) as never, ctx);
    const d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, null);
    assert.equal(d.arresting_officer_name, 'manual officer');
  });

  test('no officer given: both stay NULL and nothing else changes', async () => {
    const db = await setup();
    const r = await core.createDetention(db as never, 'u1', base() as never, ctx);
    const d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, null);
    assert.equal(d.arresting_officer_name, null);
    assert.equal(d.status, '\u0645\u062d\u062a\u062c\u0632');
  });

  test('unknown or inactive user is rejected and nothing is written', async () => {
    const db = await setup();
    await assert.rejects(() => core.createDetention(db as never, 'u1', base({ period: { arresting_officer_id: 'nope' } }) as never, ctx), /ARRESTING_OFFICER_NOT_FOUND/);
    await assert.rejects(() => core.createDetention(db as never, 'u1', base({ period: { arresting_officer_id: 'u4' } }) as never, ctx), /ARRESTING_OFFICER_NOT_FOUND/);
    assert.equal((one(db, 'SELECT COUNT(*) AS c FROM detainees') as { c: number }).c, 0);
    assert.equal((one(db, 'SELECT COUNT(*) AS c FROM persons') as { c: number }).c, 0);
  });

  test('edit later: manual -> user -> cleared, audit keeps previous and new values', async () => {
    const db = await setup();
    const r = await core.createDetention(db as never, 'u1', base({ period: { arresting_officer_name: 'first-name' } }) as never, ctx);
    await core.updatePeriod(db as never, 'u1', r.detaineeId, { arresting_officer_id: 'u3', arresting_officer_name: 'x' }, { now: NOW + 1000 });
    let d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, 'u3');
    assert.equal(d.arresting_officer_name, 'officer-khaled');
    const ev = db.raw.prepare(`SELECT previous_values, new_values FROM audit_event_queue WHERE entity_type = 'detainees' AND operation_type = 'update' ORDER BY rowid DESC LIMIT 1`).get() as { previous_values: string; new_values: string };
    assert.ok(ev.previous_values.includes('first-name'));
    assert.ok(ev.new_values.includes('officer-khaled'));
    await core.updatePeriod(db as never, 'u1', r.detaineeId, { arresting_officer_id: null, arresting_officer_name: '' }, { now: NOW + 2000 });
    d = one(db, 'SELECT * FROM detainees WHERE id = ?', r.detaineeId);
    assert.equal(d.arresting_officer_id, null);
    assert.equal(d.arresting_officer_name, null);
  });

  test('a user without detainees.manage cannot edit it', async () => {
    const db = await setup();
    const r = await core.createDetention(db as never, 'u1', base() as never, ctx);
    await assert.rejects(() => core.updatePeriod(db as never, 'u2', r.detaineeId, { arresting_officer_name: 'hack' }, ctx), /FORBIDDEN/);
    assert.equal(one(db, 'SELECT arresting_officer_name AS n FROM detainees WHERE id = ?', r.detaineeId).n, null);
  });

  test('form builder passes the officer through only when given', () => {
    const v = {
      fullName: 'n', refNumber: 'R', offense: 'o', authority: '', categoryId: 'c', admission: { d: '1', m: '1', y: '2026' },
      idType: null, idNumber: '', phone: '', age: '', governorate: '', district: '', subDistrict: '', residence: '', occupation: '',
      caseRole: null, reportNumber: '', legalStatus: null, referral: { d: '', m: '', y: '' }, notes: '',
    };
    const a = buildDetentionInput(v, NOW);
    assert.ok(a.ok && !('arresting_officer_id' in (a.input.period ?? {})));
    const b = buildDetentionInput({ ...v, arrestingOfficerId: 'u3', arrestingOfficerName: 'officer-khaled' }, NOW);
    assert.ok(b.ok && b.input.period?.arresting_officer_id === 'u3');
    const c = buildDetentionInput({ ...v, arrestingOfficerName: '  typed  ' }, NOW);
    assert.ok(c.ok && c.input.period?.arresting_officer_id === null && c.input.period?.arresting_officer_name === 'typed');
  });
});
