# RainMan — plan

> **Status (24 Oct 2026):** M0–M5 are implemented and live at https://carstenost.github.io/RainMan/, deployed by GitHub Actions on every push to `main`.
> 38 unit tests pass, plus an opt-in backtest on real radar frames. M6 (proxy) is not started.
> Open decisions in §9 were taken as recommended: Nordic-first, strictly static, 15-min default walk.
>
> **Changed during implementation:**
> - **Motion estimator (§4.5):** plain FFT cross-correlation with three re-centring passes per block.
>   - A single pass under-estimates speed: 88% of the true shift on synthetic fields, 5–12% slower on real frames. Rain arriving earlier than forecast is the costly error here.
>   - Phase correlation looked unbiased on synthetic data but collapsed to ~0 motion on real frames over the UK and France, locking onto stationary radar artefacts.
>   - Checked on Oslo showers, UK and France rain, and Alberta snow.
> - **Clutter filter:** isolated spikes from ships, wind turbines and sea clutter are removed before anything else (`src/radar/qc.ts`).
> - **Map palette:** echoes below the dry threshold (≲ 13 dBZ) fade out.
> - **MapLibre 6 worker:** MapLibre finds its worker relative to its own module URL, which bundling breaks. The app sets it with `setWorkerUrl`.
> - **Background tabs:** the first load always happens. Polling only runs while the page is visible.

**Goal:** one screen that answers *"can I walk to the store in the next hour without getting wet?"*: a map where rain visibly moves from the last hour of radar into the next 60 minutes, a timeline you can scrub minute by minute, and a chart of how much rain falls at your spot and when.

**Bottom line (researched and tested 24 Oct 2026):**

- **Free data: yes, with one twist.** No free source hands out *forecast* radar frames for Norway any more. RainViewer dropped its nowcast on 1 Jan 2026, Windy's API has no radar layer, and MET Norway publishes its nowcast only as point data. Free *past* radar frames plus extrapolation in the browser still give you what Windy shows. Windy staff: *"The 'radar forecast' is just extrapolation of the observed movement."*
- **Fully static: yes.** Every source in the plan is keyless and sends `Access-Control-Allow-Origin: *`, so a GitHub Pages site can call it directly. No backend, no secrets.
- **Norway bonus:** MET Norway's Nowcast API gives a radar-based rain forecast in 5-minute steps about 2 h ahead for any point in Norway, Sweden, Finland and Denmark. It is the data behind Yr's "next 90 minutes" graph.

---

## 1. Data sources

| Source | Gives | Horizon / step | Coverage | Key | CORS | Role |
|---|---|---|---|---|---|---|
| **RainViewer** Weather Maps API | Radar mosaic tiles (PNG) | past 2 h, 10 min (13 frames) | Global, where radars exist | No | ✅ JSON + tiles | **Map backbone** |
| **MET Norway** Nowcast 2.0 | Point `precipitation_rate` (mm/h) | ~2 h, 5 min | NO, SE, FI, DK | No | ✅ | **Point timeline (Nordics)** |
| **Open-Meteo** `minutely_15` | Point precipitation per 15 min (weather model) | days, 15 min | Global | No | ✅ | Fallback only |
| Rainbow.ai | Real AI nowcast: point (1 min) + forecast tiles | 0–4 h | Global | Yes | ❌ | Optional upgrade (needs a proxy) |
| Windy API | No radar at any tier (data licensing) | – | – | Yes | – | Not usable |
| OpenWeather / Tomorrow.io / Apple WeatherKit | Minute-level point forecasts | ~1 h | Varies | Yes (WeatherKit also needs a paid Apple account and a server-signed JWT) | – | Secret key, so not static |
| MET radar API / THREDDS | Nordic radar images and 1 km NetCDF, 5 min | Past only | Nordics | No | – | No gridded nowcast. Possible high-res Nordic radar source later |
| Bright Sky (DWD) | Gridded radar incl. ~1 h forecast, 5 min | ~1 h | Germany only | No | ✅ | Example regional plug-in, not needed |

**Verified by calling the APIs:**

- **RainViewer:** `weather-maps.json` currently returns 13 past frames, `nowcast: []` and empty `satellite.infrared`. Zoom is limited to 7 or lower; z8 and up returns a "Zoom Level Not Supported" image. 512 px tiles work. The colour-scheme parameter is ignored (Universal Blue only). Terms: personal and educational use, with a link crediting RainViewer. The documented rate limit is 100 requests/min/IP. Tiles can be cached for 2 days and are CORS-readable, so the page can read their pixel values.
- **Exact decoding:** RainViewer's published colour table gives Universal Blue a unique colour for every value from −10 to 64 dBZ, with separate colours for snow. All pixels in unsmoothed real tiles matched the table, so radar reflectivity can be recovered exactly and converted to mm/h.
- **MET Nowcast:** a request for Oslo returned 23 steps (now to +110 min) of 5-min `precipitation_rate`, with `radar_coverage: "ok"`. Its terms say *"Low-volume websites … may use simple cross-origin Javascript requests … provided the site identifies itself."* The browser's `Origin` header covers that. Other conditions:
  - Heavy traffic requires a caching proxy.
  - CORS preflights are not supported.
  - Data is CC BY 4.0 and needs attribution.
  - The app's name may not include "Yr".
- **Open-Meteo:** works, but it's a weather model, not radar. It said 0.0 mm for Oslo while radar and MET showed light rain.
- **Rainbow.ai:** the free tier is 5,000 point requests plus 30,000 tiles per month. The token goes in the URL and responses carry no CORS headers, so it needs a small proxy (for example a Cloudflare Worker). The site would no longer be purely static.

## 2. Feasibility: forecasting the clouds in the browser

The page computes the forecast frames itself, the same way Windy's radar forecast and MET's nowcast do: estimate a motion field from the last two radar images and push the latest image along it.

The backtest in `research/nowcast_backtest/` used 13 real frames over a ~625 km box around Oslo on 24 Oct 2026, 11:40–13:40 UTC, with scattered showers moving at ~48 km/h. The score is the CSI for "rain ≥ 0.2 mm/h within ~1.8 km" (1 = perfect):

| Lead time | 10 min | 20 | 30 | 40 | 60 |
|---|---|---|---|---|---|
| Persistence (nothing moves) | 0.677 | 0.580 | 0.525 | 0.489 | 0.446 |
| **Local motion field** | **0.753** | **0.653** | **0.581** | **0.525** | 0.436 |

- **Skill:** the forecast beats persistence clearly out to ~40 min. At 60 min it is no better, because showers form and die within the hour; frontal rain holds longer. Windy and Yr share this limit, and the UI is designed around it (§4.8, §4.13).
- **Agreement with MET:** the extrapolated rain at Oslo matched MET's nowcast issued at the same time. Both showed light showers for the whole hour.
- **Speed:** estimating motion took ~160 ms in numpy for 1024×1024 px. That is fine in a Web Worker, run once per new frame (every 10 min).

**GitHub Pages fits:** it serves HTTPS (which geolocation requires), allows sites up to 1 GB with a 100 GB/month soft bandwidth limit, and is meant for non-commercial projects like this one.

## 3. Architecture

```
              GitHub Pages: static HTML/JS/CSS (no server, no keys)
                                    │
 Browser ───────────────────────────┼──────────────────────────────────────────
  main thread                       │  Web Worker
  MapLibre GL + OpenFreeMap         │  RainViewer tiles: 2×2 × 512 px @ zoom 6 per frame
  radar canvas layer  ◄─────────────┼─ decode PNG → dBZ → mm/h grid (1024², ~0.6 km/px)
  timeline scrubber   ── τ ────────►│  motion field (block matching, last 2 frames)
  chart + verdict     ◄── series ───┼─ advect grid to any τ in −60…+60 min
                                    │  point series at you + accumulation
  MET Nowcast  ── point series (Nordics, primary)
  Open-Meteo   ── point series fallback outside radar coverage
```

```
src/
  main.ts                 wiring, geolocation, refresh loop
  sources/rainviewer.ts   frame index + tile URLs
  sources/metno.ts        Nowcast 2.0 point series
  sources/openmeteo.ts    minutely_15 fallback
  radar/palette.ts        RGBA→dBZ table, Z–R conversion, display palette
  nowcast/worker.ts       decode, flow, advection, point sampling
  nowcast/flow.ts         block-matching motion field
  nowcast/advect.ts       semi-Lagrangian sampling (CPU; also used by tests)
  render/radarLayer.ts    WebGL2 canvas → MapLibre canvas source
  forecast/series.ts      per-minute series, accumulation, source merging
  forecast/verdict.ts     dry-window search + messages
  ui/{chart,timeline,sheet}.ts
research/nowcast_backtest/  Python reference implementation + backtest (exists)
.github/workflows/pages.yml
```

## 4. Technical decisions & gotchas

1. **Tile request:** `{host}{path}/512/6/{x}/{y}/2/0_1.png`. A 512 px tile at zoom 6 has the same resolution as the zoom-7 maximum, with a quarter of the requests. `0_1` means unsmoothed (exact palette colours) with snow colours on. Pick the 2×2 block that keeps the user at least half a tile (~150 km at 60°N) from every edge.
2. **Decode PNG bytes in the worker** with a small decoder (e.g. `fast-png` or `UPNG.js`), **not** canvas `getImageData`. Canvases premultiply alpha and may colour-manage, which pushes the semi-transparent light-rain colours (10 dBZ has alpha 150) off the lookup table.
3. **Request budget:** a cold start is 13 frames × 4 tiles = 52 requests, under the 100/min limit. After that it's 4 requests per new frame. Tile URLs never change, so the browser caches them.
4. **Rain rate** (Marshall–Palmer, Z = 200·R^1.6): 10 dBZ ≈ 0.15, 20 ≈ 0.65, 30 ≈ 2.7, 40 ≈ 11.5 mm/h. Treat anything below ~12 dBZ (≈ 0.2 mm/h) as dry; the faint haze on radar maps is mostly echo that isn't rain.
5. **Motion field:** port of `backtest.py::local_motion`, computed at half resolution.
   - Split the grid into 128 px blocks at a stride of 64.
   - Run an FFT cross-correlation of log(1+4R) between the last two frames, with three re-centring passes per block to remove the speed bias (see Status).
   - Drop vectors far from the global shift.
   - Smooth with a median, then a Gaussian filter. Blocks without rain get the global vector.
   - Averaging 2 frame pairs was tested and made no difference, so it was left out.
6. **Extrapolation:** backward semi-Lagrangian with the midpoint rule, R(x, t₀+τ) = R₀(x − V(x − Vτ/2)·τ). In a fragment shader that is a few texture lookups per pixel, so any minute renders at 60 fps while scrubbing. For past frames, a motion-compensated cross-fade between observed frames makes the history loop as smooth as the forecast.
7. **"Now" is not the latest frame:** the newest radar image is 0–10 min old, plus ~30 s of processing. The timeline is anchored to the clock and shows "radar 6 min ago"; the first forecast minutes cover that gap.
8. **Point series:** for each minute τ from 0 to 60, take the max rain within ρ(τ) = 1 km + 0.05 km/min·τ of you, since uncertainty grows with lead time. If you've pinned a store, widen the radius to cover the walk. Accumulation = Σ rate·Δt.
9. **Merging with MET (Nordics):**
   - MET is the primary chart source when `radar_coverage` is `ok` and `precipitation_rate` is present. Its 5-min values are interpolated to 1-min bins.
   - The map-derived series is drawn as a faint second line.
   - The verdict uses the wetter of the two, because the app's job is keeping you dry.
10. **MET etiquette:**
    - Use a plain `fetch(url)` with no custom headers, which avoids the preflight MET doesn't support.
    - Let the browser cache honour `Expires`/`Last-Modified`.
    - Round coordinates to 4 decimals or fewer; 3 (≈ 100 m) is plenty.
    - Show "Data: MET Norway (CC BY 4.0)".
11. **Polling:** fetch the RainViewer index every 60–120 s, and MET whenever `Expires` passes (~3–5 min). Stop everything while the tab is hidden (Page Visibility API).
12. **Verdict:** inputs are walk duration W (chips for 10/15/20/30 min, remembered) and a dry threshold of 0.2 mm/h (adjustable in settings). Find the earliest departure d in [0, 60 − W] whose window [d, d+W] stays dry. Example messages: "Dry for 40+ min, go now", "Wait until 14:12, then ~25 min dry", "Wet all hour (~1.8 mm), take an umbrella".
13. **Confidence badge:** re-run the forecast from 30 min ago and score it against the newest frame (the 2 h of history is already loaded). Show "Forecast reliability right now: good / mixed / poor".

## 5. UI

```
┌────────────────────────────────────┐
│ RainMan               radar 4 min ago│
│                                      │
│        ░░▒▒▓▓      (rain moving →)   │
│     ░▒▓▓▓▒░            ● you         │
│        ░░▒░                ◆ store   │
│                                      │
├──────────────────────────────────────┤
│  ☂  Light rain in 12 min             │
│     Leave now → back by 14:07, dry   │
│                                      │
│  ▁▁▁▁▁▁▂▃▅▆▅▃▂▁▁   ── total 1.2 mm   │
│  ━━━━━━━━━━━●━━━━━━━━━━━━━━━━━━━━━   │
│  −60       now   +15   +30      +60  │
│  Walk:  10  [15]  20  30 min         │
└──────────────────────────────────────┘
```

- **Start:** opens on your location. If geolocation is unavailable, tap the map to set it; "home" and "store" are remembered.
- **Animation:** plays −60 → +60 once, then rests on "now". Dragging the scrubber moves the map and the chart cursor together.
- **Palette:** our own, since we have raw dBZ: transparent below the dry threshold, light to heavy above it, a separate snow tint, and dark mode.

## 6. Stack

- **Vite + TypeScript**, no UI framework (it's one screen; add Preact only if it grows).
- **MapLibre GL JS 6.x** (6.15.0 is current); its `canvas` source puts our radar canvas on the map. Basemap: **OpenFreeMap** `positron`/`dark` styles (no key, no usage limits, commercial use OK, attribution added automatically).
- **Worker:** `fast-png`, ~200 lines of flow/advection code, and a small radix-2 FFT (or coarse-to-fine block matching without an FFT).
- **Chart:** hand-rolled SVG (61 bars + 1 line).
- **Tests:** Vitest for palette round-trip, Z–R, the flow recovering a synthetic moving blob within 0.5 px, advection, and verdict edge cases. Plus a parity check against the Python backtest on saved frames.
- **PWA:** a manifest plus a service worker that caches only the app shell, never weather data past its validity.
- **Deploy:** GitHub Actions (`configure-pages` → `upload-pages-artifact` → `deploy-pages`), Vite `base: '/RainMan/'`.

## 7. Milestones

| # | Deliverable | Done when |
|---|---|---|
| M0 | Skeleton: Vite + TS, MapLibre + OpenFreeMap, geolocation, Pages workflow | The map with your dot is live on `<user>.github.io/RainMan` |
| M1 | Observed radar: RainViewer index → worker decode → canvas layer showing the last 60 min with play/scrub, plus attribution | The loop matches rainviewer.com for the same area |
| M2 | Point timeline: MET Nowcast chart (rate bars + cumulative mm), walk chips, verdict; Open-Meteo outside the Nordics | The chart agrees with Yr's "next 90 minutes" graph |
| M3 | Nowcast engine: flow + advection in the worker, WebGL renderer, timeline out to +60 min | Smooth scrubbing −60…+60 on a phone; CSI within ±0.02 of the Python backtest on the same frames |
| M4 | Map-derived point series (works anywhere), merged with MET, plus the confidence badge | The verdict works outside the Nordics |
| M5 | Polish: PWA install, dark mode, NO/EN, saved places, snow vs rain, radar-coverage mask (RainViewer coverage tiles), stale-data/error states | Usable daily from the home screen |
| M6 *(optional, not static)* | Cloudflare Worker proxy → Rainbow.ai forecast tiles (0–4 h AI nowcast), and/or a cache in front of MET if traffic grows | — |

## 8. Risks

| Risk | Mitigation |
|---|---|
| RainViewer trims its free tier again (it did in Aug 2025, Sep 2025 and Jan 2026) | A `RadarSource` interface. Fallbacks: MET's 5-min 1 km Nordic radar composite (THREDDS), or Rainbow.ai via a proxy |
| RainViewer's terms allow personal/educational use only | Keep RainMan personal and non-commercial; credit RainViewer with a link |
| MET requires a caching proxy if traffic grows | Fine for personal use; add a free Cloudflare Worker if it ever takes off |
| Extrapolation can't create new showers, and skill fades by 45–60 min | Growing uncertainty radius, confidence badge, MET (radar + weather model) as the primary source, wetter-of-two verdict |
| Radar artifacts (sea clutter, beams blocked by mountains/fjords) and coverage gaps | dBZ threshold, coverage mask, MET's `radar_coverage` flag |
| Blocky at street zoom (~0.6 km/px) | Bilinear filtering and a smooth palette; still finer than the forecast's real accuracy |
| Privacy: the browser sends your coordinates directly to MET/Open-Meteo | Round them to ~100 m and say so in About |

## 9. Open decisions

1. **Nordic-first** (MET Nowcast as the primary point source, extrapolation everywhere else) or global-first? Recommended: Nordic-first.
2. **Strictly static** (recommended for v1), or allow one free Cloudflare Worker later for Rainbow.ai's AI nowcast?
3. **Default walk time:** suggest 15 min.

## Research artifacts

`research/nowcast_backtest/`: `fetch_frames.py OUT_DIR [LAT LON]` downloads the current 2 h of frames, and `backtest.py OUT_DIR` scores persistence vs. global vs. local motion. It also prints the extrapolated rain series at the point. Requires numpy, scipy and Pillow.

## Sources

- RainViewer: [API transition FAQ](https://www.rainviewer.com/api/transition-faq.html) · [API terms](https://www.rainviewer.com/api.html) · [Weather Maps API](https://www.rainviewer.com/api/weather-maps-api.html) · [colour table](https://www.rainviewer.com/files/rainviewer_api_colors_table.csv)
- MET Norway: [Nowcast 2.0](https://api.met.no/weatherapi/nowcast/2.0/documentation) · [Nowcast data model / method](https://docs.api.met.no/doc/nowcast/datamodel) · [Terms of Service](https://api.met.no/doc/TermsOfService) · [Radar 2.0](https://api.met.no/weatherapi/radar/2.0/documentation)
- Windy: [radar not in API](https://community.windy.com/topic/8583/radar-overlay-is-missing-in-api4) · ["radar forecast is just extrapolation"](https://community.windy.com/topic/31309/windy-s-version-41-is-here-and-brings-new-features/18) · [radar nowcasting](https://community.windy.com/topic/31772/radar-nowcasting)
- Rainbow.ai: [pricing / free tier](https://developer.rainbow.ai/) · [Tiles FAQ](https://doc.rainbow.ai/faq/tiles/) · [tile colours / raw dBZ](https://doc.rainbow.ai/tile_colors/)
- [Open-Meteo](https://open-meteo.com/) · [Bright Sky](https://brightsky.dev/) · [OpenFreeMap](https://openfreemap.org/) · [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) · [MapLibre GL JS](https://maplibre.org/)
