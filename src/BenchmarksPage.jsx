import React, { useEffect, useMemo, useState } from 'react';
import { flexRender, getCoreRowModel, getFilteredRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { hallOf } from './racks.mjs';
import { median, verdict } from './benchmark-summary.mjs';
import { buildSearch, parseView, sortingFromParam, sortToParam } from './benchmark-url.mjs';

const fixed = digits => value => value == null ? '—' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
// Disk figures compare with nodes of the same drive type; network figures with every node.
const metric = (id, header, get, digits, compare = 'drive') => ({ id, header, accessorFn: row => get(row) ?? undefined, sortUndefined: 'last', sortDescFirst: true, meta: { format: fixed(digits), compare } });

const VERDICT_MARK = { up: '▲', same: '=', down: '▼' };
const VERDICT_TITLE = { up: 'Better than normal', same: 'Normal', down: 'Worse than normal' };
const DRIVE_LABEL = { nvme: 'NVMe', hdd: 'HDD' };
const shortName = row => row.serverName.split('.')[0];
const columns = [
  { id: 'follow', header: 'Follow', enableSorting: false, accessorFn: () => undefined, meta: { follow: true } },
  { id: 'serverName', header: 'Node', accessorFn: shortName, meta: { node: true } },
  { id: 'drive', header: 'Drive', accessorFn: row => row.drive, sortDescFirst: true, meta: { format: value => DRIVE_LABEL[value] || '—' } },
  { id: 'runs', header: 'Runs', accessorFn: row => row.runs, sortDescFirst: true, meta: { format: fixed(0) } },
  metric('4k', '4k MB/s', row => row.mbps['4k'], 2),
  metric('iops', '4k IOPS', row => row.iops4k, 0),
  metric('64k', '64k MB/s', row => row.mbps['64k'], 2),
  metric('512k', '512k MB/s', row => row.mbps['512k'], 2),
  metric('1m', '1m MB/s', row => row.mbps['1m'], 2),
  metric('send', 'Send Gbit/s', row => row.sendGbit, 2, 'all'),
  metric('recv', 'Recv Gbit/s', row => row.recvGbit, 2, 'all'),
];

export default function BenchmarksPage() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const initial = useMemo(() => parseView(window.location.search), []);
  const [selected, setSelected] = useState(() => new Set(initial.nodes));
  const [only, setOnly] = useState(initial.only);
  const [search, setSearch] = useState(initial.q);
  const [hall, setHall] = useState(initial.hall);
  const [sorting, setSorting] = useState(() => sortingFromParam(initial.sort, columns.filter(c => c.enableSorting !== false).map(c => c.id)));
  const [copied, setCopied] = useState('');
  useEffect(() => {  // the address bar always holds the current view, so it can be bookmarked or shared
    const next = buildSearch({ nodes: [...selected], only, q: search, hall, sort: sortToParam(sorting) });
    if (next !== window.location.search) window.history.replaceState(null, '', `${window.location.pathname}${next}`);
  }, [selected, only, search, hall, sorting]);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/benchmarks', { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(new Error('Could not load the benchmarks.')))
      .then(list => setRows(list.filter(row => row.runs > 0)))
      .catch(e => { if (e.name !== 'AbortError') setError(e.message); });
    return () => controller.abort();
  }, []);
  const data = useMemo(() => (rows || []).filter(row => (!hall || hallOf(row.serverName) === hall) && row.serverName.toLowerCase().includes(search.trim().toLowerCase()) && (!only || selected.has(shortName(row)))), [rows, hall, search, only, selected]);
  const halls = useMemo(() => [...new Set((rows || []).map(row => hallOf(row.serverName)))].sort(), [rows]);
  const table = useReactTable({ data, columns, state: { sorting }, onSortingChange: setSorting, getRowId: shortName, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getFilteredRowModel: getFilteredRowModel() });
  const normal = useMemo(() => Object.fromEntries(columns.filter(c => c.meta?.compare).map(column => {
    const groups = new Map();
    for (const row of rows || []) {
      const key = column.meta.compare === 'drive' ? row.drive : 'all';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(column.accessorFn(row));
    }
    return [column.id, Object.fromEntries([...groups].map(([key, values]) => [key, median(values)]))];
  })), [rows]);
  const total = (rows || []).reduce((sum, row) => sum + row.runs, 0);
  return <div className="app">
    <header className="topbar"><a className="brand" href="/"><span className="brand-mark" aria-hidden="true">▦</span>pmdb<span className="brand-dot">.</span>fyi</a><nav className="topnav"><a href="/">Servers</a><a href="/racks">Racks</a><a href="/yabs" aria-current="page">Benchmarks</a></nav></header>
    <main>
      <h1 className="racks-title">YABS benchmarks</h1>
      <p className="racks-note">These benchmarks are averages over the last 6 months of <a href="https://github.com/masonr/yet-another-bench-script">YABS</a> runs{rows ? ` (${total} run(s) on ${rows.length} node(s))` : ''}. The disk figures show how quickly a disk is written to based on different file sizes, and the send/recv tests show how fast the node's internet connection is. Clicking the "follow" checkmark on the nodes you're interested in will only show those nodes, and if you bookmark this page, your selection will remain.</p>
      <p className="bench-legend"><span className="v-up">▲</span> better than normal <span className="v-same">=</span> normal <span className="v-down">▼</span> worse than normal. Normal is the median of the nodes with the same drive type for disk figures, and of all nodes for network figures, give or take 10 %. Drive type comes from the node's plan when it says SSD, NVMe, Storage or HDD; otherwise it comes from the 4k read results: 1,000 IOPS or more is NVMe, below that is HDD.</p>
      {error && <div className="error-box" role="alert">{error}</div>}
      {!rows && !error && <p role="status">Loading benchmarks…</p>}
      {rows && <>
        <div className="toolbar">
          <label className="search"><span className="sr-only">Search nodes</span><span aria-hidden="true">⌕</span><input type="search" placeholder="Search node…" value={search} onChange={e => setSearch(e.target.value)} /></label>
          <label className="sr-only" htmlFor="hall-filter">Filter by hall</label>
          <select id="hall-filter" value={hall} onChange={e => setHall(e.target.value)}><option value="">All halls</option>{halls.map(item => <option key={item}>{item}</option>)}</select>
          <label className="only-selected"><input type="checkbox" checked={only} disabled={!selected.size} onChange={e => setOnly(e.target.checked)} /> Only my {selected.size} followed node{selected.size === 1 ? '' : 's'}</label>
          {selected.size > 0 && <button type="button" className="reset" onClick={() => { setSelected(new Set()); setOnly(false); }}>Clear selection</button>}
          <button type="button" className="refresh-button" onClick={() => navigator.clipboard?.writeText(window.location.href).then(() => setCopied('Link copied'), () => setCopied('Copy the address bar instead'))}>Copy link</button>
          <span role="status" className="copy-status">{copied}</span>
        </div>
        <div className="table-scroll bench-table" role="region" aria-label="Benchmark averages" tabIndex={0}>
          <table><caption className="sr-only">Average benchmark results per node over the last 6 months.</caption>
            <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header => <th scope="col" key={header.id} aria-sort={header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : 'none'}><button onClick={header.column.getToggleSortingHandler()}>{flexRender(header.column.columnDef.header, header.getContext())}{header.column.getCanSort() && <span aria-hidden="true" className={header.column.getIsSorted() ? 'sort active' : 'sort'}>{header.column.getIsSorted() === 'asc' ? '↑' : header.column.getIsSorted() === 'desc' ? '↓' : '↕'}</span>}</button></th>)}</tr>)}</thead>
            <tbody>{table.getRowModel().rows.length ? table.getRowModel().rows.map(row => <tr key={row.id} className={selected.has(row.id) ? 'followed' : undefined}>{row.getVisibleCells().map(cell => {
              const meta = cell.column.columnDef.meta || {}, value = cell.getValue();
              if (meta.follow) return <td key={cell.id}><input type="checkbox" aria-label={`Follow ${row.id}`} checked={selected.has(row.id)} onChange={e => setSelected(previous => { const next = new Set(previous); e.target.checked ? next.add(row.id) : next.delete(row.id); if (!next.size) setOnly(false); return next; })} /></td>;
              if (meta.node) return <td key={cell.id}><a className="server-name node-link" href={`/nodes/${encodeURIComponent(row.original.serverName)}?from=yabs`}>{value}</a></td>;
              const group = meta.compare === 'drive' ? row.original.drive : 'all';
              const v = meta.compare ? verdict(value, normal[cell.column.id]?.[group]) : null;
              return <td key={cell.id} className="num">{meta.format(value)}{v && <span className={`verdict v-${v}`} title={VERDICT_TITLE[v]} role="img" aria-label={VERDICT_TITLE[v]}>{VERDICT_MARK[v]}</span>}</td>;
            })}</tr>) : <tr><td colSpan={columns.length}>No matching nodes.</td></tr>}</tbody>
          </table>
        </div>
      </>}
    </main>
  </div>;
}
