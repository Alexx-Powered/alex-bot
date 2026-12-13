import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './runtime-paths.mjs';
import { withHeavyWork } from './heavy-work.mjs';

import { localDay, bulletinFor } from './glow-schedule.mjs';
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
    const morning = python && input.kind === '朝霞' && input.mode !== 'wide';
    const script = fileURLToPath(
      new URL(
        !python ? './glow-image.mjs' : morning ? '../python/glow_morning.py' : '../python/glow.py',
        import.meta.url,
      ),
    );
    return new Promise((resolve, reject) => {
      const proc = execFile(
        python ? pythonExecutable() : process.execPath,
        python ? ['-B', script] : [script],
        {
          windowsHide: true,
          timeout: morning ? 75000 : python && input.mode === 'district' ? 48000 : 20000,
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
  async #sunrise(city, mode) {
    const now = Date.now();
    const day = bulletinFor('朝霞', now).day;
    // One bounded regional request, shared by both cities, both modes
    // and all recipients. Never mix a day-0 query or yesterday's batch.
    let batch = this.#cache.get('tomorrow');
    if (!batch || batch.day !== day || batch.until <= now) {
      const item = { day, until: now + 15 * 60000 };
      item.job = this.#queue(async () => {
        const result = JSON.parse(await this.#run(true, { kind: '朝霞' }));
        if (
          !result.ok ||
          result.scenes?.length !== 4 ||
          result.scenes.some(
            (s) =>
              !s.ok ||
              s.issuedDay !== localDay(Date.now()) ||
              s.day !== day ||
              s.kind !== '朝霞' ||
              s.modelEstimate !== true,
          )
        )
          throw unavailable();
        return result.scenes;
      }).catch((error) => {
        item.until = Date.now() + 90000;
        throw error;
      });
      batch = item;
      this.#cache.set('tomorrow', item);
    }
    const scene = (await batch.job).find((s) => s.city === city && s.mode === mode);
    if (!scene || scene.day !== bulletinFor('朝霞', Date.now()).day) throw unavailable();
    return scene;
  }
  async fetch({ city, kind, mode, runAt }) {
    if (kind === '朝霞' && mode !== 'wide') return this.#sunrise(city, mode);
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
