import { BLOCKS, bestMbit, blockIops, blockMBps } from './racks.mjs';
import { diskBlock, diskSpeed } from './history-tables.mjs';

const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

// Averages over a node's runs. Disk figures are the fio combined read+write results
// (MB/s per block size, IOPS for 4k); network figures are the best iperf location of
// each run, in Gbit/s. A run without a figure does not count towards that figure.
export function summarize(runs, plans = []) {
  const column = pick => mean(runs.map(pick).filter(value => value != null));
  const gbit = key => column(run => { const value = bestMbit(run.speed, key); return value == null ? null : value / 1000; });
  return {
    runs: runs.length,
    drive: driveType(runs, plans),
    lastAt: runs.reduce((latest, run) => run.at > latest ? run.at : latest, ''),
    mbps: Object.fromEntries(BLOCKS.map(block => [block, column(run => blockMBps(run.disk, block))])),
    iops4k: column(run => blockIops(run.disk, '4k')),
    sendGbit: gbit('send'),
    recvGbit: gbit('receive'),
  };
}

export const WINDOW_MONTHS = 6;

export function windowStart(now = new Date(), months = WINDOW_MONTHS) {
  const start = new Date(now);
  start.setUTCMonth(start.getUTCMonth() - months);
  return start.toISOString();
}

// How a figure compares with the median of its peer group (same drive type for
// disk figures, all nodes for network figures): "up" is better than normal, "same"
// is within 10 % of the median, "down" is worse. No figure, no verdict.
export const NORMAL_MARGIN = 0.1;

export function median(values) {
  const sorted = values.filter(value => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function verdict(value, normal) {
  if (value == null || !normal) return null;
  const ratio = value / normal;
  return ratio > 1 + NORMAL_MARGIN ? 'up' : ratio < 1 - NORMAL_MARGIN ? 'down' : 'same';
}

// A plan name can state the drive type: SSD and NVMe are the SSD/NVMe nodes, Storage
// and HDD are the spinning-disk nodes. Other names and conflicting plans say nothing,
// so the 4k read results decide instead.
export function planDriveType(plans) {
  const kinds = new Set();
  for (const plan of plans || []) {
    const text = String(plan || '');
    if (/nvme|ssd/i.test(text)) kinds.add('nvme');
    else if (/storage|\bhdd\b/i.test(text)) kinds.add('hdd');
  }
  return kinds.size === 1 ? [...kinds][0] : null;
}

// 4k random reads separate spinning disks (a few hundred IOPS) from NVMe drives
// (thousands of IOPS). No SATA SSD is expected in the fleet; one would read as NVMe.
// A node without a readable 4k read result stays unknown and compares with other
// unknown nodes, so a missing measurement never moves the HDD or NVMe median.
export const NVME_MIN_READ_IOPS = 1000;

function readIops4k(run) {
  const test = (run.disk || []).find(item => diskBlock(item.blockSize) === '4k');
  if (!test) return null;
  if (typeof test.readIops === 'number' && test.readIops > 0) return test.readIops;
  const speed = diskSpeed(test.read, test.speedUnits, '4k');
  if (!speed?.units || speed.value <= 0) return null;
  const mbps = speed.units === 'KB/s' ? speed.value / 1000 : speed.value;
  return mbps * 1e6 / 4096;
}

export function driveType(runs, plans = []) {
  const fromPlan = planDriveType(plans);
  if (fromPlan) return fromPlan;
  const samples = runs.map(readIops4k).filter(value => value != null);
  if (!samples.length) return 'unknown';
  return median(samples) >= NVME_MIN_READ_IOPS ? 'nvme' : 'hdd';
}
