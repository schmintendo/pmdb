import test from 'node:test';
import assert from 'node:assert/strict';
import { ceilingFor, diskSeries, networkSeries, scale } from '../src/history-charts.mjs';
import { mbit } from '../src/history-tables.mjs';

test('mbit normalises iperf strings to Mbit/s', () => {
  assert.equal(mbit('1.20 Gbits/sec'), 1200);
  assert.equal(mbit('940 Mbits/sec'), 940);
  assert.equal(mbit('512 Kbits/sec'), 0.512);
  assert.equal(mbit('busy'), null);
  assert.equal(mbit(null), null);
});

test('networkSeries keeps the best test per run, oldest first, one mode', () => {
  const runs = [
    { measuredAt: '2026-02-01T00:00:00.000Z', tests: [{ mode: 'IPv4', send: '2 Gbits/sec', receive: '100 Mbits/sec' }, { mode: 'IPv4', send: '500 Mbits/sec', receive: '900 Mbits/sec' }, { mode: 'IPv6', send: '1 Gbits/sec' }] },
    { measuredAt: '2026-01-01T00:00:00.000Z', tests: [{ mode: 'IPv4', send: 'busy', receive: '300 Mbits/sec' }] },
  ];
  assert.deepEqual(networkSeries(runs, 'IPv4').map(p => [p.send, p.receive]), [[null, 300], [2000, 900]]);
  assert.equal(networkSeries(runs, 'IPv6').length, 1);
  assert.deepEqual(networkSeries([{ tests: [{ mode: 'IPv4', send: '1 Gbits/sec' }] }], 'IPv4'), [], 'a run without a date is skipped');
});

test('diskSeries reports combined throughput in MB/s for every block size', () => {
  const runs = [{ submittedAt: '2026-01-01T00:00:00.000Z', tests: [
    { blockSize: '4k', combined: 450, speedUnits: 'KBps' },
    { blockSize: '1m', combined: 35625, speedUnits: 'KBps' },
  ] }];
  assert.ok(Math.abs(diskSeries(runs, '4k')[0].value - 0.4608) < 1e-9);
  assert.ok(Math.abs(diskSeries(runs, '1m')[0].value - 36.48) < 1e-9);
  assert.deepEqual(diskSeries(runs, '64k'), []);
});

test('diskSeries leaves out tests whose units it cannot recognise', () => {
  const unknown = [{ submittedAt: '2026-01-01T00:00:00.000Z', tests: [
    { blockSize: '1m', combined: 1234 },
    { blockSize: '64k', combined: 99, speedUnits: null },
  ] }];
  assert.deepEqual(diskSeries(unknown, '1m'), [], 'a bare number has no place on an MB/s axis');
  assert.deepEqual(diskSeries(unknown, '64k'), []);
  const known = [{ submittedAt: '2026-01-01T00:00:00.000Z', tests: [{ blockSize: '1m', combined: 100, speedUnits: 'MBps' }] }];
  assert.deepEqual(diskSeries(known, '1m').map(point => point.value), [100], 'recognised units still plot');
});

test('scale maps points into the viewbox on a fixed ceiling, not the maximum of the node', () => {
  const a = [{ at: 0, v: 10 }, { at: 10, v: 20 }], b = [{ at: 5, v: 5 }, { at: 10, v: null }];
  const { max, lines } = scale([a, b], 'v', { width: 100, height: 100, pad: 0 });
  assert.equal(max, 100);
  assert.equal(lines[0], '0.0,90.0 100.0,80.0');
  assert.equal(lines[1], '50.0,95.0');
  assert.equal(ceilingFor(100), 100);
  assert.equal(ceilingFor(101), 250);
  assert.equal(ceilingFor(3000), 5000);
  assert.equal(ceilingFor(250000), 300000);
  assert.deepEqual(scale([[]], 'v').lines, ['']);
});
