// Administrator display preference only. Never reorder the delivery or permission lists.
import {createHash} from 'node:crypto';
import {mkdir, readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {atomicJson} from './storage.mjs';

const key = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const valid = keys => Array.isArray(keys) && keys.length <= 10040 &&
  keys.every(key) && new Set(keys).size === keys.length;
const revision = groups => createHash('sha256').update(JSON.stringify(groups.map(g=>g.groupKey))).digest('hex');

export class GroupOrder {
  #file;
  #rank = new Map();
  #available = true;

  constructor(home) {
    this.#file = join(home, '.private', 'group-order.json');
  }

  async init() {
    try {
      const data = JSON.parse(await readFile(this.#file, 'utf8'));
      if (data.version !== 1 || !valid(data.keys)) throw Error('INVALID_GROUP_ORDER');
      this.#rank = new Map(data.keys.map((k,i)=>[k,i]));
    } catch (err) {
      // A broken UI preference must not stop QQ or silently overwrite the old file.
      if (err.code !== 'ENOENT') this.#available = false;
    }
  }

  #ordered(rows) {
    const rank = row => row.groupKey ? this.#rank.get(row.groupKey) ?? this.#rank.size : -1;
    return [...rows].sort((a,b)=>rank(a)-rank(b));
  }

  connections(view) {
    const groups = this.#ordered(view.groups);
    return {...view, groups, orderRevision:this.#available ? revision(groups) : null};
  }

  subscriptions(view) {
    return Array.isArray(view.targets) ? {...view,targets:this.#ordered(view.targets)} : view;
  }

  // Called under the console's configuration lock. Send only opaque group keys.
  async save(input, view) {
    const invalid = {ok:false, code:'INVALID_INPUT'};
    if (!this.#available) return {ok:false,code:'GROUP_ORDER_UNAVAILABLE'};
    if (Object.keys(input).length !== 2 || !valid(input.keys) || !key(input.revision)) return invalid;
    const current = this.connections(view);
    if (current.orderRevision !== input.revision) return {ok:false, code:'GROUP_ORDER_CHANGED'};
    const visible = new Set(current.groups.map(g=>g.groupKey));
    if (input.keys.length !== visible.size || !input.keys.every(k=>visible.has(k))) return invalid;

    // Keep temporarily offline discoveries in their previous slots. Bound old,
    // no longer visible keys to the size of one additional QQ directory.
    let i = 0;
    const keys = [];
    let hidden = 0;
    for (const k of this.#rank.keys()) {
      if (visible.has(k)) keys.push(input.keys[i++]);
      else if (hidden++ < 5020) keys.push(k);
    }
    keys.push(...input.keys.slice(i));
    try {
      await mkdir(dirname(this.#file), {recursive:true,mode:0o700});
      await atomicJson(this.#file, {version:1,keys});
    } catch {
      return {ok:false,code:'GROUP_ORDER_UNAVAILABLE'};
    }
    this.#rank = new Map(keys.map((k,i)=>[k,i]));
    return {ok:true,code:'GROUP_ORDER_SAVED'};
  }
}
