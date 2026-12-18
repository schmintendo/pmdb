import React, { useEffect, useMemo, useState } from 'react';
import RacksCanvas from './RacksCanvas.jsx';
import { buildScene, DEFAULT_METRIC, METRICS } from './racks.mjs';

const groups = [...new Set(METRICS.map(metric => metric.group))];

const get = (url, signal) => fetch(url, { signal }).then(response => response.ok ? response.json() : Promise.reject(new Error('Could not load the catalog.')));

export default function RacksPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [metric, setMetric] = useState(DEFAULT_METRIC);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([get('/api/servers', controller.signal), get('/api/racks', controller.signal)])
      .then(([servers, perfs]) => setData({ servers, perfs }))
      .catch(e => { if (e.name !== 'AbortError') setError(e.message); });
    return () => controller.abort();
  }, []);
  const scene = useMemo(() => data && buildScene(data.servers, data.perfs, metric), [data, metric]);
  return <div className="app">
    <header className="topbar"><a className="brand" href="/"><span className="brand-mark" aria-hidden="true">▦</span>pmdb<span className="brand-dot">.</span>fyi</a><nav className="topnav"><a href="/">Servers</a><a href="/racks" aria-current="page">Racks</a><a href="/yabs">Benchmarks</a></nav></header>
    <main>
      <h1 className="racks-title">Racks</h1>
      <p className="racks-note">One hall per hostname prefix, one rack per node. Height and colour come from the latest result of the metric below{scene?.racks.length ? `; ${scene.racks.length} node(s), peak ${scene.peak.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${scene.metric.unit}` : ''}. Grey racks have no value for it yet.</p>
      <label className="metric-picker">Rack height and colour <select value={metric} onChange={e => setMetric(e.target.value)}>{groups.map(group => <optgroup key={group} label={group}>{METRICS.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup>)}</select></label>
      {error && <div className="error-box" role="alert">{error}</div>}
      {!scene && !error && <p role="status">Loading racks…</p>}
      {scene && (scene.racks.length ? <RacksCanvas scene={scene} /> : <p>No servers yet.</p>)}
    </main>
  </div>;
}
