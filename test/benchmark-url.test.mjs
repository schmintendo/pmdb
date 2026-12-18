import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearch, parseView, sortingFromParam, sortToParam } from '../src/benchmark-url.mjs';

test('the view round-trips through the URL', () => {
  const view = { nodes: ['le4-0-78-102caroline', 'le2-1-250homebase'], only: true, q: 'le', hall: 'le4', sort: '-iops' };
  const search = buildSearch(view);
  assert.equal(search, '?nodes=le2-1-250homebase,le4-0-78-102caroline&only=1&q=le&hall=le4&sort=-iops', 'commas stay readable, nodes sorted');
  assert.deepEqual(parseView(search), { ...view, nodes: ['le2-1-250homebase', 'le4-0-78-102caroline'] });
});

test('defaults stay out of the URL, and an empty one parses to the defaults', () => {
  assert.equal(buildSearch({ nodes: [], only: false, q: '', hall: '', sort: '-1m' }), '');
  assert.equal(buildSearch({ nodes: [], only: true, q: '', hall: '', sort: '1m' }), '?sort=1m', 'only means nothing without nodes');
  assert.deepEqual(parseView(''), { nodes: [], only: false, q: '', hall: '', sort: '-1m' });
});

test('parseView cleans the node list, sorting rejects unknown columns', () => {
  assert.deepEqual(parseView('?nodes=A,,a, B ,b').nodes, ['a', 'b']);
  const ids = ['runs', '1m'];
  assert.deepEqual(sortingFromParam('runs', ids), [{ id: 'runs', desc: false }]);
  assert.deepEqual(sortingFromParam('-1m', ids), [{ id: '1m', desc: true }]);
  assert.deepEqual(sortingFromParam('-bogus', ids), [{ id: '1m', desc: true }], 'falls back to the default');
  assert.equal(sortToParam([{ id: 'runs', desc: true }]), '-runs');
  assert.equal(sortToParam([]), '-1m');
});
