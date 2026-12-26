import {createHash} from 'node:crypto';
import {validatePlace} from './locations.mjs';

export const defaultMorningTime='07:30';
const validLocation=q=>typeof q==='string'&&q.trim()===q&&q.length<=60&&!/[\p{Cc}\p{Cs}]/u.test(q);
export function validMorningLocations({location,secondLocation}){
  return validLocation(location) && (secondLocation===undefined ||
    (validLocation(secondLocation)&&(!secondLocation||!!location)));
}
function distinct(a,b){
  return a.id!==b.id && (a.latitude!==b.latitude||a.longitude!==b.longitude);
}
export function validSavedLocations(value){
  if(!validMorningLocations(value)||!!value.secondLocation!==(value.secondPlace!==undefined))return false;
  if(!value.location)return value.place===null;
  try {
    const first=validatePlace(value.place);
    return !value.secondLocation||distinct(first,validatePlace(value.secondPlace));
  } catch {return false;}
}
// Resolve both before saving either. A blank second field removes a previously saved point.
export async function resolveMorningLocations(locations,{location,secondLocation},previous){
  if(!location)return {location:'',place:null};
  async function resolve(query){
    if(previous?.location===query)return previous.place;
    if(previous?.secondLocation===query)return previous.secondPlace;
    return validatePlace(await locations.resolve(query,{preferBest:true}));
  }
  const place=await resolve(location);
  if(!secondLocation)return {location,place};
  const secondPlace=await resolve(secondLocation);
  if(!distinct(place,secondPlace))throw Object.assign(Error('LOCATION_DUPLICATE'),{code:'LOCATION_DUPLICATE'});
  return {location,place,secondLocation,secondPlace};
}
export function morningNames({place,secondPlace}){
  return [place,secondPlace].filter(Boolean).map(p=>p.name).join('、');
}
export function validMorningInput(value) {
  return value && typeof value.time==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.time) &&
    validMorningLocations(value);
}
export function validMorningSchedule(value) {
  return validMorningInput(value) && validSavedLocations(value);
}
export function morningScheduleKey(schedule) {
  if (!schedule || (schedule.time===defaultMorningTime && !schedule.place)) return null;
  const p=schedule.place,q=schedule.secondPlace;
  const key=[schedule.time,p?.id,p?.latitude,p?.longitude,p?.name];
  if(q)key.push(q.id,q.latitude,q.longitude,q.name);
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}
