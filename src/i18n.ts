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
  location: 'Set your location',
  setStore: 'Set store',
  buses: 'Live buses',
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
  noLocation: "Couldn't get your location. Search for it or pick it on the map.",
  searchPlace: 'Search address or stop',
  useGps: 'Use GPS',
  pickOnMap: 'Pick on map',
  rightClickTip: 'Tip: right-click the map to put your location there.',
  noMatches: 'No matches',
  searchError: 'Search unavailable right now',
  dry: 'dry',
  snow: 'snow',
  inMin: (m: number) => `in ${m} min`,
  minAgo: (m: number) => `${m} min ago`,
  source: { met: 'Forecast: MET Norway nowcast', radar: 'Forecast: radar extrapolation', model: 'Forecast: Open-Meteo weather model (no radar here)' } satisfies Record<Source, string>,
  reliability: (r: Reliability) => `Radar forecast reliability now: ${{ good: 'good', mixed: 'mixed', poor: 'poor' }[r]}`,
  credits: 'Radar: RainViewer · Nowcast: MET Norway (CC BY 4.0)',
  busTitle: 'Buses',
  busFrom: 'from',
  busWhere: 'Where are you going?',
  busPickHint: "Pick where you're going to see only those buses.",
  busFiltered: 'Blue buses stop here on the way; grey ones go the same way but have passed, or start later.',
  busFindingStops: 'Finding bus stops…',
  busNoStops: 'No bus stops within 1 km',
  busNoDepartures: 'No departures from this stop in the next 12 hours.',
  busLoading: 'Loading buses…',
  busError: 'Bus data unavailable, retrying…',
  busZoomIn: 'Zoom in to see buses',
  busAll: (n: number) => (n === 1 ? '1 bus on the map' : `${n} buses on the map`),
  busMine: (n: number) =>
    n === 0 ? 'None of your buses are on the road yet' : n === 1 ? '1 of your buses is on its way' : `${n} of your buses are on their way`,
  busEta: (m: number) => (m === 0 ? 'now' : `${m} min`),
  busNext: (mins: number[]) => (mins.length ? `${mins.map((m) => (m === 0 ? 'now' : m)).join(' · ')}${mins.at(-1) ? ' min' : ''}` : ''),
  busDelay: (s: number) => {
    const m = Math.round(s / 60);
    return m === 0 ? 'On time' : m > 0 ? `${m} min late` : `${-m} min early`;
  },
  platform: (q: string) => `Platform ${q}`,
  busCredit: 'Live data: Entur',
  yourBuses: 'Your buses',
  noPickedDepartures: 'No departures for your picks in the next 90 min',
  arrives: (time: string) => `arr. ${time}`,
  live: 'On the road, live position',
  addFavorite: 'Favorite',
  addFavoriteLabel: 'Add a favorite place to go',
  favSearch: 'Where to? Search for a stop',
  favFromNote: (stop: string) => `When GPS is off it starts from ${stop}. To change that, pick another stop above first.`,
  favNeedStop: 'Set your location near your usual stop first.',
  favFromGps: (stop: string) => `From ${stop}, the nearest stop with a direct bus.`,
  favFromSaved: (stop: string) => `From ${stop}, your saved stop (GPS is off).`,
  favFromChosen: (stop: string) => `From ${stop}.`,
  favRemove: 'Remove favorite',
  favNoDirect: (to: string) => `No direct bus to ${to} in the next 90 min`,
  savedStop: (stop: string) => `${stop} (saved)`,
  tripBack: 'Back to buses',
  tripLoading: 'Loading route…',
  tripError: 'Route unavailable, retrying…',
  tripLive: (delay: string) => `Live · ${delay}`,
  tripNotStarted: (stop: string, time: string) => `Not on the road yet · leaves ${stop} at ${time}`,
  tripNoPosition: 'No live position right now',
  tripDone: 'Arrived',
  yourStop: 'your stop',
  yourDestination: 'your destination',
  cancelled: 'cancelled',
  plannedExpected: (planned: string, expected: string) => `Planned ${planned}, expected ${expected}`,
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
  location: 'Velg posisjon',
  setStore: 'Velg butikk',
  buses: 'Busser i sanntid',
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
  noLocation: 'Fant ikke posisjonen din. Søk etter den eller velg den på kartet.',
  searchPlace: 'Søk etter adresse eller holdeplass',
  useGps: 'Bruk GPS',
  pickOnMap: 'Velg på kartet',
  rightClickTip: 'Tips: høyreklikk på kartet for å flytte posisjonen dit.',
  noMatches: 'Ingen treff',
  searchError: 'Søket er utilgjengelig akkurat nå',
  dry: 'opphold',
  snow: 'snø',
  inMin: (m) => `om ${m} min`,
  minAgo: (m) => `for ${m} min siden`,
  source: { met: 'Prognose: Meteorologisk institutt (nowcast)', radar: 'Prognose: radarekstrapolering', model: 'Prognose: Open-Meteo værmodell (ingen radar her)' },
  reliability: (r) => `Treffsikkerhet for radarprognosen nå: ${{ good: 'god', mixed: 'middels', poor: 'svak' }[r]}`,
  credits: 'Radar: RainViewer · Nowcast: Meteorologisk institutt (CC BY 4.0)',
  busTitle: 'Buss',
  busFrom: 'fra',
  busWhere: 'Hvor skal du?',
  busPickHint: 'Velg hvor du skal, så vises bare de bussene.',
  busFiltered: 'Blå busser stopper her på vei dit; grå går samme vei, men har passert eller går senere.',
  busFindingStops: 'Finner holdeplasser…',
  busNoStops: 'Ingen holdeplasser innen 1 km',
  busNoDepartures: 'Ingen avganger herfra de neste 12 timene.',
  busLoading: 'Laster busser…',
  busError: 'Bussdata utilgjengelig, prøver igjen…',
  busZoomIn: 'Zoom inn for å se busser',
  busAll: (n) => `${n} ${n === 1 ? 'buss' : 'busser'} på kartet`,
  busMine: (n) =>
    n === 0 ? 'Ingen av bussene dine er på vei ennå' : n === 1 ? '1 av bussene dine er på vei' : `${n} av bussene dine er på vei`,
  busEta: (m) => (m === 0 ? 'nå' : `${m} min`),
  busNext: (mins) => (mins.length ? `${mins.map((m) => (m === 0 ? 'nå' : m)).join(' · ')}${mins.at(-1) ? ' min' : ''}` : ''),
  busDelay: (s) => {
    const m = Math.round(s / 60);
    return m === 0 ? 'I rute' : m > 0 ? `${m} min forsinket` : `${-m} min før tiden`;
  },
  platform: (q) => `Plattform ${q}`,
  busCredit: 'Sanntidsdata: Entur',
  yourBuses: 'Dine busser',
  noPickedDepartures: 'Ingen avganger for valgene dine de neste 90 minuttene',
  arrives: (time) => `fram ${time}`,
  live: 'På veien, sanntidsposisjon',
  addFavorite: 'Favoritt',
  addFavoriteLabel: 'Legg til et favorittsted',
  favSearch: 'Hvor skal du? Søk etter holdeplass',
  favFromNote: (stop) => `Når GPS er av, starter den fra ${stop}. Velg en annen holdeplass over først for å endre det.`,
  favNeedStop: 'Velg posisjonen din nær den vanlige holdeplassen din først.',
  favFromGps: (stop) => `Fra ${stop}, nærmeste holdeplass med direktebuss.`,
  favFromSaved: (stop) => `Fra ${stop}, den lagrede holdeplassen din (GPS er av).`,
  favFromChosen: (stop) => `Fra ${stop}.`,
  favRemove: 'Fjern favoritt',
  favNoDirect: (to) => `Ingen direktebuss til ${to} de neste 90 minuttene`,
  savedStop: (stop) => `${stop} (lagret)`,
  tripBack: 'Tilbake til bussene',
  tripLoading: 'Laster rute…',
  tripError: 'Ruten er utilgjengelig, prøver igjen…',
  tripLive: (delay) => `Sanntid · ${delay}`,
  tripNotStarted: (stop, time) => `Ikke på veien ennå · går fra ${stop} kl. ${time}`,
  tripNoPosition: 'Ingen sanntidsposisjon akkurat nå',
  tripDone: 'Framme',
  yourStop: 'din holdeplass',
  yourDestination: 'ditt mål',
  cancelled: 'innstilt',
  plannedExpected: (planned, expected) => `Planlagt ${planned}, forventet ${expected}`,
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
