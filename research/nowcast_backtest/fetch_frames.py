"""Download RainViewer's past radar frames (2 h, 10-min steps) around a point.

Usage: python3 fetch_frames.py OUT_DIR [LAT LON]      (default: Oslo)

Fetches a 2x2 block of 512 px zoom-6 tiles (1024x1024 px, ~0.6 km/px at 60N),
chosen so the point is at least half a tile from every edge, plus the colour
table needed to turn pixels back into dBZ.
"""
import json, math, os, sys, time, urllib.request

out = sys.argv[1]
lat, lon = (float(sys.argv[2]), float(sys.argv[3])) if len(sys.argv) > 3 else (59.91, 10.75)
os.makedirs(out, exist_ok=True)

n = 2 ** 6  # zoom 6 (512 px tiles = same pixel size as zoom-7 256 px tiles, the max allowed)
fx = (lon + 180) / 360 * n
fy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
tx0, ty0 = round(fx) - 1, round(fy) - 1

idx = json.load(urllib.request.urlopen("https://api.rainviewer.com/public/weather-maps.json"))
frames = idx["radar"]["past"]
json.dump({"lat": lat, "lon": lon, "tx0": tx0, "ty0": ty0,
           "point_px": [(fy - ty0) * 512, (fx - tx0) * 512],  # (row, col) in the 1024 grid
           "times": [f["time"] for f in frames]},
          open(os.path.join(out, "meta.json"), "w"))
urllib.request.urlretrieve("https://www.rainviewer.com/files/rainviewer_api_colors_table.csv",
                           os.path.join(out, "colors.csv"))

for f in frames:
    for ty in (ty0, ty0 + 1):
        for tx in (tx0, tx0 + 1):
            fn = os.path.join(out, f"{f['time']}_{tx}_{ty}.png")
            if not os.path.exists(fn):
                # colour scheme 2 (Universal Blue, the only one left); options 0_1 =
                # unsmoothed (exact palette colours) with snow colours enabled
                urllib.request.urlretrieve(f"{idx['host']}{f['path']}/512/6/{tx}/{ty}/2/0_1.png", fn)
                time.sleep(0.4)  # stay well under the documented 100 requests/min/IP
    print("frame", f["time"], "ok")
