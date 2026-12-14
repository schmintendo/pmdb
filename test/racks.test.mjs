import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blockIops, blockMBps, buildScene, METRICS, groupHalls, hallOf, rackAt, rackLabel, siteOf, STEP } from '../src/racks.mjs';
import { createApp } from '../server/index.mjs';

test('hall comes from the hostname prefix, Unknown without a hyphen', () => {
  assert.equal(hallOf('LE4-0-105-238louhi.pulsedmedia.com'), 'le4');
  assert.equal(hallOf('lt5-1-58-111alue.pulsedmedia.com'), 'lt5');
  assert.equal(hallOf('standalone'), 'Unknown');
  assert.equal(siteOf('le4'), 'Lauttasaari');
  assert.equal(siteOf('k2'), 'Kerava 2');
  assert.equal(siteOf('Unknown'), '');
});

test('rack label drops the IP octet glued to the account name, keeping dashed names', () => {
  assert.equal(rackLabel('le4-0-78-102caroline.pulsedmedia.com'), 'caroline');
  assert.equal(rackLabel('le1-3-113runkateira.pulsedmedia.com'), 'runkateira');
  assert.equal(rackLabel('le4-0-1-224fact-core.pulsedmedia.com'), 'fact-core');
});

test('rackAt opens the nearest rack when two boxes overlap', () => {
  const back = { rack: 'back' }, front = { rack: 'front' };
  const boxes = [
    { x0: 0, x1: 10, y0: 0, y1: 10, rack: back },
    { x0: 5, x1: 15, y0: 5, y1: 15, rack: front },
  ];
  assert.equal(rackAt(boxes, 7, 7), front, 'the last drawn rack is the one on top');
  assert.equal(rackAt(boxes, 1, 1), back, 'outside the overlap the rear rack still opens');
  assert.equal(rackAt(boxes, 20, 20), undefined);
});

test('groupHalls sorts halls and racks', () => {
  const servers = ['le4-0-9-2b', 'le2-1-250homebase', 'le4-0-1-1a'].map(serverName => ({ serverName }));
  const halls = groupHalls(servers);
  assert.deepEqual(halls.map(h => h.hall), ['le2', 'le4']);
  assert.deepEqual(halls[1].racks.map(r => r.label), ['a', 'b']);
});

test('/racks serves the application page', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pmdb-racks-'));
  mkdirSync(join(directory, 'dist'));
  writeFileSync(join(directory, 'dist', 'index.html'), '<h1>Application</h1>');
  const app = createApp({ databasePath: join(directory, 's.sqlite'), distPath: join(directory, 'dist'), nodesPath: join(directory, 'nodes'), plans: ['Plan'] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.server.close());
  const response = await fetch(`http://127.0.0.1:${app.server.address().port}/racks`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Application/);
});

const server = (serverName, extra = {}) => ({ serverName, processorName: 'CPU', coreCount: 4, ramBytes: 2 ** 33, qsv: false, ...extra });
const disk = speed => [{ blockSize: '1m', combined: speed, speedUnits: 'MBps' }];

test('buildScene sizes racks from 1m throughput and lays halls side by side', () => {
  const servers = [server('le2-1-250homebase'), server('le4-0-1-1a'), server('le4-0-1-2b'), server('le4-0-1-3c')];
  const perfs = [
    { serverName: 'le4-0-1-1a', runs: 2, measuredAt: '2026-01-02T00:00:00Z', disk: disk(1000), speed: [{ mode: 'IPv4', send: '1 Gbits/sec', receive: '500 Mbits/sec' }] },
    { serverName: 'le4-0-1-2b', runs: 1, measuredAt: null, disk: disk(500), speed: [] },
  ];
  const scene = buildScene(servers, perfs);
  assert.equal(scene.peak, 1000);
  const [home, a, b, c] = scene.racks;
  assert.deepEqual([home.none, home.t, home.hh], [true, 0, 0.5], 'no test: grey and short');
  assert.deepEqual([a.t, a.hh], [1, 2.2]);
  assert.equal(b.t, 0, 'slowest known node sits at the lowest height');
  assert.equal(c.none, true);
  assert.ok(Math.abs(b.x - a.x - STEP) < 1e-9, 'racks in a hall are one step apart');
  assert.ok(a.x > home.x, 'next hall starts to the right of the previous plate');
  assert.deepEqual(scene.plates.map(p => p.name), ['le2 · Lauttasaari', 'le4 · Lauttasaari']);
  assert.match(a.tip, /1m 1,000 MB\/s/);
  assert.match(a.tip, /send 1,000 · recv 500 Mbit\/s/);
  assert.match(a.tip, /2 run\(s\), last 2026-01-02/);
  assert.equal(blockMBps(disk(1), '4k'), null);
});

test('/api/racks returns the newest disk and network results per node', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pmdb-racks-'));
  mkdirSync(join(directory, 'dist'));
  const app = createApp({ databasePath: join(directory, 's.sqlite'), distPath: join(directory, 'dist'), nodesPath: join(directory, 'nodes'), plans: ['Plan'] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const yabs = (start, send, bw) => JSON.stringify({ version: 'x', os: { vm: 'NONE', distro: 'D', kernel: 'k', arch: 'x64' },
    cpu: { model: 'CPU', cores: 2, freq: '2000 MHz' }, mem: { ram: 8388608, ram_units: 'KiB', swap: 0, swap_units: 'KiB', disk: 976562500, disk_units: 'KB' },
    runtime: { start }, iperf: [{ mode: 'IPv4', provider: 'p', loc: 'l', send, recv: '1 Gbits/sec', latency: '1 ms' }],
    fio: [{ bs: '1m', speed_r: bw, speed_w: bw, speed_rw: bw, iops_r: 1, iops_w: 1, iops_rw: 2, speed_units: 'MBps' }] });
  const post = (serverName, text) => fetch(base + '/api/servers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serverName, username: 'u', yabsText: text }) });
  assert.equal((await post('le9-0-1-1solo', yabs(1700000000, '1 Gbits/sec', 100))).status, 201);
  assert.equal((await post('le9-0-1-1solo', yabs(1700100000, '2 Gbits/sec', 300))).status, 200, 'same node, new run');
  const racks = await (await fetch(base + '/api/racks')).json();
  assert.equal(racks.length, 1);
  assert.equal(racks[0].runs, 2);
  assert.equal(racks[0].disk[0].combined, 300, 'the newest run wins');
  assert.deepEqual(racks[0].speed, [{ mode: 'IPv4', send: '2 Gbits/sec', receive: '1 Gbits/sec' }]);
});

test('/api/racks still answers when one node database cannot be read', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'pmdb-racks-'));
  mkdirSync(join(directory, 'dist'));
  const nodes = join(directory, 'nodes');
  const app = createApp({ databasePath: join(directory, 's.sqlite'), distPath: join(directory, 'dist'), nodesPath: nodes, plans: ['Plan'] });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const row = { serverName: 'le9-0-2-2broken', username: 'u', processorName: 'CPU', coreCount: 4, ramGiB: 8, storageTiB: 1 };
  const created = await fetch(base + '/api/servers/raw', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row) });
  assert.equal(created.status, 201);
  writeFileSync(join(nodes, `${createHash('sha256').update(row.serverName).digest('hex')}.sqlite`), 'not a database');
  const response = await fetch(base + '/api/racks');
  assert.equal(response.status, 200, 'a broken node file must not blank the page');
  assert.deepEqual((await response.json()).map(({ serverName, runs }) => [serverName, runs]), [['le9-0-2-2broken.pulsedmedia.com', 0]], 'the broken node stays listed, grey and empty');
});

test('the metric choice changes what sizes the racks', () => {
  const servers = [server('le4-0-1-1a'), server('le4-0-1-2b')];
  const perfs = [
    { serverName: 'le4-0-1-1a', runs: 1, measuredAt: null, disk: [{ blockSize: '4k', combined: 100, combinedIops: 50, speedUnits: 'MBps' }], speed: [{ mode: 'IPv4', send: '1 Gbits/sec', receive: '10 Mbits/sec' }] },
    { serverName: 'le4-0-1-2b', runs: 1, measuredAt: null, disk: [{ blockSize: '4k', combined: 50, combinedIops: 200, speedUnits: 'MBps' }], speed: [{ mode: 'IPv4', send: '100 Mbits/sec', receive: '20 Mbits/sec' }] },
  ];
  const t = (metric) => buildScene(servers, perfs, metric).racks.map(r => r.t);
  assert.deepEqual(t('iops-4k'), [0, 1], 'IOPS: the second node wins');
  assert.deepEqual(t('mbps-4k'), [1, 0], 'throughput: the first node wins');
  assert.deepEqual(t('send'), [1, 0]);
  assert.deepEqual(t('recv'), [0, 1]);
  assert.deepEqual(t('mbps-1m'), [0, 0], 'no 1m test anywhere: all grey');
  const close = buildScene(servers, perfs.map(p => ({ ...p, disk: [{ blockSize: '1m', combined: 500 + p.disk[0].combined / 100, speedUnits: 'MBps' }] })), 'mbps-1m').racks.map(r => r.t);
  assert.deepEqual(close, [1, 0], 'near-identical values still spread over the full height');
  assert.equal(buildScene(servers, perfs, 'bogus').metric.id, METRICS[0].id, 'unknown metric falls back');
  assert.equal(blockIops(perfs[0].disk, '4k'), 50);
  assert.equal(blockIops(perfs[0].disk, '1m'), null);
});
