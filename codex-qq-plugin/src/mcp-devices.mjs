import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from './storage.mjs';

const namePattern = /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u;
const digestPattern = /^[0-9a-f]{64}$/;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = token => createHash('sha256').update(token).digest('hex');
const normalize = name => name.normalize('NFKC').trim();
const failure = code => ({ok: false, code});

export class McpDevices {
  constructor(home) {
    this.directory = path.join(home, '.private');
    this.pending = Promise.resolve();
  }
  load() {
    this.loading ??= this.readRegistry().catch(error => { this.loading = null; throw error; });
    return this.loading;
  }
  async readRegistry() {
    const owner = JSON.parse(await readFile(path.join(this.directory, 'mcp-owner.json'), 'utf8'));
    if (!namePattern.test(owner.name) || !digestPattern.test(owner.hash)) throw Error('INVALID_OWNER');
    let rows;
    try {
      rows = JSON.parse(await readFile(path.join(this.directory, 'mcp-devices.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      rows = [];
    }
    if (!Array.isArray(rows) || rows.some(row => !idPattern.test(row.id) || !namePattern.test(row.name) ||
        !(row.revokedAt ? row.hash === null : digestPattern.test(row.hash)))) throw Error('INVALID_DEVICES');
    this.owner = {id: 'owner', name: owner.name, hash: owner.hash, createdAt: owner.createdAt};
    this.rows = rows;
  }
  async list() {
    await this.load();
    return {ok: true, devices: [this.owner, ...this.rows].map(({id,name,createdAt,revokedAt}) => ({
      id, name, createdAt, revokedAt: revokedAt ?? null, administrator: id === 'owner'
    }))};
  }
  async authorized(header) {
    if (typeof header !== 'string' || !/^Bearer qqm_[A-Za-z0-9_-]{43}$/.test(header)) return false;
    await this.load();
    const supplied = Buffer.from(digest(header.slice(7)), 'hex');
    return [this.owner,...this.rows].some(row => !row.revokedAt && timingSafeEqual(supplied,Buffer.from(row.hash,'hex')));
  }
  change(operation) {
    const next = this.pending.then(async () => {
      await this.load();
      return operation();
    });
    this.pending = next.catch(() => {});
    return next;
  }
  async save(rows) {
    await atomicJson(path.join(this.directory, 'mcp-devices.json'),rows);
    this.rows = rows;
  }
  issue(name) {
    return this.change(async () => {
      if (typeof name !== 'string' || !namePattern.test(normalize(name))) return failure('INVALID_DEVICE_NAME');
      name = normalize(name);
      if ([this.owner,...this.rows].some(row => !row.revokedAt && row.name.toUpperCase() === name.toUpperCase())) {
        return failure('DEVICE_NAME_IN_USE');
      }
      const token = 'qqm_' + randomBytes(32).toString('base64url');
      const id = randomUUID();
      await this.save([...this.rows,{id, name, hash: digest(token), createdAt: new Date().toISOString(), revokedAt: null}]);
      return {ok: true, id, token};
    });
  }
  revoke(id) {
    return this.change(async () => {
      if (id === 'owner') return failure('ADMIN_DEVICE_PROTECTED');
      if (!this.rows.some(row => row.id === id)) return failure('UNKNOWN_DEVICE');
      const now = new Date().toISOString();
      await this.save(this.rows.map(row => row.id === id && !row.revokedAt ? {...row,hash:null,revokedAt:now} : row));
      return {ok: true};
    });
  }
}
