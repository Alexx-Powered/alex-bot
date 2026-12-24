// An entry is usable only after a send, or while sending may already have occurred.
const protectedStates = new Set(['claimed', 'sent', 'uncertain', 'unknown', 'pending', 'covered']);
export function protectsDelivery(row) {
  return protectedStates.has(row.state);
}

export function cityForecast(match) {
  return match.cityOutlook || match.cityBatch || match.citySummary;
}

// A deadline belongs to the first announcement, never the most recent relay.
// The original validity ("until") stays intact for other consumers.
function deadline(event) {
  if (!event.wave) return event.until;
  return Math.min(event.until, event.stamp + event.wave.span, event.wave.end ?? Infinity);
}

export function sameWave(a, b) {
  const [first, last] = a.stamp <= b.stamp ? [a, b] : [b, a];
  const older = first.wave, newer = last.wave;
  if (!older && !newer) return true; // older tools and unrelated hazards
  if (last.stamp >= deadline(first) || last.stamp - first.stamp >= (newer?.span ?? Infinity)) return false;
  if (newer?.fresh && first.stamp < last.stamp) return false;
  if (!older || !newer) return !newer?.precise || last.until <= first.until;
  if (older.kind !== newer.kind) return false;
  if (older.end && newer.end) {
    if (newer.start >= older.end || older.start >= newer.end) return false;
    if (newer.precise && older.precise && newer.end - older.end >= older.tolerance) return false;
  }
  return true;
}

function stronger(source, incoming) {
  if (incoming.strength != null && (source.strength == null ||
      incoming.strength > source.strength + source.margin)) return true;
  for (const field of ['wind','rain','hourly']) {
    if (incoming[field] != null && (source[field] == null || incoming[field] > source[field])) return true;
  }
  return incoming.risks?.some(risk => !source.risks?.includes(risk)) ?? false;
}

function sameForecast(previous, incoming, anchorLow) {
  if (previous.stage !== incoming.stage || !sameWave(previous, incoming)) return false;
  if (previous.station === incoming.station) return previous.detail === incoming.detail;
  if (previous.relay !== incoming.relay) return false;
  if (!covers(previous.station, incoming.station.slice(0, 6)) &&
      !covers(incoming.station, previous.station.slice(0, 6)) &&
      !(previous.regional && incoming.regional)) return false;
  // Neighbouring districts can differ by one degree in the local minimum
  // during the same cold-air outbreak. Cooling amount and dates match exactly.
  if (!anchorLow || !incoming.low) return !anchorLow && !incoming.low;
  return anchorLow.every((v, i) => Math.abs(v - incoming.low[i]) <= 1);
}

function covers(station, code) {
  const district = station.slice(0, 6);
  return district === code || district === code.slice(0, 4) + '00' || district === code.slice(0, 2) + '0000';
}

export class WeatherAlertDeliveryIndex {
  #scopes = new Map();

  constructor(history) {
    for (const row of history) if (protectsDelivery(row) && row.observation) this.add(row.observation);
  }

  add(observation) {
    for (const code of Object.keys(observation.ends)) {
      const key = [observation.target, code, observation.event.family].join(':');
      if (!this.#scopes.has(key)) this.#scopes.set(key, []);
      const records = this.#scopes.get(key);
      let i = records.length;
      while (i && records[i-1].event.stamp > observation.event.stamp) i--;
      records.splice(i, 0, observation);
    }
  }

  #coveredBy(target, scope, code, event) {
    const records = this.#scopes.get([target, scope, event.family].join(':')) || [];
    let later;
    for (let i = records.length - 1; i >= 0; i--) {
      const row = records[i], prior = row.event;
      const alike = sameForecast(prior, event, row.lows?.[scope] ?? prior.low);
      if (prior.stamp > event.stamp) {
        later = prior.stamp < event.until && alike ? row : null;
        continue;
      }
      if (event.stamp < row.ends[scope] && alike) return row;
      // A new forecast by this station, or a change of level affecting the
      // subscribed place, ends the preceding episode. Sibling districts may
      // have independent live warnings of different levels.
      if (prior.wave?.fresh || prior.station === event.station || (prior.stage !== event.stage &&
          (covers(prior.station, code) || covers(prior.station, event.station.slice(0, 6))))) break;
    }
    return later;
  }

  // A city can be reported by its province, the city itself and several
  // districts. Compare only original notices that actually reached this
  // subscription (or may already have reached it), never a chain of relays.
  #cityCoverage(target, scope, event, incoming) {
    const records = this.#scopes.get([target, scope, event.family].join(':')) || [];
    const latest = new Map();
    const boundary = records.findLastIndex(r=>r.event.stamp<=event.stamp && r.event.wave?.fresh);
    let winner;
    for (let i = records.length - 1; i >= Math.max(boundary,0); i--) {
      const row = records[i], prior = row.event;
      if (prior.stamp >= incoming.limit) continue;
      if (prior.stamp < event.stamp - (event.wave?.span ?? 6 * 3600)) break;
      if (!latest.has(prior.station)) latest.set(prior.station, prior.stage);
      if (latest.get(prior.station) !== prior.stage) {
        latest.set(prior.station, null); // don't cross a cancellation or a stage change
        continue;
      }
      const source = row.city?.[scope];
      if (prior.station === event.station && prior.stamp <= event.stamp) {
        // Keep a reissue after an explicit lift, and a material change from
        // the same issuing office. Exact repeats were already handled above.
        if (prior.stage.startsWith('解除') || (prior.stage === event.stage &&
            (source || prior.detail !== event.detail || !sameWave(prior, event)))) return;
        continue;
      }
      if (!source || prior.station === event.station || source.kind !== incoming.kind ||
          !sameWave(prior, event) || event.stamp >= Math.min(row.ends[scope],source.limit) ||
          (incoming.end && source.end && (incoming.start >= source.end || source.start >= incoming.end)) ||
          source.rank < incoming.rank) continue;
      if ((source.partial || incoming.partial || source.rank >= 3) &&
          (source.rank !== incoming.rank || prior.station.slice(0,6).endsWith('0000') ||
           event.station.slice(0,6).endsWith('0000'))) continue;
      // A district lead already qualifies for a city supplement below.
      // Never mistake a provincial notice for that local coverage.
      if (incoming.citywide && !source.citywide && prior.station.slice(0,6).endsWith('0000')) continue;
      if (source.hours && incoming.hours && source.hours !== incoming.hours) continue;
      if (source.rank === incoming.rank && stronger(source, incoming)) continue;
      const low = row.lows?.[scope] ?? prior.low;
      if (source.kind === '寒潮' && event.low && low && Math.min(...event.low) < Math.min(...low) - 1) continue;
      const best = winner?.city[scope];
      if (!best || best.rank < source.rank || (best.rank === source.rank && source.summary && !best.summary)) winner = row;
    }
    return winner;
  }

  #mustSend(target, scope, alert) {
    const event = alert.deliveryEvent;
    if (!event.wave) return false;
    if (event.wave.fresh || event.wave.important || ['升级','降级'].includes(alert.change)) return true;
    // A source can drop an issuer between successful snapshots. Never infer a
    // cancellation, but a NEW bulletin after that gap deserves a fresh send.
    const records = this.#scopes.get([target, scope, event.family].join(':')) || [];
    for (let i = records.length - 1; i >= 0; i--) {
      const prior = records[i].event;
      if (prior.stamp <= event.stamp - event.wave.span) break;
      if (prior.stamp > event.stamp || prior.station !== event.station) continue;
      return prior.stage !== event.stage || (prior.stamp < event.stamp && alert.change === '新增') ||
        prior.detail !== event.detail || !sameWave(prior, event);
    }
    return false;
  }

  plan(target, alert) {
    const event = alert.deliveryEvent;
    if (!event) return {matches: alert.matches};
    const matches = [], ends = {}, lows = {}, city = {};
    const coveredCities = new Set();
    for (const match of alert.matches) {
      const code = match.area.code;
      const scope = match.deliveryScope ? code + '/' + match.deliveryScope : code;
      const outlook = cityForecast(match);
      const force = this.#mustSend(target, scope, alert);
      const peer = force || !outlook ? null : this.#cityCoverage(target, scope, event, outlook);
      const exact = force ? null : this.#coveredBy(target, scope, code, event);
      const covered = peer || exact;
      // One district lead may be followed by ONE city card. Its receipt
      // inherits the lead's deadline, even across separate polls/restarts.
      const previous = peer?.city[scope];
      const update = previous && !previous.summary && previous.rank === outlook.rank &&
        !peer.event.station.slice(0,6).endsWith('00') && peer.event.station.slice(0,6) !== alert.code &&
        match.relation !== '省级' && exact?.event.station !== event.station &&
        !alert.matches.some(m=>m.area.level==='district' && m.relation==='本地');
      if (!covered || update) {
        matches.push(update ? {...match,cityUpdate:true} : match);
        if (outlook) city[scope] = {...outlook,summary:Boolean(update || match.relation === '本地')};
      } else if (outlook) {
        coveredCities.add(code);
      }
      ends[scope] = covered ? Math.min(covered.ends[scope], deadline(event)) : deadline(event);
      if (event.low) lows[scope] = covered?.lows?.[scope] ?? covered?.event.low ?? event.low;
    }
    const observation = {target, event, ends};
    if (Object.keys(city).length) observation.city = city;
    if (event.low) observation.lows = lows;
    // The same provincial/city bulletin can also match a subscribed district.
    // Don't re-send it via that route, but always keep the district's own notice.
    const visible = matches.filter(m => m.area.level !== 'district' || m.deliveryScope ||
      !['省级','市级'].includes(m.relation) || !coveredCities.has(m.area.code.slice(0, 4) + '00'));
    return {matches:visible, observation};
  }
}
