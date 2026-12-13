// The only proactive glow bulletin is the same-day sunset at 11:00 China Standard Time.
const minute = 60000;
const day = 24 * 60 * minute;
const offset = 8 * 60 * minute;
export const localDay = (ms) => new Date(ms + offset).toISOString().slice(0, 10);
export const sunsetKind = '晚霞';

export function sunsetBulletin(now) {
  const midnight = Math.floor((now + offset) / day) * day - offset;
  const run = midnight + 11 * 60 * minute;
  return { kind: sunsetKind, run, day: localDay(now), deadline: run + 5 * minute };
}

export function dueBulletin(now) {
  const job = sunsetBulletin(now);
  return now >= job.run && now < job.run + minute ? job : null;
}

export function untilNextBulletin(now) {
  const { run } = sunsetBulletin(now);
  return (run > now ? run : run + day) - now;
}
