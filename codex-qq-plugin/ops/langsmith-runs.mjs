// Read-only diagnostics. Run ingestion is a separate API in src/telemetry.mjs.
// https://docs.langchain.com/langsmith/smithdb-sdk-migration
import {setTimeout as sleep} from 'node:timers/promises';

const hosts = new Map([
  ['https://api.smith.langchain.com', 'https://smith.langchain.com'],
  ['https://eu.api.smith.langchain.com', 'https://eu.smith.langchain.com'],
]);
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const isId = value => typeof value === 'string' && uuid.test(value);
const fields = new Set(['ID', 'TRACE_ID', 'PROJECT_ID', 'PARENT_RUN_IDS', 'DOTTED_ORDER', 'NAME',
  'STATUS', 'START_TIME', 'END_TIME', 'METADATA', 'APP_PATH', 'ERROR', 'INPUTS', 'OUTPUTS']);
function selectsFor(selects = []) {
  if (!Array.isArray(selects) || selects.some(s => !fields.has(s))) throw Error('LANGSMITH_FIELDS_INVALID');
  return [...new Set(['ID', ...selects])];
}

async function* pages(load) {
  const seen = new Set();
  let cursor;
  do {
    const page = await load(cursor);
    if (!Array.isArray(page?.items)) throw Error('LANGSMITH_PAGE_INVALID');
    cursor = page.next_cursor;
    if (cursor != null) {
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw Error('LANGSMITH_CURSOR_INVALID');
      seen.add(cursor);
    }
    yield* page.items;
  } while (cursor != null);
}

function checkRun(item, projectId) {
  if (!isId(item?.id) || (item.project_id != null && item.project_id !== projectId))
    throw Error('LANGSMITH_RUN_INVALID');
  return item;
}

// Build one reader per configuration snapshot. Never send a key to a supplied URL.
export function langsmithRuns(config, {fetchImpl = globalThis.fetch, wait = sleep} = {}) {
  const {enabled, endpoint, apiKey, workspaceId, project} = config ?? {};
  if (enabled !== true || !hosts.has(endpoint) || typeof apiKey !== 'string' || !/^\S{8,512}$/.test(apiKey) ||
      typeof project !== 'string' || !project.trim() || (workspaceId && !isId(workspaceId)))
    throw Error('LANGSMITH_CONFIG_INVALID');
  const headers = {Accept:'application/json', 'x-api-key':apiKey, ...(workspaceId ? {'x-tenant-id':workspaceId} : {})};

  async function request(path, body) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetchImpl(endpoint + '/api/v2/' + path, {
        method:body ? 'POST' : 'GET', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(16000),
        headers:body ? {...headers, 'Content-Type':'application/json'} : headers,
        ...(body ? {body:JSON.stringify(body)} : {}),
      });
      if (response.ok) return response.json();
      await response.body?.cancel().catch(() => {});
      if (response.status === 429 && attempt < 2) {
        const value = response.headers.get('retry-after');
        const ms = value && /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
        if (!(ms > 80000)) {
          await wait(Number.isFinite(ms) ? Math.max(1000, ms) : 15000 * (attempt + 1));
          continue;
        }
      }
      throw Object.assign(Error('LANGSMITH_HTTP_' + response.status), {status:response.status});
    }
  }

  let resolved;
  async function projectId() {
    if (resolved) return resolved;
    for await (const row of pages(cursor => request('sessions?' +
      new URLSearchParams({name:project, ...(cursor ? {cursor} : {})})))) {
      if (row.name === project && isId(row.id)) return resolved = row.id;
    }
    throw Error('LANGSMITH_PROJECT_NOT_FOUND');
  }

  // Always specify the lower time bound. V2 silently defaults to only the last day.
  async function* query({minStartTime, maxStartTime, traceId, isRoot, filter, traceFilter, selects, pageSize = 100}) {
    if (!Number.isFinite(Date.parse(minStartTime)) ||
        (maxStartTime !== undefined && !(Date.parse(maxStartTime) > Date.parse(minStartTime))) ||
        (traceId !== undefined && !isId(traceId)) ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw Error('LANGSMITH_QUERY_INVALID');
    const columns = selectsFor(selects);
    const id = await projectId();
    const body = {project_ids:[id], min_start_time:minStartTime, max_start_time:maxStartTime,
      trace_id:traceId, is_root:isRoot, filter, trace_filter:traceFilter, selects:columns, page_size:pageSize};
    for await (const row of pages(cursor => request('runs/query', {...body, cursor})))
      yield checkRun(row, id);
  }

  async function retrieve(id, {startTime, selects, attempts = 1, delayMs = 500} = {}) {
    if (!isId(id) || (startTime !== undefined && !Number.isFinite(Date.parse(startTime))) ||
        !Number.isInteger(attempts) || attempts < 1 || attempts > 12) throw Error('LANGSMITH_RUN_INVALID');
    const columns = selectsFor(selects);
    const project = await projectId();
    const params = new URLSearchParams({project_id:project});
    if (startTime) params.set('start_time', startTime);
    for (const field of columns) params.append('selects', field);
    for (let attempt = 1; ; attempt++) {
      try {
        const row = checkRun(await request('runs/' + id + '?' + params), project);
        if (row.id !== id) throw Error('LANGSMITH_RUN_MISMATCH');
        return row;
      } catch (error) {
        // Recently ingested runs can take a moment to become visible.
        if (error.status !== 404 || attempt >= attempts) throw error;
        await wait(delayMs);
      }
    }
  }

  function link(run) {
    const base = hosts.get(endpoint);
    const url = new URL(run.app_path, base);
    const match = /^\/o\/([\da-f-]+)\/projects\/p\/([\da-f-]+)\/(?:r\/|trace\/([\da-f-]+)\/run\/)([\da-f-]+)$/i.exec(url.pathname);
    if (url.origin !== base || !match || !isId(match[1]) || !resolved || match[2] !== resolved ||
        !isId(run.trace_id) || (match[3] && match[3] !== run.trace_id) || match[4] !== run.id)
      throw Error('LANGSMITH_LINK_INVALID');
    return base + url.pathname + '?trace_id=' + run.trace_id;
  }

  return {projectId, query, retrieve, link};
}

// V2 returns all ancestors from the root to the direct parent.
export const parentId = run => run.parent_run_ids?.at(-1) ?? null;
