import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function nodeFilePath(directory, hostname) {
  return join(directory, `${createHash('sha256').update(hostname).digest('hex')}.sqlite`);
}

export function friendlyName(hostname) {
  const label = hostname.split('.')[0];
  return label.match(/^[^-]+-(?:\d+-)*\d+([a-z][a-z0-9-]*)$/i)?.[1] || label;
}

export function initializeNodeFile(filename, initialRecord = null) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS node_state (
        id INTEGER PRIMARY KEY CHECK(id=1),
        server_name TEXT NOT NULL,
        user_count INTEGER CHECK(user_count >= 0),
        system_json TEXT NOT NULL,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS participants (
        username TEXT PRIMARY KEY,
        plan TEXT,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS benchmark_runs (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        measured_at TEXT,
        submitted_at TEXT NOT NULL,
        speed_json TEXT NOT NULL,
        disk_json TEXT NOT NULL,
        pressure_json TEXT,
        UNIQUE(username, fingerprint)
      ) STRICT;`);
    if (!db.prepare('PRAGMA table_info(benchmark_runs)').all().some(column => column.name === 'pressure_json')) {
      db.exec('ALTER TABLE benchmark_runs ADD COLUMN pressure_json TEXT');
    }
    if (db.prepare('PRAGMA table_info(participants)').all().find(column => column.name === 'plan')?.notnull) {
      // Earlier versions required a plan. Retain every contributor and run
      // while allowing an identifier to contribute without knowing its plan.
      db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE participants RENAME TO participants_required_plan;
        CREATE TABLE participants (username TEXT PRIMARY KEY, plan TEXT, updated_at TEXT NOT NULL) STRICT;
        INSERT INTO participants SELECT username, plan, updated_at FROM participants_required_plan;
        DROP TABLE participants_required_plan;
        COMMIT;`);
    }
    if (initialRecord) {
      db.prepare(`INSERT OR IGNORE INTO node_state VALUES (1, ?, NULL, '{}', ?, ?)`)
        .run(initialRecord.serverName, JSON.stringify(initialRecord), initialRecord.updatedAt);
    }
  } finally { db.close(); }
  if (process.platform !== 'win32') chmodSync(filename, 0o600);
}

export function prepareNodeDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}

// The caller attaches the node file under this fixed alias and holds a catalog
// write transaction, so catalog hardware and node data commit together normally.
export function writeNodeSubmission(db, record, now) {
  db.prepare(`INSERT INTO node_data.node_state VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET server_name=excluded.server_name,
    user_count=COALESCE(excluded.user_count, node_state.user_count), system_json=excluded.system_json,
    record_json=excluded.record_json, updated_at=excluded.updated_at`)
    .run(record.serverName, record.userCount ?? null, JSON.stringify(record.system || {}), JSON.stringify(record), now);
  db.prepare(`INSERT INTO node_data.participants VALUES (?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET plan=COALESCE(excluded.plan, participants.plan), updated_at=excluded.updated_at`)
    .run(record.username, record.plan ?? null, now);
  const benchmarks = record.benchmarks || {};
  const speed = benchmarks.speedTests || [];
  const disk = benchmarks.diskIo || [];
  const pressure = benchmarks.ioPressure || null;
  if (!speed.length && !disk.length && !pressure) return;
  const measuredAt = benchmarks.measuredAt || null;
  const speedJson = JSON.stringify(speed), diskJson = JSON.stringify(disk);
  const pressureJson = pressure ? JSON.stringify(pressure) : null;
  const fingerprint = createHash('sha256').update(JSON.stringify(pressure ? { measuredAt, speed, disk, pressure } : { measuredAt, speed, disk })).digest('hex');
  db.prepare(`INSERT OR IGNORE INTO node_data.benchmark_runs
    (username, fingerprint, measured_at, submitted_at, speed_json, disk_json, pressure_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(record.username, fingerprint, measuredAt, now, speedJson, diskJson, pressureJson);
}

export function readNodePage(filename, server, { limit = 20, offset = 0 } = {}) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN');
    const state = db.prepare('SELECT * FROM node_state WHERE id=1').get();
    const plans = db.prepare('SELECT plan AS name, count(*) AS count FROM participants WHERE plan IS NOT NULL GROUP BY plan ORDER BY count(*) DESC, plan').all();
    const contributors = db.prepare('SELECT count(*) AS total FROM participants').get().total;
    const totalRuns = db.prepare('SELECT count(*) AS total FROM benchmark_runs').get().total;
    const pressureRuns = db.prepare('SELECT count(*) AS total FROM benchmark_runs WHERE pressure_json IS NOT NULL').get().total;
    const runs = db.prepare('SELECT id, measured_at, submitted_at, speed_json, disk_json, pressure_json FROM benchmark_runs ORDER BY id DESC LIMIT ? OFFSET ?').all(limit, offset);
    const history = { speedTests: [], diskIo: [] };
    if (pressureRuns) history.ioPressure = [];
    for (const run of runs) {
      const common = { id: run.id, measuredAt: run.measured_at, submittedAt: run.submitted_at };
      const speed = JSON.parse(run.speed_json), disk = JSON.parse(run.disk_json);
      if (speed.length) history.speedTests.push({ ...common, tests: speed });
      if (disk.length) history.diskIo.push({ ...common, tests: disk });
      if (run.pressure_json != null) history.ioPressure.push({ ...common, tests: [JSON.parse(run.pressure_json)] });
    }
    db.exec('COMMIT');
    return {
      server, friendlyName: friendlyName(server.serverName),
      system: state ? JSON.parse(state.system_json) : {},
      userCount: state?.user_count ?? null, updatedAt: state?.updated_at ?? null,
      contributors, plans, history, pagination: { limit, offset, totalRuns },
    };
  } finally { db.close(); }
}

// No benchmark data: a node without runs, and the fallback for a file that cannot be read.
export function emptyPerf() {
  return { runs: 0, measuredAt: null, disk: [], speed: [] };
}

// Newest disk and network results of one node, for the racks view. Older runs stay on the node page.
// Reads exactly like readNodePage, so a submission committing at the same moment waits instead of failing.
export function readLatestPerf(filename) {
  if (!existsSync(filename)) return emptyPerf();
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN');
    const latest = column => db.prepare(`SELECT measured_at, submitted_at, ${column} FROM benchmark_runs WHERE ${column} != '[]' ORDER BY id DESC LIMIT 1`).get();
    const disk = latest('disk_json'), speed = latest('speed_json');
    const runs = db.prepare('SELECT count(*) AS total FROM benchmark_runs').get().total;
    db.exec('COMMIT');
    return {
      runs,
      measuredAt: (disk || speed) ? (disk || speed).measured_at || (disk || speed).submitted_at : null,
      disk: disk ? JSON.parse(disk.disk_json) : [],
      speed: speed ? JSON.parse(speed.speed_json).map(({ mode, send, receive }) => ({ mode, send, receive })) : [],
    };
  } finally { db.close(); }
}

// Every run of one node since `sinceIso`, reduced to what the benchmark page averages.
export function readRunsSince(filename, sinceIso) {
  if (!existsSync(filename)) return [];
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return db.prepare('SELECT measured_at, submitted_at, speed_json, disk_json FROM benchmark_runs WHERE coalesce(measured_at, submitted_at) >= ? ORDER BY id').all(sinceIso).map(run => ({
      at: run.measured_at || run.submitted_at,
      disk: JSON.parse(run.disk_json),
      speed: JSON.parse(run.speed_json).map(({ mode, send, receive }) => ({ mode, send, receive })),
    }));
  } finally { db.close(); }
}

// Distinct plans reported for one node, used to classify its drive type when the plan name says it.
export function readPlanNames(filename) {
  if (!existsSync(filename)) return [];
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; BEGIN');
    const rows = db.prepare('SELECT DISTINCT plan FROM participants WHERE plan IS NOT NULL ORDER BY plan').all();
    db.exec('COMMIT');
    return rows.map(row => row.plan);
  } finally { db.close(); }
}
