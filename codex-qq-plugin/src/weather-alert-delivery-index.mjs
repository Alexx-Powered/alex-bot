// An entry is usable only after a send, or while sending may already have occurred.
const protectedStates = new Set(['claimed', 'sent', 'uncertain', 'unknown', 'pending', 'covered']);
export function protectsDelivery(row) {
  return protectedStates.has(row.state);
}

function sameForecast(previous, incoming, anchorLow) {
  if (previous.stage !== incoming.stage) return false;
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
      if (prior.station === event.station || (prior.stage !== event.stage &&
          (covers(prior.station, code) || covers(prior.station, event.station.slice(0, 6))))) break;
    }
    return later;
  }

  plan(target, alert) {
    const event = alert.deliveryEvent;
    if (!event) return {matches: alert.matches};
    const matches = [], ends = {}, lows = {};
    for (const match of alert.matches) {
      const code = match.area.code;
      const scope = match.deliveryScope ? code + '/' + match.deliveryScope : code;
      const covered = this.#coveredBy(target, scope, code, event);
      if (!covered) matches.push(match);
      ends[scope] = covered ? covered.ends[scope] : event.until;
      if (event.low) lows[scope] = covered?.lows?.[scope] ?? covered?.event.low ?? event.low;
    }
    const observation = {target, event, ends};
    if (event.low) observation.lows = lows;
    return {matches, observation};
  }
}
