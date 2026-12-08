// Codex reads the authorization header directly from this helper's stdout.
import { readFile } from 'node:fs/promises';
import { unprotectCredential } from '../src/storage.mjs';

try {
  const file = new URL('../.private/mcp-owner.dpapi',import.meta.url);
  const {token} = await unprotectCredential(await readFile(file,'utf8'));
  if (!/^qqm_[A-Za-z0-9_-]{43}$/.test(token)) throw Error();
  process.stdout.write(JSON.stringify({Authorization:'Bearer ' + token}));
} catch {
  process.stderr.write('MCP_OWNER_CREDENTIAL_UNAVAILABLE\n');
  process.exitCode = 1;
}
