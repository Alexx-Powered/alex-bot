// Fixed China Standard Time dispatch. An issue date and its forecast date
// differ for the evening run, including at month/year boundaries.
const minute = 60000,
  day = 86400000,
  offset = 8 * 3600000;
export const localDay = (ms) => new Date(ms + offset).toISOString().slice(0, 10);
export const bulletinTimes = Object.freeze({ 晚霞: 11, 朝霞: 18 });

export function bulletinFor(kind, now) {
  const start = Math.floor((now + offset) / day) * day - offset;
  const run = start + bulletinTimes[kind] * 3600000;
  return { kind, run, day: localDay(start + (kind === '朝霞' ? day : 0)), deadline: run + 5 * minute };
}

export function dueBulletin(now) {
  for (const kind of Object.keys(bulletinTimes)) {
    const job = bulletinFor(kind, now);
    if (now >= job.run && now < job.run + minute) return job;
  }
  return null;
}

export function untilNextBulletin(now) {
  const times = Object.keys(bulletinTimes).map((kind) => bulletinFor(kind, now).run);
  return Math.min(...times.map((t) => (t > now ? t : t + day) - now));
}
