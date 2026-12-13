import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './runtime-paths.mjs';
import { withHeavyWork, deferredMedia } from './heavy-work.mjs';

const script = fileURLToPath(new URL('../python/light_pollution.py', import.meta.url));
const usage = '请写明地点，例如「发 光污染地图 北京」或「发 光污染 北京延庆」。';
const messages = {
  LOCATION_INPUT_INVALID: usage,
  LOCATION_NOT_FOUND: '没找到这个地点，请写明城市或区县。',
  LOCATION_AMBIGUOUS: '有多个同名地点，请补充省市，例如「发 光污染地图 北京朝阳区」。',
  ATLAS_BOUNDS: '这个地点超出了光污染图集覆盖范围。',
};
const requiredFeature = 'weather';
const unavailable = () => new Error('LIGHT_ATLAS_UNAVAILABLE');

export function parseLightMap(text) {
  const input = text.normalize('NFKC').trim();
  const first =
    /^(?:发(?:一张|一下)?\s*|查(?:询)?\s*)?光污染(?:地图|分布图|图)?(?:\s*[，,:：]?\s*)(.{0,60})$/u.exec(
      input,
    );
  const last = /^(?:发(?:一张|一下)?\s*|查(?:询)?\s*)?(.{1,60}?)(?:的)?\s*光污染(?:地图|分布图|图)$/u.exec(
    input,
  );
  const query = (first || last)?.[1]?.trim();
  if (query === undefined) return null;
  if (!query) return '';
  // Normal questions stay with the conversation agent.
  if (/^(?:是|怎么|为什么|有多|多少|是什么)|[?？。!！]/u.test(query)) return null;
  return query;
}

// The only worker input is a place name. Neither command nor model controls
// the cache location, data provider, output path, or target conversation.
export class LightPollutionService {
  #child;
  #closed = false;
  #inflight = new Map();
  #tail = Promise.resolve();
  constructor({ home, run }) {
    this.home = home;
    this.run = run || ((query) => this.#compute(query));
  }
  #compute(query) {
    return new Promise((resolve, reject) => {
      const child = execFile(
        pythonExecutable(),
        ['-B', script],
        {
          cwd: this.home,
          windowsHide: true,
          maxBuffer: 7200000,
          timeout: 48000,
          env: { ...process.env, PYTHONUTF8: '1' },
        },
        (err, out) => {
          this.#child = null;
          if (err) return reject(unavailable());
          try {
            const result = JSON.parse(out);
            if (result.ok === false && Object.hasOwn(messages, result.code))
              return resolve({ text: messages[result.code], requiredFeature });
            if (result.ok !== true || typeof result.image !== 'string') throw unavailable();
            const buffer = Buffer.from(result.image, 'base64');
            if (buffer.length < 32 || buffer.length > 5242880) throw unavailable();
            const png = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
            const jpeg =
              buffer[0] === 255 && buffer[1] === 216 && buffer.at(-2) === 255 && buffer.at(-1) === 217;
            if (!png && !jpeg) throw unavailable();
            resolve({
              text: '',
              image: { buffer, mimeType: png ? 'image/png' : 'image/jpeg' },
              requiredFeature,
            });
          } catch {
            reject(unavailable());
          }
        },
      );
      this.#child = child;
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ query }));
    });
  }
  #generate(query) {
    if (this.#closed) return Promise.reject(unavailable());
    const pending = this.#inflight.get(query);
    if (pending) return pending;
    if (this.#inflight.size >= 5) return Promise.reject(unavailable());
    const job = this.#tail
      .then(() =>
        withHeavyWork(() => {
          if (this.#closed) throw unavailable();
          return this.run(query);
        }, 'image'),
      )
      .finally(() => this.#inflight.delete(query));
    this.#inflight.set(query, job);
    this.#tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  async handle(text, context) {
    const query = parseLightMap(text);
    if (query === null) return null;
    const active = () => !this.#closed && context.authorize?.('white', requiredFeature) === true;
    if (!active()) return { text: '当前会话未开启天气功能。', requiredAccess: 'chat' };
    if (!query) return { text: usage, requiredFeature };
    const render = async () => {
      if (!active()) return null;
      try {
        const result = await this.#generate(query);
        if (!active()) return null;
        if (!result.image) return result;
        return { ...result, image: { ...result.image, buffer: Buffer.from(result.image.buffer) } };
      } catch {
        return active() ? { text: '光污染地图暂时不可用，请稍后再试。', requiredFeature } : null;
      }
    };
    return context[deferredMedia] ? { requiredFeature, [deferredMedia]: render } : render();
  }
  close() {
    this.#closed = true;
    this.#child?.kill();
  }
}
