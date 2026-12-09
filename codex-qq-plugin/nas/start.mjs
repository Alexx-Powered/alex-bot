import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {copyFile, link, mkdir, readdir, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {masterKey} from '../src/secret-codec.mjs';
import {APP_ROOT} from '../src/runtime-paths.mjs';

const home = process.env.QQ_BRIDGE_HOME;
const keyFile = process.env.QQ_MASTER_KEY_FILE;
process.umask(0o077);

// Publish a complete key atomically. A populated data volume must bring its original key.
if (!(await readdir(path.dirname(keyFile))).includes(path.basename(keyFile))) {
  if ((await readdir(home)).length) throw Error('RESTORE_ORIGINAL_MASTER_KEY');
  const temporary = keyFile + '.' + process.pid + '.' + randomBytes(8).toString('hex');
  await writeFile(temporary, randomBytes(32), {flag:'wx', mode:0o600});
  try {
    await link(temporary, keyFile);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    await unlink(temporary);
  }
}
(await masterKey()).fill(0);
await mkdir(path.join(home,'config'), {recursive:true});
for (const name of ['chat-policy.md','send-limits.json','morning-report.json']) {
  try {
    await copyFile(path.join(APP_ROOT,'config',name), path.join(home,'config',name), constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
const bot = spawn(process.execPath, ['src/server.mjs','--connect'], {cwd:APP_ROOT, stdio:'inherit'});
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => bot.kill(signal));
bot.on('exit', (code, signal) => process.exit(code ?? (signal === 'SIGTERM' ? 0 : 1)));
