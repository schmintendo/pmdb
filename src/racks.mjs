import { diskBlock, diskSpeed, mbit } from './history-tables.mjs';
// The hostname prefix ("le4", "lt5") is the hall, as the README explains.
// PMSS keeps two prefixes per site, so a few of them share one location.
const SITES = { le: 'Lauttasaari', lt: 'Lauttasaari', ke: 'Kerava', kt: 'Kerava', k2: 'Kerava 2' };

export function hallOf(serverName) {
  const prefix = String(serverName).split('-')[0].toLowerCase();
  return String(serverName).includes('-') && prefix ? prefix : 'Unknown';
}

export function siteOf(hall) {
  return SITES[hall.slice(0, 2)] || '';
}

// PMSS glues the account name to the last IP octet ("102caroline"), and the
// account name may contain a dash ("224fact-core"): drop the leading digits
// of the fourth segment and keep every segment after it.
export function rackLabel(serverName) {
  const parts = String(serverName).split('.')[0].split('-');
  const tail = parts.length > 4 ? [parts[3], ...parts.slice(4)].join('-') : parts[parts.length - 1];
  return tail.replace(/^\d+/, '') || String(serverName);
}

// The rack under a point. Boxes arrive in painter order, farthest first, so the last
// match is the one drawn on top; a click on two overlapping racks opens the near one.
export function rackAt(boxes, x, y) {
  for (let i = boxes.length - 1; i >= 0; i -= 1) {
    const box = boxes[i];
    if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) return box.rack;
  }
  return undefined;
}

export function groupHalls(servers) {
  const halls = new Map();
  for (const server of servers) {
    const hall = hallOf(server.serverName);
    if (!halls.has(hall)) halls.set(hall, []);
    halls.get(hall).push({ ...server, label: rackLabel(server.serverName) });
  }
  return [...halls.keys()].sort().map(hall => ({
    hall,
    site: siteOf(hall),
    racks: halls.get(hall).sort((a, b) => a.serverName.localeCompare(b.serverName)),
  }));
}

// ---- Scene: the same layout as the YABS board hangar -------------------------

export const STEP = 1.7;     // floor spacing between racks, in scene units
export const COLS = 4;       // racks per row inside a hall
export const HALF_W = 0.55;  // half footprint of a rack
const PAD = 0.55;            // free floor on every side of the racks in a hall

// Combined throughput of one fio block size in MB/s, or null.
export function blockMBps(disk, block) {
  const test = (disk || []).find(item => diskBlock(item.blockSize) === block);
  const speed = test && diskSpeed(test.combined, test.speedUnits, block);
  if (!speed) return null;
  return speed.units === 'KB/s' ? speed.value / 1000 : speed.value;
}

export function bestMbit(speed, key) {
  const values = (speed || []).map(test => mbit(test[key])).filter(value => value != null);
  return values.length ? Math.max(...values) : null;
}

// What the racks are sized and coloured by. Disk values are the combined read+write result.
export const BLOCKS = ['4k', '64k', '512k', '1m'];
export function blockIops(disk, block) {
  const test = (disk || []).find(item => diskBlock(item.blockSize) === block);
  return typeof test?.combinedIops === 'number' ? test.combinedIops : null;
}
export const METRICS = [
  ...BLOCKS.slice().reverse().map(block => ({ id: `mbps-${block}`, group: 'Disk throughput', label: `${block} MB/s`, unit: 'MB/s', get: perf => blockMBps(perf.disk, block) })),
  ...BLOCKS.map(block => ({ id: `iops-${block}`, group: 'Disk IOPS', label: `${block} IOPS`, unit: 'IOPS', get: perf => blockIops(perf.disk, block) })),
  { id: 'send', group: 'Network', label: 'Send Mbit/s', unit: 'Mbit/s', get: perf => bestMbit(perf.speed, 'send') },
  { id: 'recv', group: 'Network', label: 'Receive Mbit/s', unit: 'Mbit/s', get: perf => bestMbit(perf.speed, 'receive') },
];
export const DEFAULT_METRIC = 'mbps-1m';

const num = (value, digits = 1) => value == null ? 'n/a' : value.toLocaleString('en-US', { maximumFractionDigits: digits });

export function rackTip(rack, perf) {
  const GiB = 1024 ** 3;
  return [
    rack.serverName,
    `4k ${num(blockMBps(perf.disk, '4k'))} MB/s · 64k ${num(blockMBps(perf.disk, '64k'))} · 512k ${num(blockMBps(perf.disk, '512k'))} · 1m ${num(blockMBps(perf.disk, '1m'))} MB/s`,
    `send ${num(bestMbit(perf.speed, 'send'), 0)} · recv ${num(bestMbit(perf.speed, 'receive'), 0)} Mbit/s`,
    `${rack.processorName} · ${rack.coreCount} cores · ${num(rack.ramBytes / GiB)} GiB RAM`,
    rack.qsv ? 'Intel QuickSync' : null,
    `${perf.runs} run(s)${perf.measuredAt ? `, last ${perf.measuredAt.slice(0, 10)}` : ''}`,
  ].filter(Boolean).join('\n');
}

// Halls laid side by side along x; racks in rows of COLS. Height and colour come
// from the chosen metric, scaled between the slowest and the fastest node.
export function buildScene(servers, perfs, metricId = DEFAULT_METRIC) {
  const metric = METRICS.find(item => item.id === metricId) || METRICS[0];
  const perfByName = new Map((perfs || []).map(perf => [perf.serverName, perf]));
  const empty = { runs: 0, measuredAt: null, disk: [], speed: [] };
  const halls = groupHalls(servers);
  const speeds = servers.map(server => metric.get(perfByName.get(server.serverName) || empty));
  const known = speeds.filter(value => value != null);
  const peak = Math.max(1, ...known), low = known.length ? Math.min(...known) : 0;
  const racks = [], plates = [];
  let offset = 0;
  for (const { hall, site, racks: list } of halls) {
    const cols = Math.max(1, Math.min(COLS, list.length));
    const rows = Math.ceil(list.length / cols);
    list.forEach((server, i) => {
      const perf = perfByName.get(server.serverName) || empty;
      const speed = metric.get(perf);
      // Slowest known node at the lowest height, fastest at the top: close values stay distinguishable.
      const t = speed == null ? 0 : peak > low ? (speed - low) / (peak - low) : 0.5;
      racks.push({
        x: offset + (i % cols) * STEP, z: Math.floor(i / cols) * STEP, hh: 0.5 + 1.7 * t, t,
        none: speed == null, label: server.label, serverName: server.serverName, tip: rackTip(server, perf),
      });
    });
    const w = (cols - 1) * STEP + 2 * (HALF_W + PAD), d = (rows - 1) * STEP + 2 * (HALF_W + PAD);
    plates.push({ name: site ? `${hall} · ${site}` : hall, x: offset - HALF_W - PAD, z: -HALF_W - PAD, w, d });
    offset += w + 1.5;
  }
  return { racks, plates, width: Math.max(offset, 4), peak, step: STEP, metric };
}
