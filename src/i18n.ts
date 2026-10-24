import type { Source } from './forecast/series';
import type { Intensity, Verdict } from './forecast/verdict';

export type Lang = 'en' | 'nb';
export const lang: Lang = /^(nb|nn|no)\b/i.test(globalThis.navigator?.language ?? '') ? 'nb' : 'en';
const locale = lang === 'nb' ? 'nb-NO' : 'en-GB';

const clockFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
export const clock = (ms: number) => clockFormat.format(ms);
export const num = (v: number, digits = 1) =>
  v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const mm = (v: number) => num(v, v > 0 && v < 0.1 ? 2 : 1);

export type Reliability = 'good' | 'mixed' | 'poor';
export type Tone = 'dry' | 'wait' | 'wet' | 'unknown';

const en = {
  locating: 'Finding your location…',
  loading: 'Loading radar…',
  radarAge: (min: number) => (min <= 1 ? 'Radar just now' : `Radar ${min} min ago`),
  radarError: 'Radar unavailable, retrying…',
  offline: 'Offline',
  checking: 'Checking the radar…',
  locate: 'Use my location',
  setStore: 'Set store',
  play: 'Play',
  pause: 'Pause',
  walk: 'Walk',
  minutes: 'min',
  now: 'now',
  dryBelow: 'Dry below',
  rateUnit: 'mm/h',
  chartLabel: 'Rain at your location, the past hour and the next',
  scrubberLabel: 'Time',
  tapHome: 'Tap the map to set your location',
  tapStore: 'Tap the map where the store is',
  removeStore: 'Remove store',
  cancel: 'Cancel',
  noLocation: "Couldn't get your location. Tap the map to set it.",
  dry: 'dry',
  snow: 'snow',
  inMin: (m: number) => `in ${m} min`,
  minAgo: (m: number) => `${m} min ago`,
  source: { met: 'Forecast: MET Norway nowcast', radar: 'Forecast: radar extrapolation', model: 'Forecast: Open-Meteo weather model (no radar here)' } satisfies Record<Source, string>,
  reliability: (r: Reliability) => `Radar forecast reliability now: ${{ good: 'good', mixed: 'mixed', poor: 'poor' }[r]}`,
  credits: 'Radar: RainViewer · Nowcast: MET Norway (CC BY 4.0)',
  verdict(v: Verdict, nowMs: number, walk: number): { title: string; detail: string; tone: Tone } {
    const back = clock(nowMs + walk * 60_000);
    const caution = 'caution' in v && v.caution ? ' Showers are close by, keep an eye on the map.' : '';
    switch (v.kind) {
      case 'dry':
        return v.dryMinutes > 60
          ? { title: 'Dry for the next hour', detail: `Go now, back by ${back}.${caution}`, tone: 'dry' }
          : { title: `Dry for ${v.dryMinutes} min`, detail: `Go now and you're back by ${back}, before the rain.${caution}`, tone: 'dry' };
      case 'drizzle':
        return { title: 'Just a few drops', detail: `About ${mm(v.walkMm)} mm on a ${walk}-min walk. Go now.${caution}`, tone: 'dry' };
      case 'wait':
        return {
          title: `Wait until ${clock(nowMs + v.leaveIn * 60_000)}`,
          detail: (v.dryMinutes > 60 - v.leaveIn ? 'Then dry for the rest of the hour.' : `Then about ${v.dryMinutes} min without rain.`) + caution,
          tone: 'wait',
        };
      case 'wet': {
        const names: Record<Intensity, string> = { drizzle: 'Drizzle', light: 'Light rain', moderate: 'Rain', heavy: 'Heavy rain' };
        const when = v.leaveIn === 0 ? 'now' : `at ${clock(nowMs + v.leaveIn * 60_000)}`;
        return {
          title: `${v.snow ? 'Snow' : names[v.intensity]} all hour`,
          detail: `About ${mm(v.totalMm)} mm in the next hour. Least wet: leave ${when}, about ${mm(v.walkMm)} mm on your walk.`,
          tone: 'wet',
        };
      }
      case 'unknown':
        return { title: 'No radar here', detail: "This spot is outside radar coverage, so there's no walk forecast.", tone: 'unknown' };
    }
  },
};

const nb: typeof en = {
  locating: 'Finner posisjonen din…',
  loading: 'Laster radar…',
  radarAge: (min) => (min <= 1 ? 'Radar akkurat nå' : `Radar for ${min} min siden`),
  radarError: 'Radar utilgjengelig, prøver igjen…',
  offline: 'Frakoblet',
  checking: 'Sjekker radaren…',
  locate: 'Bruk min posisjon',
  setStore: 'Velg butikk',
  play: 'Spill av',
  pause: 'Pause',
  walk: 'Tur',
  minutes: 'min',
  now: 'nå',
  dryBelow: 'Opphold under',
  rateUnit: 'mm/t',
  chartLabel: 'Nedbør der du er, siste og neste time',
  scrubberLabel: 'Tidspunkt',
  tapHome: 'Trykk på kartet for å velge posisjonen din',
  tapStore: 'Trykk på kartet der butikken er',
  removeStore: 'Fjern butikken',
  cancel: 'Avbryt',
  noLocation: 'Fant ikke posisjonen din. Trykk på kartet for å velge den.',
  dry: 'opphold',
  snow: 'snø',
  inMin: (m) => `om ${m} min`,
  minAgo: (m) => `for ${m} min siden`,
  source: { met: 'Prognose: Meteorologisk institutt (nowcast)', radar: 'Prognose: radarekstrapolering', model: 'Prognose: Open-Meteo værmodell (ingen radar her)' },
  reliability: (r) => `Treffsikkerhet for radarprognosen nå: ${{ good: 'god', mixed: 'middels', poor: 'svak' }[r]}`,
  credits: 'Radar: RainViewer · Nowcast: Meteorologisk institutt (CC BY 4.0)',
  verdict(v, nowMs, walk) {
    const back = clock(nowMs + walk * 60_000);
    const caution = 'caution' in v && v.caution ? ' Byger i nærheten, følg med på kartet.' : '';
    switch (v.kind) {
      case 'dry':
        return v.dryMinutes > 60
          ? { title: 'Opphold neste time', detail: `Gå nå, tilbake innen ${back}.${caution}`, tone: 'dry' }
          : { title: `Opphold i ${v.dryMinutes} min`, detail: `Gå nå, så er du tilbake innen ${back}, før det regner.${caution}`, tone: 'dry' };
      case 'drizzle':
        return { title: 'Bare noen få dråper', detail: `Rundt ${mm(v.walkMm)} mm på en tur på ${walk} min. Gå nå.${caution}`, tone: 'dry' };
      case 'wait':
        return {
          title: `Vent til ${clock(nowMs + v.leaveIn * 60_000)}`,
          detail: (v.dryMinutes > 60 - v.leaveIn ? 'Deretter opphold resten av timen.' : `Deretter rundt ${v.dryMinutes} min uten nedbør.`) + caution,
          tone: 'wait',
        };
      case 'wet': {
        const names: Record<Intensity, string> = { drizzle: 'Duskregn', light: 'Lett regn', moderate: 'Regn', heavy: 'Kraftig regn' };
        const when = v.leaveIn === 0 ? 'nå' : `kl. ${clock(nowMs + v.leaveIn * 60_000)}`;
        return {
          title: `${v.snow ? 'Snø' : names[v.intensity]} hele timen`,
          detail: `Rundt ${mm(v.totalMm)} mm neste time. Minst vått: gå ${when}, rundt ${mm(v.walkMm)} mm på turen.`,
          tone: 'wet',
        };
      }
      case 'unknown':
        return { title: 'Ingen radar her', detail: 'Dette stedet er utenfor radardekning, så vi kan ikke si noe om turen.', tone: 'unknown' };
    }
  },
};

export const t = lang === 'nb' ? nb : en;
