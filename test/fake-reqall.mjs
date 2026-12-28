/**
 * Offline stand-in for the Reqall MCP endpoint, as a current server or, with
 * `older: true`, one from before the intent tools. Records every JSON-RPC
 * call; no request ever leaves the process.
 */
export const FAKE_URL = 'https://reqall.test';

const fields = (...names) => ({ type: 'object', properties: Object.fromEntries(names.map((n) => [n, {}])) });
const kinds = (...names) => ({ type: 'string', enum: names });

const OLDER = {
  upsert_project: fields('name'),
  upsert_record: fields('id', 'project_id', 'kind', 'title', 'body', 'status'),
  search: fields('query', 'project_name', 'limit'),
  list_records: { type: 'object', properties: { project_id: {}, status: {}, limit: {}, kind: kinds('issue', 'spec', 'todo') } },
  impact: fields('entity_id', 'entity_type', 'max_depth'),
  list_links: fields('entity_id', 'entity_type', 'direction', 'limit'),
  get_record: fields('id'),
};
const CURRENT = {
  upsert_project: fields('name', 'session_id'),
  upsert_record: fields('id', 'project_id', 'kind', 'title', 'body', 'status', 'links', 'session_id'),
  remember: fields('id', 'project_id', 'project_name', 'kind', 'title', 'body', 'status', 'links', 'session_id'),
  reconcile: fields('project_id', 'links', 'status_updates', 'session_id'),
  recall: fields('query', 'project_name', 'project_only', 'limit', 'max_body_chars'),
  search: fields('query', 'project_name', 'project_only', 'limit', 'include_body', 'max_body_chars', 'status'),
  list_records: { type: 'object', properties: { project_id: {}, status: {}, limit: {}, offset: {}, kind: kinds('issue', 'spec', 'proc', 'dream') } },
  unfinished: fields('project_id', 'project_name', 'limit'),
  implications: fields('entity_id', 'entity_type', 'max_depth', 'max_nodes'),
  impact: fields('entity_id', 'entity_type', 'direction', 'max_depth'),
  subscribe_project: fields('project_id', 'project_name', 'subscriber', 'session_id'),
  unsubscribe_project: fields('project_id', 'subscriber'),
  poll_subscriptions: fields('project_id', 'subscriber', 'limit', 'session_id'),
};

export const SAMPLE_RECORDS = [
  { id: 7, kind: 'spec', status: 'open', title: 'SPEC: widget export', body: 'Export lives in src/export.ts and writes CSV.', project_name: 'acme/widgets' },
  { id: 9, kind: 'issue', status: 'resolved', title: 'BUG: export crash', body: 'Fixed a null row.' },
  { id: 10, kind: 'arch', status: 'archived', title: 'ARCH: old exporter in src/export.ts' },
  { id: 11, kind: 'dream', status: 'open', title: 'DREAM: export everything' },
];
export const PROCEDURES = [
  { id: 20, kind: 'proc', status: 'open', title: 'PROC: Release' },
  { id: 21, kind: 'proc', status: 'inactive', title: 'PROC: Old release' },
];

export function fakeReqall({ projectId = 42, records = SAMPLE_RECORDS, fail = false, older = false, events = [], affected = [], failing = [] } = {}) {
  const calls = [];
  const schemas = older ? OLDER : CURRENT;
  const answer = (name, args) => {
    switch (name) {
      case 'upsert_project': return { action: 'found', project: { id: projectId, name: args.name } };
      case 'recall': case 'search': return { results: older ? records.map(({ body, ...rest }) => rest) : records };
      case 'get_record': return { record: records.find((r) => r.id === args.id) };
      case 'list_links': return { links: [{ source_id: 50, target_id: args.entity_id, relationship: 'tests' }, { source_id: args.entity_id, target_id: 3, relationship: 'related' }] };
      case 'list_records': return args.kind === 'proc' ? { records: PROCEDURES, total: 2 } : { records: records.filter((r) => r.status === 'open') };
      case 'unfinished': return {
        project: { id: projectId },
        sections: [{ section: 'blocking', total: 1, items: [{ id: 30, kind: 'todo', status: 'open', title: 'BLOCKER: schema' }] },
          { section: 'open_specs', total: 0, items: [] }],
        gaps: [{ rule: 'spec_tested', flagged_total: 2 }],
      };
      case 'implications': return { affected, governed_by: [], see_also: [{ id: 99, kind: 'info', title: 'loosely related' }] };
      case 'subscribe_project': return { subscription: { project_id: args.project_id, cursor: 1 } };
      case 'poll_subscriptions': return { results: [{ subscription: { project_id: projectId }, events: events.splice(0), has_more: false }] };
      default: return {};
    }
  };
  const fetch = async (url, init) => {
    if (!String(url).startsWith(FAKE_URL)) throw new Error(`unexpected URL ${url}`);
    const body = JSON.parse(init.body);
    calls.push({ method: body.method, name: body.params?.name, args: body.params?.arguments, auth: init.headers.Authorization });
    if (fail || failing.includes(body.params?.name)) return new Response('nope', { status: 503 });
    const result = body.method === 'tools/list'
      ? { tools: Object.entries(schemas).map(([name, inputSchema]) => ({ name, inputSchema })) }
      : { content: [{ type: 'text', text: `done\n${JSON.stringify({ ok: true, data: answer(body.params.name, body.params.arguments) })}` }] };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls, named: (name) => calls.filter((c) => c.name === name) };
}

/** What a host hands a hook after a successful Reqall write. */
export function saved(record, links) {
  return { content: [{ type: 'text', text: `saved\n${JSON.stringify({ ok: true, data: { action: 'created', record, ...(links ? { links } : {}) } })}` }] };
}

export function testEnv(extra = {}) {
  return {
    REQALL_API_KEY: 'rq_test', REQALL_URL: FAKE_URL, REQALL_PROJECT_NAME: 'acme/widgets', REQALL_MACHINE_NAME: 'testhost', ...extra,
  };
}
