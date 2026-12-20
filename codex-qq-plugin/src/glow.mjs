import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './storage.mjs';
import { deferredMedia } from './heavy-work.mjs';
import { GlowWorker } from './glow-worker.mjs';
import { localDay, sunsetKind, sunsetBulletin, dueBulletin, untilNextBulletin } from './glow-schedule.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const cities = ['北京', '天津'],
  kinds = [sunsetKind];
const grades = ['微微烧', '小烧', '小到中烧', '中到大烧', '大烧'];
const sha = (value) => createHash('sha256').update(value).digest('hex');
const keyOK = (k) => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k);
const exact = (v, fields) =>
  v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === fields.length &&
  fields.every((k) => Object.hasOwn(v, k));
const validMode = (m) => ['map', 'district'].includes(m);
const validMinimum = (mode, m) =>
  grades.includes(m) || (mode === 'district' && Number.isInteger(m) && m >= 1 && m <= 100);
const validRule = (r) =>
  exact(r, ['enabled', 'mode', 'minimum']) &&
  typeof r.enabled === 'boolean' &&
  validMode(r.mode) &&
  validMinimum(r.mode, r.minimum);
const validRules = (r) => exact(r, kinds) && validRule(r[sunsetKind]);
const legacyRules = (r) => exact(r, ['朝霞', sunsetKind]) && validRule(r.朝霞) && validRule(r[sunsetKind]);
const failure = (code) => ({ ok: false, code });
const retryable = new Set([
  'PAUSED',
  'NOT_CONNECTED',
  'RATE_LIMIT_MINUTE',
  'RATE_LIMIT_TARGET',
  'RATE_LIMIT_DAY',
  'REQUEST_EXPIRED',
  'ALERT_CANCELLED',
]);
const deliveryKey = (key, city, kind, day) => sha([key, city, kind, day].join('/'));
const current = (scene, now, day = localDay(now)) =>
  scene.day === day && (!scene.expires || scene.expires > now);
const withinBatch = (scene, job, now) =>
  now >= job.run && now < job.deadline && current(scene, now, job.day) && scene.kind === job.kind;

function validate(s, { readLegacy = false } = {}) {
  if (
    !exact(s, ['version', 'revision', 'targets', 'history']) ||
    s.version !== 1 ||
    !Number.isSafeInteger(s.revision) ||
    s.revision < 0 ||
    !s.targets ||
    typeof s.targets !== 'object' ||
    Array.isArray(s.targets) ||
    !s.history ||
    typeof s.history !== 'object' ||
    Array.isArray(s.history)
  )
    throw Error();
  for (const [key, entries] of Object.entries(s.targets)) {
    if (!keyOK(key) || !entries || typeof entries !== 'object' || Array.isArray(entries)) throw Error();
    for (const [city, rules] of Object.entries(entries)) {
      // Discard the former dawn rule on read, without touching sunset or delivery receipts.
      if (readLegacy && legacyRules(rules)) delete rules.朝霞;
      if (!cities.includes(city) || !validRules(rules)) throw Error();
    }
  }
  for (const [key, h] of Object.entries(s.history)) {
    if (
      !keyOK(key) ||
      !keyOK(h?.edition) ||
      !Number.isSafeInteger(h.at) ||
      !['textClaim', 'textSent', 'imageClaim', 'sent', 'failed'].includes(h.state)
    )
      throw Error();
  }
  return s;
}

export class GlowService {
  #state = { version: 1, revision: 0, targets: {}, history: {} };
  #loading;
  #tail = Promise.resolve();
  #timer;
  #poll;
  #closed = false;
  #health = {};
  #abort = new AbortController();
  constructor({ home, core, adapter, worker = new GlowWorker(), now = Date.now, wait = delay }) {
    Object.assign(this, { core, adapter, worker, now, wait });
    this.file = path.join(home, '.private', 'glow-subscriptions.json');
  }
  async init() {
    this.#loading ??= fs.readFile(this.file, 'utf8').then(
      (raw) => {
        this.#state = validate(JSON.parse(raw), { readLegacy: true });
      },
      (err) => {
        if (err.code !== 'ENOENT') throw err;
      },
    );
    return this.#loading;
  }
  #update(edit) {
    const task = this.#tail.then(async () => {
      await this.init();
      const next = structuredClone(this.#state);
      const result = edit(next);
      if (result?.ok === false) return result;
      await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await atomicJson(this.file, validate(next));
      this.#state = next;
      return result;
    });
    this.#tail = task.catch(() => {});
    return task;
  }
  #target(key) {
    return this.core.weatherAlertTargets().find((t) => t.key === key);
  }
  async helpSubscriptions(groupKey,ownerKey) {
    const target = this.core.weatherAlertTargets().find((t) =>
      groupKey ? t.groupKey === groupKey : t.scope === 'c2c' && (!ownerKey || t.key === ownerKey),
    );
    if (!target?.allowed) return {};
    try {
      await this.init();
      return structuredClone(this.#state.targets[target.key] || {});
    } catch {
      // A damaged subscription file must not take away the command guide.
      return {};
    }
  }
  async status() {
    try {
      await this.init();
    } catch {
      return failure('GLOW_STORAGE');
    }
    return {
      ok: true,
      revision: this.#state.revision,
      health: { ...this.#health },
      cities,
      kinds,
      grades,
      targets: this.core
        .weatherAlertTargets()
        .map((t) => ({ ...t, subscriptions: structuredClone(this.#state.targets[t.key] || {}) })),
    };
  }
  async configure(data) {
    if (
      !exact(data, ['targetKey', 'city', 'revision', 'rules']) ||
      !keyOK(data.targetKey) ||
      !cities.includes(data.city) ||
      !Number.isSafeInteger(data.revision) ||
      !validRules(data.rules)
    )
      throw Error('INVALID_INPUT');
    const { targetKey, city, revision, rules } = data;
    return this.#update((s) => {
      if (s.revision !== revision) return failure('GLOW_CONFLICT');
      const target = this.#target(targetKey);
      if (!target || (!target.allowed && rules[sunsetKind].enabled)) return failure('GLOW_DENIED');
      (s.targets[targetKey] ??= {})[city] = structuredClone(rules);
      return { ok: true, revision: ++s.revision };
    });
  }
  async forget(groupKey) {
    const key = this.core.weatherAlertTargets().find((t) => t.groupKey === groupKey)?.key;
    if (!key) return;
    await this.init();
    if (this.#state.targets[key])
      await this.#update((s) => {
        delete s.targets[key];
        s.revision++;
      });
  }
  async preview(data) {
    if (
      !exact(data, ['city', 'kind', 'mode', 'minimum']) ||
      !cities.includes(data.city) ||
      data.kind !== sunsetKind ||
      !validMode(data.mode) ||
      !validMinimum(data.mode, data.minimum)
    )
      throw Error('INVALID_INPUT');
    try {
      const job = sunsetBulletin(this.now());
      const scene = await this.worker.fetch(data);
      const image = await this.worker.render(scene);
      const now = this.now();
      if (!current(scene, now, job.day) || job.day !== localDay(now) || scene.kind !== sunsetKind)
        throw Error();
      return {
        ok: true,
        caption: scene.caption,
        day: scene.day,
        updated: scene.update,
        hit: scene.matches.includes(data.minimum),
        past: now >= job.run + 60000,
        runAt: job.run,
        source: scene.source || '光候 FotoPlan',
        rows: data.mode === 'district' ? scene.rows : [],
        cached: scene.cached,
        image: 'data:' + image.mimeType + ';base64,' + image.buffer.toString('base64'),
      };
    } catch {
      return failure('GLOW_UNAVAILABLE');
    }
  }
  async handle(text, context) {
    const match = /^\/?(?:发\s*)?(朝霞|晚霞)(?:预报)?\s*([\u4e00-\u9fff]{0,12})$/u.exec(text.trim());
    if (!match) return null;
    if (!context.authorize?.('white', 'weather'))
      return { text: '当前会话未开启天气功能。', requiredAccess: 'chat' };
    const [, kind, place] = match,
      city = place.replace(/市$/u, '');
    const requiredFeature = 'weather';
    if (!cities.includes(city))
      return { text: '朝晚霞预报目前支持北京、天津。试试「发 晚霞 北京」。', requiredFeature };
    const render = async () => {
      try {
        const scene = await this.worker.fetch({ city, kind, mode: 'wide' });
        if (!context.authorize('white', 'weather')) return null;
        const image = await this.worker.render(scene);
        if (!current(scene, this.now())) throw Error();
        return { text: '', image, requiredFeature };
      } catch {
        return { text: '光候当日' + kind + '图暂不可用，请稍后再试。', requiredFeature };
      }
    };
    return context[deferredMedia] ? { requiredFeature, [deferredMedia]: render } : render();
  }
  start() {
    if (this.#timer || this.#closed) return;
    const tick = () => {
      if (this.#closed) return;
      const now = this.now();
      this.#timer = setTimeout(tick, untilNextBulletin(now));
      this.#timer.unref();
      if (dueBulletin(now))
        void this.poll().catch(() => {
          this.#health.code = 'GLOW_STORAGE';
        });
    };
    tick();
  }
  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#abort.abort();
    this.worker.close();
  }
  poll() {
    this.#poll ??= this.#scan().finally(() => {
      this.#poll = null;
    });
    return this.#poll;
  }
  #ready() {
    return !this.#closed && this.core.sendingEnabled() && this.adapter.status().state === 'connected';
  }
  async #scan() {
    await this.init();
    if (!this.#ready()) return;
    const job = dueBulletin(this.now());
    if (!job) return;
    const { kind, day } = job;
    const jobs = new Map();
    const revision = this.#state.revision;
    for (const [key, entries] of Object.entries(this.#state.targets)) {
      if (!this.#target(key)?.allowed) continue;
      for (const [city, rules] of Object.entries(entries)) {
        const rule = rules[kind],
          id = deliveryKey(key, city, kind, day);
        const previous = this.#state.history[id];
        if (!rule.enabled || (previous && previous.state !== 'textSent')) continue;
        const lookup = city + '/' + rule.mode;
        if (!jobs.has(lookup)) jobs.set(lookup, { city, kind, mode: rule.mode, targets: [] });
        const eligible = this.core.weatherTargetGuard(key);
        jobs.get(lookup).targets.push({
          id,
          key,
          rule,
          active: () => this.#ready() && eligible() && this.#state.revision === revision,
        });
      }
    }
    for (const query of jobs.values()) {
      if (!query.targets.some((t) => t.active())) continue;
      if (this.now() >= job.deadline) break;
      this.#health.checkedAt = this.now();
      let scene, image;
      try {
        scene = await this.worker.fetch({ city: query.city, kind, mode: query.mode, runAt: job.run });
        this.#health.code = 'OK';
        if (!withinBatch(scene, job, this.now()) || !scene.caption) continue;
        query.targets = query.targets.filter((t) => t.active() && scene.matches.includes(t.rule.minimum));
        if (!query.targets.length) continue;
        image = await this.worker.render(scene);
      } catch {
        this.#health.code = 'GLOW_UNAVAILABLE';
        continue;
      }
      const edition = sha(
        JSON.stringify([scene.caption, scene.mode, scene.update, scene.rows, scene[scene.mode]]),
      );
      for (const t of query.targets) {
        const authorize = () => t.active() && withinBatch(scene, job, this.now());
        if (!authorize()) continue;
        const previous = this.#state.history[t.id];
        if (previous && previous.edition !== edition) continue;
        const common = {
          targetKey: t.key,
          authorize,
          deliveryDeadline: job.deadline,
        };
        if (!previous && !(await this.#send(t.id, edition, 'text', { ...common, text: scene.caption })))
          continue;
        if (authorize()) await this.#send(t.id, edition, 'image', { ...common, image });
      }
    }
  }
  async #send(id, edition, part, request) {
    // Reserve before handing off. A crash or an ambiguous QQ acknowledgement
    // must never replay a submitted part, even after the core ledger rotates.
    const first = part === 'text',
      at = this.now();
    await this.#update((s) => {
      for (const [key, h] of Object.entries(s.history)) if (h.at < at - 3 * 86400000) delete s.history[key];
      s.history[id] = { at, edition, state: part + 'Claim' };
    });
    let result,
      waits = 0;
    // A rate limit is a pre-submission rejection. Keep the same edition and
    // idempotency key while waiting for the existing rolling QQ quota.
    do {
      result = await this.core.notifyWeatherAlert({ ...request, idempotencyKey: 'glow:' + id + ':' + part });
      if (
        !['RATE_LIMIT_MINUTE', 'RATE_LIMIT_TARGET'].includes(result.code) ||
        !request.authorize() ||
        this.now() + 61000 >= request.deliveryDeadline ||
        waits++ >= 4
      )
        break;
      await this.wait(61000, undefined, { signal: this.#abort.signal }).catch(() => {});
    } while (request.authorize());
    const sent = result.code === 'SENT';
    await this.#update((s) => {
      const entry = s.history[id];
      if (sent) entry.state = first ? 'textSent' : 'sent';
      else if (retryable.has(result.code)) {
        if (first) delete s.history[id];
        else entry.state = 'textSent';
      } else entry.state = 'failed';
    });
    this.#health.code = sent ? 'OK' : result.code;
    if (sent && !first) this.#health.sentAt = this.now();
    return sent;
  }
}
