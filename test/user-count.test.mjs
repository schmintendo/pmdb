import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { USER_COUNT_COMMAND } from '../src/user-count.mjs';

const passwd = (...uids) => uids.map((uid, i) => `u${i}:x:${uid}:${uid}::/home/u${i}:/bin/bash`).join('\n') + '\n';

function count(...uids) {
  const file = join(mkdtempSync(join(tmpdir(), 'pmdb-passwd-')), 'passwd');
  writeFileSync(file, passwd(...uids));
  return Number(execFileSync('sh', ['-c', USER_COUNT_COMMAND.replace('/etc/passwd', file)]).toString());
}

test('the user count includes UID 1000, the first regular account', () => {
  // root, daemon-range system accounts, three customers (1000-1002), nobody
  assert.equal(count(0, 33, 999, 1000, 1001, 1002, 65534), 3);
  assert.equal(count(0, 999, 65534), 0);
  assert.equal(count(1000), 1);
});

test('the README documents the same command', () => {
  assert.ok(readFileSync(new URL('../README.md', import.meta.url), 'utf8').includes(USER_COUNT_COMMAND));
});
