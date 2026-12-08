# RainMan

**Live: https://carstenost.github.io/RainMan/**

Will it rain on my walk to the store? A one-screen web app: the rain radar of the last hour
moves smoothly into a forecast for the next hour, a minute-by-minute chart shows how much rain
falls at your spot and when, and a verdict says when to leave for a dry walk.

In Norway the bus button adds live buses to the map. It lists every line from your nearest stop,
each way; tick the ways you're going and the map shows the buses on those lines going that way,
the ones that will stop for you in blue with the minutes until each one leaves. A tick follows
the line and direction, so it carries over to other stops whatever the sign says there. Tap a
bus to see its trip: the route and every stop with the timetabled time and the delay
("16:45 +2"). Save favorite places to go for one-tap direct buses there; with GPS they start
from the nearest stop with a direct bus, without GPS from the stop saved with the favorite.
Built around AKT in Kristiansand, but it works for any operator that publishes positions to
Entur.

Set your location with GPS, by searching for an address or stop, by picking it on the map, or
by right-clicking the map on a computer.

It is fully static (GitHub Pages, no backend, no API keys). The forecast frames are computed in
your browser by extrapolating the motion of the latest radar images, the same idea behind
Windy's radar forecast. See [PLAN.md](PLAN.md) for the research and design.

## Data

| What | Source | Notes |
|---|---|---|
| Radar, past 2 h | [RainViewer](https://www.rainviewer.com/api.html) | Free for personal use, credit required |
| Point nowcast (Nordics) | [MET Norway](https://api.met.no/weatherapi/nowcast/2.0/documentation) | CC BY 4.0; low-volume direct browser use allowed |
| Fallback without radar | [Open-Meteo](https://open-meteo.com/) | Weather model, not radar |
| Live buses, stops, departures, place search | [Entur](https://developer.entur.org/) | Open data (NLOD), no key; Norway only |
| Basemap | [OpenFreeMap](https://openfreemap.org/) | OpenStreetMap data |

Your location is sent (rounded to ~100 m) to MET Norway or Open-Meteo directly from the browser;
RainViewer only sees which map tiles are requested. With buses on, Entur gets your location
(rounded to ~10 m) to find the nearest stops, plus the map area or the lines you picked.
Searches go to Entur with your area rounded to ~1 km. Preferences, including bus picks, stay
in `localStorage`.

## How it works

1. Every minute the app checks RainViewer for a new radar frame (every 10 min) and a Web Worker
   downloads a 2×2 block of tiles around you (~625 km across, ~0.6 km/px at 60°N).
2. Tile colours are decoded back to radar reflectivity (exact, from RainViewer's colour table),
   isolated clutter spikes are removed, and reflectivity is converted to mm/h.
3. Motion between consecutive frames is estimated by block-wise FFT cross-correlation
   (`src/nowcast/flow.ts`); the latest image is pushed along that field for any minute ahead
   (semi-Lagrangian advection, on the GPU for the map in `src/render/radarLayer.ts`).
4. The chart and verdict use MET Norway's nowcast where available (radar coverage in
   Norway, Sweden, Finland, Denmark), otherwise the radar extrapolation at your location.
   A reliability badge scores the extrapolation's 30-minute forecasts against what the radar
   later saw near you.

## Develop

```sh
npm install
npm run dev        # http://localhost:5173
npm test
npm run build      # type-check + production build in dist/
```

`.npmrc` sets `legacy-peer-deps` to work around an npm resolver crash on vitest's optional peers.

Backtest the extrapolation on real frames (Python reference in `research/nowcast_backtest/`):

```sh
python3 research/nowcast_backtest/fetch_frames.py /tmp/frames 59.91 10.75
RAINMAN_FRAMES=/tmp/frames npm test
```

## Deploy

Push to a GitHub repository with Pages set to "GitHub Actions" (Settings → Pages → Source).
`.github/workflows/pages.yml` tests, builds and deploys on every push to `main`. Asset paths are
relative, so any repository name works.
