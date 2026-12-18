import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarize, windowStart, median, verdict, driveType, planDriveType } from '../src/benchmark-summary.mjs';
import { createApp } from '../server/index.mjs';

const disk = (mb, iops) => [{ blockSize: '4k', combined: mb, combinedIops: iops, readIops: iops, speedUnits: 'MBps' }, { blockSize: '1m', combined: mb * 10, speedUnits: 'MBps' }];

test('summarize averages each figure over the runs that have it', () => {
  const runs = [
    { at: '2026-01-01T00:00:00Z', disk: disk(10, 100), speed: [{ mode: 'IPv4', send: '2 Gbits/sec', receive: '1 Gbits/sec' }, { mode: 'IPv4', send: '500 Mbits/sec', receive: '900 Mbits/sec' }] },
    { at: '2026-02-01T00:00:00Z', disk: disk(30, 300), speed: [] },
    { at: '2026-01-15T00:00:00Z', disk: [], speed: [{ mode: 'IPv4', send: '4 Gbits/sec', receive: '3 Gbits/sec' }] },
  ];
  const s = summarize(runs);
  assert.equal(s.runs, 3);
  assert.equal(s.drive, 'hdd');
  assert.equal(s.lastAt, '2026-02-01T00:00:00Z');
  assert.equal(s.mbps['4k'], 20, 'the run without disk tests is not a zero');
  assert.equal(s.mbps['1m'], 200);
  assert.equal(s.mbps['64k'], null);
  assert.equal(s.iops4k, 200);
  assert.equal(s.sendGbit, 3, 'best location per run (2 and 4), then averaged');
  assert.equal(s.recvGbit, 2);
  assert.deepEqual(summarize([]).mbps, { '4k': null, '64k': null, '512k': null, '1m': null });
});

test('windowStart goes back six months', () => {
  assert.equal(windowStart(new Date('2026-11-30T12:00:00Z')), '2026-05-30T12:00:00.000Z');
});

test('/api/benchmarks averages recent runs and ignores runs older than the window', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pmdb-bench-'));
  mkdirSync(join(directory, 'dist'));
  writeFileSync(join(directory, 'dist', 'index.html'), '<h1>Application</h1>');
  const app = createApp({ databasePath: join(directory, 's.sqlite'), distPath: join(directory, 'dist'), nodesPath: join(directory, 'nodes'), plans: ['Plan'] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const yabs = (start, bw) => JSON.stringify({ version: 'x', os: { vm: 'NONE', distro: 'D', kernel: 'k', arch: 'x64' },
    cpu: { model: 'CPU', cores: 2, freq: '2000 MHz' }, mem: { ram: 8388608, ram_units: 'KiB', swap: 0, swap_units: 'KiB', disk: 976562500, disk_units: 'KB' },
    runtime: { start }, iperf: [{ mode: 'IPv4', provider: 'p', loc: 'l', send: '1 Gbits/sec', recv: '2 Gbits/sec', latency: '1 ms' }],
    fio: [{ bs: '1m', speed_r: bw, speed_w: bw, speed_rw: bw, iops_r: 1, iops_w: 1, iops_rw: 2, speed_units: 'MBps' }] });
  const post = (serverName, text) => fetch(base + '/api/servers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverName, username: 'u', yabsText: text }) });
  const now = Math.floor(Date.now() / 1000);
  await post('le9-0-1-1solo', yabs(now - 86400, 100));
  await post('le9-0-1-1solo', yabs(now - 3600, 300));
  await post('le9-0-1-1solo', yabs(1700000000, 9999)); // 2023: outside the window
  await post('le9-0-1-2idle', yabs(1700000000, 9999));
  const rows = await (await fetch(base + '/api/benchmarks')).json();
  const solo = rows.find(row => row.serverName.includes('solo'));
  assert.equal(solo.runs, 2);
  assert.equal(solo.mbps['1m'], 200);
  assert.equal(solo.sendGbit, 1);
  assert.equal(solo.recvGbit, 2);
  assert.equal(rows.find(row => row.serverName.includes('idle')).runs, 0);
  const page = await fetch(base + '/yabs');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Application/);
});

test('verdict compares a figure with the median, with a 10 % band for normal', () => {
  assert.equal(median([1, 5, 3]), 3);
  assert.equal(median([1, 3, null, 5, 7]), 4);
  assert.equal(median([]), null);
  assert.equal(verdict(111, 100), 'up');
  assert.equal(verdict(110, 100), 'same');
  assert.equal(verdict(90, 100), 'same');
  assert.equal(verdict(89, 100), 'down');
  assert.equal(verdict(null, 100), null);
  assert.equal(verdict(5, null), null);
});

test('driveType reads 4k read IOPS, falls back to read throughput, and stays unknown without data', () => {
  const run = test => ({ disk: [test] });
  assert.equal(driveType([run({ blockSize: '4k', readIops: 12500 })]), 'nvme');
  assert.equal(driveType([run({ blockSize: '4k', readIops: 250 })]), 'hdd');
  assert.equal(driveType([run({ blockSize: '4k', read: 50000, speedUnits: 'KBps' })]), 'nvme');
  assert.equal(driveType([run({ blockSize: '4k', read: 800, speedUnits: 'KBps' })]), 'hdd');
  assert.equal(driveType([run({ blockSize: '1m', readIops: 99999 })]), 'unknown');
  assert.equal(driveType([]), 'unknown');
});

test('driveType trusts an explicit plan, ignores unclear or conflicting plans, and falls back to reads', () => {
  const run = readIops => ({ disk: [{ blockSize: '4k', readIops }] });
  assert.equal(driveType([run(100)], ['M10G SSD 230G']), 'nvme');
  assert.equal(driveType([run(100)], ['V10G NVMe 1T']), 'nvme');
  assert.equal(driveType([run(50000)], ['M10G Storage 4T']), 'hdd');
  assert.equal(driveType([run(50000)], ['M10G L']), 'nvme', 'an unclear plan name falls back to the read result');
  assert.equal(driveType([run(100)], ['M10G SSD 230G', 'M10G Storage 4T']), 'hdd', 'conflicting plans fall back to the read result');
  assert.equal(planDriveType([]), null);
  assert.equal(planDriveType(['Dragon-R Trophy']), null);
});

test('/api/benchmarks classifies a node from its plan when the run has no 4k read result', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pmdb-plan-drive-'));
  mkdirSync(join(directory, 'dist'));
  writeFileSync(join(directory, 'dist', 'index.html'), '<h1>Application</h1>');
  const app = createApp({ databasePath: join(directory, 's.sqlite'), distPath: join(directory, 'dist'), nodesPath: join(directory, 'nodes'), plans: ['M10G SSD 230G'] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const yabs = JSON.stringify({ version: 'x', os: { vm: 'NONE', distro: 'D', kernel: 'k', arch: 'x64' },
    cpu: { model: 'CPU', cores: 2, freq: '2000 MHz' }, mem: { ram: 8388608, ram_units: 'KiB', swap: 0, swap_units: 'KiB', disk: 976562500, disk_units: 'KB' },
    runtime: { start: Math.floor(Date.now() / 1000) }, iperf: [{ mode: 'IPv4', provider: 'p', loc: 'l', send: '1 Gbits/sec', recv: '2 Gbits/sec', latency: '1 ms' }],
    fio: [{ bs: '1m', speed_r: 100, speed_w: 100, speed_rw: 200, iops_r: 1, iops_w: 1, iops_rw: 2, speed_units: 'MBps' }] });
  const response = await fetch(base + '/api/servers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverName: 'le9-0-1-1solo', username: 'u', plan: 'M10G SSD 230G', yabsText: yabs }) });
  assert.equal(response.status, 201);
  const rows = await (await fetch(base + '/api/benchmarks')).json();
  assert.equal(rows.find(row => row.serverName.includes('solo')).drive, 'nvme');
});
