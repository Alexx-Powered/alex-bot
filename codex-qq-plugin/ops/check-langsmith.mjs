// Run under the bot's existing service identity: node ops/check-langsmith.mjs [1..50]
// Compare saved timings to LangSmith without posting a synthetic trace or reading chat.
import {fileURLToPath} from 'node:url';
import {MonitoringConfigStore} from '../src/monitoring-config.mjs';
import {Telemetry} from '../src/telemetry.mjs';
import {langsmithRuns, parentId} from './langsmith-runs.mjs';

async function check() {
  const count = Number(process.argv[2] ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 50) throw Error('LANGSMITH_COUNT_INVALID');
  const home = process.env.QQ_BRIDGE_HOME || (process.platform === 'win32'
    ? fileURLToPath(new URL('../', import.meta.url)) : '/var/lib/alexbot');
  const reader = langsmithRuns(await new MonitoringConfigStore(home).read());
  const {recent} = await new Telemetry({home}).status();
  const traces = recent.slice(0, count);
  if (!traces.length) throw Error('LANGSMITH_NO_LOCAL_TRACES');

  const expected = new Map();
  for (const root of traces) {
    expected.set(root.id, {trace:root.id, parent:null});
    for (const span of root.spans)
      expected.set(span.id, {trace:root.id, parent:span.parentId ?? root.id});
  }
  const matches = row => row.trace_id === expected.get(row.id)?.trace && parentId(row) === expected.get(row.id)?.parent;
  const selects = ['TRACE_ID', 'PARENT_RUN_IDS'];
  const latest = traces[0];
  const single = await reader.retrieve(latest.id, {startTime:latest.startTime, selects, attempts:3});
  const found = new Set();
  let mismatched = 0;
  const first = Math.min(...traces.map(t => Date.parse(t.startTime)));
  for await (const row of reader.query({minStartTime:new Date(first - 1000).toISOString(), selects})) {
    if (!expected.has(row.id) || found.has(row.id)) continue;
    found.add(row.id);
    if (!matches(row)) mismatched++;
    if (found.size === expected.size) break;
  }
  return {ok:matches(single) && found.size === expected.size && !mismatched, traces:traces.length,
    expected:expected.size, found:found.size, mismatched, latestMatches:matches(single)};
}

try {
  const result = await check();
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  const code = /^LANGSMITH_[A-Z0-9_]+$/.test(error.message) ? error.message : 'LANGSMITH_CHECK_FAILED';
  console.error(JSON.stringify({ok:false, code}));
  process.exitCode = 1;
}
