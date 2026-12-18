// The benchmarks view lives in the URL, so a bookmark brings back the same nodes, filters and sort:
//   /yabs?nodes=le2-1-250homebase,le4-0-78-102caroline&only=1&q=le4&hall=le4&sort=-1m
// Nodes are named by their short hostname (the label before the first dot).
export const DEFAULT_SORT = '-1m';

export function parseView(search) {
  const params = new URLSearchParams(search);
  const nodes = (params.get('nodes') || '').split(',').map(name => name.trim().toLowerCase()).filter(Boolean);
  return {
    nodes: [...new Set(nodes)],
    only: params.get('only') === '1',
    q: params.get('q') || '',
    hall: params.get('hall') || '',
    sort: params.get('sort') || DEFAULT_SORT,
  };
}

// Defaults are left out so the URL stays short.
export function buildSearch({ nodes, only, q, hall, sort }) {
  const params = new URLSearchParams();
  if (nodes.length) params.set('nodes', [...nodes].sort().join(','));
  if (only && nodes.length) params.set('only', '1');
  if (q) params.set('q', q);
  if (hall) params.set('hall', hall);
  if (sort && sort !== DEFAULT_SORT) params.set('sort', sort);
  const text = params.toString().replaceAll('%2C', ',');
  return text ? `?${text}` : '';
}

export const sortingFromParam = (sort, validIds) => {
  const id = sort.replace(/^-/, '');
  return validIds.includes(id) ? [{ id, desc: sort.startsWith('-') }] : sortingFromParam(DEFAULT_SORT, validIds);
};

export const sortToParam = sorting => sorting.length ? `${sorting[0].desc ? '-' : ''}${sorting[0].id}` : DEFAULT_SORT;
