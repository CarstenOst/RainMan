"""Backtest browser-style radar extrapolation on RainViewer's past frames.

Usage: python3 fetch_frames.py frames/ [LAT LON] && python3 backtest.py frames/

Uses every past frame as a forecast origin and compares three forecasts against
the frames that were later observed: persistence (nothing moves), one global
motion vector, and a local block-matching motion field. The local variant is
the reference algorithm for the TypeScript nowcast worker (PLAN.md, M3).
Needs numpy, scipy and Pillow.
"""
import csv, datetime, json, math, os, sys, time
import numpy as np
from PIL import Image
from scipy import ndimage

DIR = sys.argv[1]
meta = json.load(open(os.path.join(DIR, "meta.json")))
times = meta["times"]
KM_PER_PX = 40075 * math.cos(math.radians(meta["lat"])) / 32768

# RGBA -> dBZ lookup. In "Universal Blue" every value from -10 to 64 dBZ has its
# own colour (rain and snow use different colours), so decoding is exact.
rows = list(csv.reader(open(os.path.join(DIR, "colors.csv"))))
col = rows[0].index("Universal Blue")
lut = {}
for r in rows[1:]:
    if r and r[0].lstrip("-").isdigit() and not r[col].endswith("00"):
        lut.setdefault(int(r[col][1:], 16), int(r[0]))


def decode(path):
    a = np.asarray(Image.open(path).convert("RGBA"), dtype=np.uint32)
    key = (a[..., 0] << 24) | (a[..., 1] << 16) | (a[..., 2] << 8) | a[..., 3]
    u, inv = np.unique(key, return_inverse=True)
    vals = np.array([lut.get(int(k), -32) for k in u], dtype=np.float32)  # unknown/transparent = no echo
    return vals[inv].reshape(key.shape)


def rain_rate(dbz):
    """Marshall-Palmer Z = 200 R^1.6 in mm/h; echoes below 10 dBZ are treated as dry."""
    return np.where(dbz >= 10, (10 ** (dbz / 10) / 200) ** (1 / 1.6), 0.0).astype(np.float32)


def grid(t):
    tx0, ty0 = meta["tx0"], meta["ty0"]
    return np.block([[decode(os.path.join(DIR, f"{t}_{tx}_{ty}.png")) for tx in (tx0, tx0 + 1)]
                     for ty in (ty0, ty0 + 1)])


R = np.stack([rain_rate(grid(t)) for t in times])  # (T, 1024, 1024), 10-min steps


# --- motion estimation -------------------------------------------------------
def xcorr_shift(a, b, maxs):
    """Displacement d (dy, dx) such that b(x) ~ a(x - d), via FFT cross-correlation."""
    a = a - a.mean(); b = b - b.mean()
    if a.std() < 1e-6 or b.std() < 1e-6:
        return None
    win = np.outer(np.hanning(a.shape[0]), np.hanning(a.shape[1]))
    c = np.fft.fftshift(np.fft.ifft2(np.fft.fft2(b * win) * np.conj(np.fft.fft2(a * win))).real)
    cy, cx = np.array(c.shape) // 2
    sub = c[cy - maxs:cy + maxs + 1, cx - maxs:cx + maxs + 1]
    py, px = np.unravel_index(np.argmax(sub), sub.shape)

    def refine(line, p):  # sub-pixel parabolic fit around the peak
        if 0 < p < len(line) - 1:
            den = line[p - 1] - 2 * line[p] + line[p + 1]
            return p + (0.5 * (line[p - 1] - line[p + 1]) / den if den else 0)
        return p

    return np.array([refine(sub[:, px], py) - maxs, refine(sub[py, :], px) - maxs])


def transform(r):  # compress the dynamic range so light rain still drives the match
    return np.log1p(r * 4)


def global_motion(r0, r1, maxs=40):
    d = xcorr_shift(transform(r0), transform(r1), maxs)
    return np.zeros(2) if d is None else d


def local_motion(r0, r1, block=128, stride=64, maxs=40):
    """Per-block displacement (px per frame step), outlier-filtered, smoothed, full resolution."""
    a, b = transform(r0), transform(r1)
    g = global_motion(r0, r1, maxs)
    H, W = a.shape
    ys, xs = range(0, H - block + 1, stride), range(0, W - block + 1, stride)
    V = np.empty((len(ys), len(xs), 2), dtype=np.float32)
    for i, y in enumerate(ys):
        for j, x in enumerate(xs):
            pa, pb = a[y:y + block, x:x + block], b[y:y + block, x:x + block]
            d = None
            if (pa > 0.5).mean() >= 0.05 and (pb > 0.5).mean() >= 0.05:
                d = xcorr_shift(pa, pb, maxs)
            V[i, j] = d if d is not None and np.abs(d - g).max() < 15 else g
    for k in (0, 1):
        V[..., k] = ndimage.gaussian_filter(ndimage.median_filter(V[..., k], 3), 1)
    gy = np.clip((np.arange(H) - block / 2) / stride, 0, len(ys) - 1)
    gx = np.clip((np.arange(W) - block / 2) / stride, 0, len(xs) - 1)
    GY, GX = np.meshgrid(gy, gx, indexing="ij")
    return np.stack([ndimage.map_coordinates(V[..., k], [GY, GX], order=1) for k in (0, 1)], -1)


def advect(r0, V, steps):
    """Backward semi-Lagrangian advection (midpoint rule) by `steps` frame intervals (may be fractional)."""
    H, W = r0.shape
    Y, X = np.mgrid[0:H, 0:W].astype(np.float32)
    V = np.broadcast_to(V, (H, W, 2))
    mid = [Y - V[..., 0] * steps / 2, X - V[..., 1] * steps / 2]
    my = ndimage.map_coordinates(V[..., 0], mid, order=1, mode="nearest") * steps
    mx = ndimage.map_coordinates(V[..., 1], mid, order=1, mode="nearest") * steps
    return ndimage.map_coordinates(r0, [Y - my, X - mx], order=1, cval=np.nan)


# --- verification ------------------------------------------------------------
BORDER = 60  # px; ignore the inflow zone where advection has no upstream data


def csi(fc, obs, thr, rad=0):
    """Critical success index; rad > 0 scores 'rain within rad px' instead of exact pixels."""
    valid = ~np.isnan(fc)
    valid[:BORDER] = valid[-BORDER:] = False
    valid[:, :BORDER] = valid[:, -BORDER:] = False
    f, o = np.nan_to_num(fc) >= thr, obs >= thr
    if rad:
        f, o = ndimage.maximum_filter(f, 2 * rad + 1), ndimage.maximum_filter(o, 2 * rad + 1)
    f, o = f[valid], o[valid]
    hits = np.sum(f & o)
    return hits / max(hits + np.sum(f & ~o) + np.sum(~f & o), 1)


LEADS = [1, 2, 3, 4, 6]  # x 10 min
METRICS = {"pixel CSI, rain >= 0.2 mm/h": dict(thr=0.2),
           "pixel CSI, rain >= 1 mm/h": dict(thr=1.0),
           f"CSI for 'rain >= 0.2 mm/h within ~{3 * KM_PER_PX:.1f} km'": dict(thr=0.2, rad=3)}
METHODS = ("persistence", "global", "local")
res = {(m, k, n): [] for m in METRICS for k in LEADS for n in METHODS}
timings = []
for i in range(1, len(R)):
    g = global_motion(R[i - 1], R[i])
    t = time.perf_counter()
    V = local_motion(R[i - 1], R[i])
    timings.append(time.perf_counter() - t)
    for k in LEADS:
        if i + k >= len(R):
            continue
        forecasts = {"persistence": R[i], "global": advect(R[i], g, k), "local": advect(R[i], V, k)}
        for m, kw in METRICS.items():
            for n, fc in forecasts.items():
                res[m, k, n].append(csi(fc, R[i + k], **kw))

utc = lambda ts: datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).strftime("%H:%M")
g = global_motion(R[-2], R[-1])
print(f"{len(times)} frames {utc(times[0])}-{utc(times[-1])} UTC around ({meta['lat']}, {meta['lon']}), "
      f"{KM_PER_PX:.2f} km/px; latest mean motion {np.hypot(*g) * KM_PER_PX * 6:.0f} km/h; "
      f"local flow estimation {np.mean(timings) * 1000:.0f} ms (numpy, 1024x1024)")
for m in METRICS:
    print(f"\n{m} (higher is better)\n  lead (min)  " + "".join(f"{k * 10:>7}" for k in LEADS))
    for n in METHODS:
        print(f"  {n:<12}" + "".join(f"{np.mean(res[m, k, n]):7.3f}" if res[m, k, n] else "     --" for k in LEADS))
    print("  n origins   " + "".join(f"{len(res[m, k, 'local']):7d}" for k in LEADS))

py, px = (int(round(v)) for v in meta["point_px"])
V = local_motion(R[-2], R[-1])
print(f"\nExtrapolated rain rate at the point from the {utc(times[-1])} UTC frame (mm/h)")
print("  time   at point   max within 3 px")
for tau in range(0, 65, 5):
    f = np.nan_to_num(advect(R[-1], V, tau / 10))
    print(f"  {utc(times[-1] + tau * 60)}  {f[py, px]:8.2f}   {f[py - 3:py + 4, px - 3:px + 4].max():8.2f}")
