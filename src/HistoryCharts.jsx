import React from 'react';
import { DISK_BLOCKS } from './history-tables.mjs';
import { diskSeries, networkSeries, pressureSeries, scale } from './history-charts.mjs';

const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

function Chart({ title, unit, lines }) {
  const keys = lines.map(line => line.key);
  const series = lines.map(line => line.points);
  const { max, lines: paths } = scale(series, 'value');
  if (!paths.some(Boolean)) return null;
  const count = Math.max(...series.map(points => points.length));
  return <figure className="history-chart">
    <figcaption>{title} <small>0–{format.format(max)} {unit}</small></figcaption>
    <svg viewBox="0 0 320 120" role="img" aria-label={`${title}: ${count} ${count === 1 ? 'run' : 'runs'}, scale 0 to ${format.format(max)} ${unit}`}>
      {paths.map((path, i) => path && (path.includes(' ')
        ? <polyline key={keys[i]} className={`line line-${i}`} points={path} fill="none" />
        : <circle key={keys[i]} className={`dot dot-${i}`} cx={path.split(',')[0]} cy={path.split(',')[1]} r="3" />))}
    </svg>
    {lines.length > 1 && <p className="chart-legend">{lines.map((line, i) => <span key={line.key} className={`key-${i}`}>{line.key}</span>)}</p>}
  </figure>;
}

export default function HistoryCharts({ speedRuns, diskRuns, pressureRuns = [] }) {
  const pressure = pressureSeries(pressureRuns);
  const specs = [
    ...['IPv4', 'IPv6'].map(mode => {
      const points = networkSeries(speedRuns, mode);
      return { title: `${mode} network`, unit: 'Mbit/s', lines: [
        { key: 'send', points: points.map(p => ({ at: p.at, value: p.send })) },
        { key: 'receive', points: points.map(p => ({ at: p.at, value: p.receive })) },
      ] };
    }),
    ...DISK_BLOCKS.map(block => ({ title: `Disk ${block}`, unit: 'MB/s', lines: [{ key: 'combined', points: diskSeries(diskRuns, block) }] })),
    { title: 'IO pressure', unit: '%', lines: ['avg10', 'avg60', 'avg300'].map(key => ({ key, points: pressure.map(p => ({ at: p.at, value: p[key] })) })) },
  ].filter(spec => spec.lines.some(line => line.points.some(p => p.value != null)));
  if (!specs.length) return null;
  return <section className="node-panel history-charts" aria-labelledby="charts-heading">
    <div className="node-panel-heading"><h2 id="charts-heading">Trends</h2><p>Best send/receive per run, combined disk throughput, and IO pressure, over the runs loaded below.</p></div>
    <div className="chart-grid">{specs.map(spec => <Chart key={spec.title} {...spec} />)}</div>
  </section>;
}
