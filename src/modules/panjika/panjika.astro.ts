import { AstroTime, Body, EclipticGeoMoon, MoonPhase, Observer, Search, SearchMoonPhase, SearchRiseSet } from 'astronomy-engine';
import { addDays, zonedInstant } from '../../common/time/dates.js';
import type { SpecialDay } from '../../common/vedic/names.js';

export interface Location {
  latitude: number;
  longitude: number;
  timezone: string;
}

export interface Span {
  number: number;
  endsAt: string | null;
}

/** One day of the panjika, computed for a place. Festival dates are separate (admin data). */
export interface PanjikaComputed {
  date: string;
  sunrise: string | null;
  sunset: string | null;
  moonrise: string | null;
  moonset: string | null;
  /** Tithi prevailing at sunrise, 1..30 (15 = Purnima, 30 = Amavasya). */
  tithi: number;
  tithiEndsAt: string | null;
  /** Every tithi from this sunrise to the next (more than one when a tithi is kshaya). */
  tithis: Span[];
  paksha: 'shukla' | 'krishna';
  /** Nakshatra prevailing at sunrise, 1..27. */
  nakshatra: number;
  nakshatraEndsAt: string | null;
  nakshatras: Span[];
  rahuKaalStart: string | null;
  rahuKaalEnd: string | null;
  special: SpecialDay[];
}

const DAY = 86_400_000;
const NAKSHATRA_ARC = 360 / 27;
const norm = (deg: number) => ((deg % 360) + 360) % 360;

/** Lahiri (Chitrapaksha) ayanamsa in degrees, linear approximation (good to about an arcminute this century). */
export function lahiriAyanamsa(at: Date): number {
  const years = (at.getTime() - Date.UTC(2000, 0, 1, 12)) / (365.25 * DAY);
  return 23.853 + (years * 50.2788) / 3600;
}

export const siderealMoon = (at: Date) => norm(EclipticGeoMoon(at).lon - lahiriAyanamsa(at));
/** Moon–Sun elongation / 12°, 1..30. */
export const tithiAt = (at: Date) => Math.floor(MoonPhase(at) / 12) + 1;
export const nakshatraAt = (at: Date) => Math.floor(siderealMoon(at) / NAKSHATRA_ARC) + 1;

function tithiEnd(n: number, after: Date): Date | null {
  return SearchMoonPhase((n * 12) % 360, after, 3)?.date ?? null;
}

function nakshatraEnd(n: number, after: Date): Date | null {
  const boundary = norm(n * NAKSHATRA_ARC);
  // Signed distance past the boundary: negative inside the nakshatra, crossing zero as the Moon leaves it.
  const f = (t: AstroTime) => norm(siderealMoon(t.date) - boundary + 180) - 180;
  return Search(f, new AstroTime(after), new AstroTime(new Date(after.getTime() + 2 * DAY)))?.date ?? null;
}

function spans(first: number, from: Date, until: Date, endOf: (n: number, after: Date) => Date | null, count: number): Span[] {
  const out: Span[] = [];
  let n = first;
  let cursor = from;
  for (let i = 0; i < 3; i++) {
    const end = endOf(n, cursor);
    out.push({ number: n, endsAt: end?.toISOString() ?? null });
    if (!end || end >= until) break;
    n = (n % count) + 1;
    cursor = end;
  }
  return out;
}

/** Rahu kaal: the 1-based eighth of daytime per weekday (Sunday first). */
const RAHU_SEGMENT = [8, 2, 7, 5, 6, 4, 3];

export function rahuKaal(sunrise: Date, sunset: Date, weekday: number): { start: Date; end: Date } {
  const part = (sunset.getTime() - sunrise.getTime()) / 8;
  const start = sunrise.getTime() + (RAHU_SEGMENT[weekday] - 1) * part;
  return { start: new Date(start), end: new Date(start + part) };
}

/** Which special days a day carries, from the tithi at its sunrise, the previous sunrise's tithi and kshaya tithis. */
export function specialDays(tithi: number, previousTithi: number, between: Span[], nextSunrise: Date): SpecialDay[] {
  const out = new Set<SpecialDay>();
  const mark = (n: number) => {
    if (n === 11 || n === 26) out.add('ekadashi');
    if (n === 15) out.add('purnima');
    if (n === 30) out.add('amavasya');
  };
  // A tithi spanning two sunrises (vriddhi) counts on its first day only.
  if (tithi !== previousTithi) mark(tithi);
  // A tithi that starts and ends between two sunrises (kshaya) belongs to this day.
  for (const s of between.slice(1)) if (s.endsAt && new Date(s.endsAt) < nextSunrise) mark(s.number);
  return [...out];
}

const riseSet = (body: Body, observer: Observer, direction: 1 | -1, from: Date) => SearchRiseSet(body, observer, direction, from, 1.2)?.date ?? null;

/** Sunrise and sunset of one local date at a place; null on polar days without one. */
export function sunTimes(date: string, loc: Location): { sunrise: Date | null; sunset: Date | null } {
  const observer = new Observer(loc.latitude, loc.longitude, 0);
  const start = zonedInstant(date, '00:00', loc.timezone);
  const end = zonedInstant(addDays(date, 1), '00:00', loc.timezone);
  const within = (d: Date | null) => (d && d >= start && d < end ? d : null);
  const sunrise = within(riseSet(Body.Sun, observer, 1, start));
  return { sunrise, sunset: within(riseSet(Body.Sun, observer, -1, sunrise ?? start)) };
}

/** Compute one local date's panjika for a place. */
export function computeDay(date: string, loc: Location): PanjikaComputed {
  const observer = new Observer(loc.latitude, loc.longitude, 0);
  const midnight = (d: string) => zonedInstant(d, '00:00', loc.timezone);
  const start = midnight(date);
  const end = midnight(addDays(date, 1));
  const within = (d: Date | null) => (d && d >= start && d < end ? d : null);
  const find = (body: Body, direction: 1 | -1, from: Date) => riseSet(body, observer, direction, from);

  const { sunrise, sunset } = sunTimes(date, loc);
  // Polar days without a sunrise fall back to 06:00 local as the reference moment.
  const ref = sunrise ?? zonedInstant(date, '06:00', loc.timezone);
  const nextRef = find(Body.Sun, 1, end) ?? zonedInstant(addDays(date, 1), '06:00', loc.timezone);
  const prevRef = find(Body.Sun, 1, midnight(addDays(date, -1))) ?? zonedInstant(addDays(date, -1), '06:00', loc.timezone);

  const tithi = tithiAt(ref);
  const tithis = spans(tithi, ref, nextRef, tithiEnd, 30);
  const nakshatra = nakshatraAt(ref);
  const nakshatras = spans(nakshatra, ref, nextRef, nakshatraEnd, 27);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const rahu = sunrise && sunset ? rahuKaal(sunrise, sunset, weekday) : null;

  return {
    date,
    sunrise: sunrise?.toISOString() ?? null,
    sunset: sunset?.toISOString() ?? null,
    moonrise: within(find(Body.Moon, 1, start))?.toISOString() ?? null,
    moonset: within(find(Body.Moon, -1, start))?.toISOString() ?? null,
    tithi,
    tithiEndsAt: tithis[0].endsAt,
    tithis,
    paksha: tithi <= 15 ? 'shukla' : 'krishna',
    nakshatra,
    nakshatraEndsAt: nakshatras[0].endsAt,
    nakshatras,
    rahuKaalStart: rahu?.start.toISOString() ?? null,
    rahuKaalEnd: rahu?.end.toISOString() ?? null,
    special: specialDays(tithi, tithiAt(prevRef), tithis, nextRef),
  };
}
