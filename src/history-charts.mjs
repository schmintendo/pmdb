import { diskBlock, diskSpeed, mbit, networkMode } from './history-tables.mjs';

const timeOf = run => Date.parse(run.measuredAt || run.submittedAt) || null;

// One point per run, oldest first: the best send and receive over the run's tests of one mode.
export function networkSeries(runs, mode) {
  const points = [];
  for (const run of runs) {
    const tests = (run.tests || []).filter(test => networkMode(test.mode) === mode);
    const at = timeOf(run);
    const best = key => Math.max(-1, ...tests.map(test => mbit(test[key]) ?? -1));
    const send = best('send'), receive = best('receive');
    if (at != null && (send >= 0 || receive >= 0)) points.push({ at, send: send < 0 ? null : send, receive: receive < 0 ? null : receive });
  }
  return points.sort((a, b) => a.at - b.at);
}

// One point per run for a block size: combined throughput in MB/s (4k is KB/s in the tables, MB/s here).
// A test without recognised units stays out: the tables print its raw number, the axis cannot.
export function diskSeries(runs, block) {
  const points = [];
  for (const run of runs) {
    const test = (run.tests || []).find(item => diskBlock(item.blockSize) === block);
    const speed = test && diskSpeed(test.combined, test.speedUnits, block);
    const at = timeOf(run);
    if (at == null || !speed || !speed.units) continue;
    const mb = speed.units === 'KB/s' ? speed.value / 1000 : speed.value;
    points.push({ at, value: mb });
  }
  return points.sort((a, b) => a.at - b.at);
}

// One point per run with the `full` line's avg10, avg60 and avg300 percentages.
export function pressureSeries(runs) {
  const points = [];
  for (const run of runs) {
    const test = run.tests?.[0] ?? run.ioPressure ?? run;
    const at = timeOf(run);
    if (at == null || !test) continue;
    const values = Object.fromEntries(['avg10', 'avg60', 'avg300'].map(key => [key, typeof test[key] === 'number' && Number.isFinite(test[key]) ? test[key] : null]));
    if (Object.values(values).every(value => value == null)) continue;
    points.push({ at, ...values });
  }
  return points.sort((a, b) => a.at - b.at);
}

// Fixed ladder of y-axis ceilings, shared by every node, so two nodes are read on the same
// scale unless one is far beyond the other. The ceiling is never the node's own maximum.
export const CEILINGS = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
export const ceilingFor = peak => CEILINGS.find(step => step >= peak) ?? Math.ceil(peak / 100000) * 100000;

// SVG polyline coordinates for one or more series sharing the same axes.
export function scale(seriesList, key, { width = 320, height = 120, pad = 6 } = {}) {
  const all = seriesList.flatMap(series => series.filter(p => p[key] != null));
  if (!all.length) return { max: 0, lines: seriesList.map(() => '') };
  const times = all.map(p => p.at), t0 = Math.min(...times), t1 = Math.max(...times);
  const max = ceilingFor(Math.max(...all.map(p => p[key])));
  const x = at => t1 === t0 ? width / 2 : pad + (at - t0) / (t1 - t0) * (width - 2 * pad);
  const y = value => height - pad - value / max * (height - 2 * pad);
  return { max, lines: seriesList.map(series => series.filter(p => p[key] != null).map(p => `${x(p.at).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ')) };
}
