import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './runtime-paths.mjs';
import { withHeavyWork } from './heavy-work.mjs';

import { localDay, sunsetKind } from './glow-schedule.mjs';
const unavailable = () => new Error('GLOW_UNAVAILABLE');

// One bounded generation at a time. The active gateway keeps only small source
// snapshots, never a per-group cache of full-resolution images.
export class GlowWorker {
  #closed = false;
  #child;
  #cache = new Map();
  #images = new WeakMap();
  #tail = Promise.resolve();
  #pending = 0;

  #queue(work) {
    if (this.#closed || this.#pending >= 8) return Promise.reject(unavailable());
    this.#pending++;
    const job = this.#tail.then(() => withHeavyWork(work, 'image')).finally(() => this.#pending--);
    this.#tail = job.catch(() => {});
    return job;
  }
  #run(python, input) {
    if (this.#closed) throw unavailable();
    const script = fileURLToPath(new URL(python ? '../python/glow.py' : './glow-image.mjs', import.meta.url));
    return new Promise((resolve, reject) => {
      const proc = execFile(
        python ? pythonExecutable() : process.execPath,
        python ? ['-B', script] : [script],
        {
          windowsHide: true,
          timeout: python && input.mode === 'district' ? 48000 : 20000,
          maxBuffer: python ? 3000000 : 5300000,
          encoding: 'buffer',
          env: { ...process.env, PYTHONUTF8: '1' },
        },
        (err, buf) => {
          this.#child = null;
          if (err) reject(unavailable());
          else resolve(buf);
        },
      );
      this.#child = proc;
      proc.stdin.on('error', () => {});
      proc.stdin.end(JSON.stringify(input));
    });
  }
  async fetch({ city, kind, mode, runAt }) {
    // A manual wide-area query is the only path that may request a daytime sunrise chart.
    if (kind !== sunsetKind && !(mode === 'wide' && kind === '朝霞' && runAt === undefined))
      throw unavailable();
    const now = Date.now(),
      day = localDay(now);
    const key = [city, kind, mode].join('/');
    const old = this.#cache.get(key);
    if (old?.until > now && old.day === day && (!runAt || old.started >= runAt)) return old.job;
    const item = { day, started: now, until: now + 9 * 60000 };
    item.job = this.#queue(async () => {
      const raw = await this.#run(true, { city, kind, mode });
      const data = JSON.parse(raw);
      if (
        !data.ok ||
        data.day !== localDay(Date.now()) ||
        data.city !== city ||
        data.kind !== kind ||
        data.mode !== mode
      )
        throw unavailable();
      if (data.expires) item.until = Math.min(item.until, data.expires);
      return data;
    }).catch((e) => {
      item.until = Date.now() + 30000;
      throw e;
    });
    this.#cache.set(key, item);
    return item.job;
  }
  async render(data) {
    const past = Date.now() >= data.eventMs && data.eventMs > 0;
    const cached = this.#images.get(data);
    if (cached?.past === past) return cached.job;
    const job = this.#queue(async () => {
      const buffer = await this.#run(false, { ...data, past });
      if (buffer.length < 8 || buffer.length > 5242880 || ![137, 255].includes(buffer[0]))
        throw unavailable();
      return { buffer, mimeType: buffer[0] === 137 ? 'image/png' : 'image/jpeg' };
    }).finally(() => this.#images.delete(data));
    this.#images.set(data, { job, past });
    return job;
  }
  close() {
    this.#closed = true;
    this.#child?.kill();
    this.#cache.clear();
  }
}
