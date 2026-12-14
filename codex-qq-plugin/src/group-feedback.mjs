import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {APP_ROOT, pythonExecutable} from './runtime-paths.mjs';
import {pythonEnvironment} from './python-agent.mjs';

export const FEEDBACK_ACK = '已收到反馈，马上去拿小皮鞭抽开发者~';

// Match only the command remaining after this group's trusted @ / wake word.
export function feedbackBody(command) {
  const match = /^(?:反馈\/issue|\/?(?:反馈|issue))(?:\s+([\s\S]*))?$/iu.exec(command);
  if (!match) return null;
  const body = (match[1] ?? '').trim();
  return /[^\s\p{Cf}\p{Cc}]/u.test(body) ? body : '';
}

export class GroupFeedback {
  #tail = Promise.resolve();
  #pending = 0;
  constructor(home) { this.home = home; }

  #run(action, payload) {
    return new Promise((resolve, reject) => {
      const fail = () => reject(Error('FEEDBACK_UNAVAILABLE'));
      const proc = execFile(pythonExecutable(), ['-B', join(APP_ROOT, 'python', 'group_feedback.py'), action],
        {cwd:this.home, env:pythonEnvironment(), windowsHide:true, timeout:12000, maxBuffer:512*1024},
        (error, stdout) => {
          if (error) return fail();
          try { resolve(JSON.parse(stdout)); } catch { fail(); }
        });
      proc.stdin.on('error', fail);
      proc.stdin.end(JSON.stringify(payload));
    });
  }

  // Serialize writes without borrowing the model worker or its pending-job queue.
  save(item, allowed) {
    if (this.#pending >= 64) return Promise.reject(Error('FEEDBACK_BUSY'));
    this.#pending++;
    const task = this.#tail.then(async () => {
      if (!allowed()) return 'CANCELLED';
      return (await this.#run('save', item)).code;
    });
    this.#tail = task.catch(() => {}).finally(() => { this.#pending--; });
    return task;
  }

  async list(cursor) {
    if (cursor !== null && !/^\d{1,15}\.[1-9]\d{0,14}$/.test(cursor)) return {ok:false, code:'INVALID_INPUT'};
    const [before, row] = cursor === null ? [0, 0] : cursor.split('.').map(Number);
    const page = await this.#run('list', {before, row});
    return {ok:true, ...page};
  }
}
