// Operator bootstrap on the protected Windows device. Only the verifier leaves this PC.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import path from 'node:path';
import { protectCredential, unprotectCredential } from '../src/storage.mjs';

const [home, verifierFile] = process.argv.slice(2);
if (process.platform !== 'win32' || !home || !verifierFile) throw Error('WINDOWS_HOME_AND_VERIFIER_PATH_REQUIRED');
const directory = path.join(home,'.private');
await mkdir(directory,{recursive:true});
const file = path.join(directory,'mcp-owner.dpapi');
try {
  const token = 'qqm_' + randomBytes(32).toString('base64url');
  const cipher = await protectCredential({token,createdAt:new Date().toISOString()});
  await writeFile(file,cipher,{flag:'wx',mode:0o600});
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const {token,createdAt} = await unprotectCredential(await readFile(file,'utf8'));
if (!/^qqm_[A-Za-z0-9_-]{43}$/.test(token)) throw Error('INVALID_OWNER_TOKEN');
const verifier = {name:hostname(),hash:createHash('sha256').update(token).digest('hex'),createdAt};
await writeFile(verifierFile,JSON.stringify(verifier) + '\n',{mode:0o600});
console.log('Owner verifier ready for ' + verifier.name);
