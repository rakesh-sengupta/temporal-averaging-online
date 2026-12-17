#!/usr/bin/env python3
"""
simulate_batch.py -- run the experiment in jsPsych's data-only simulation mode for
many participants and save one CSV per participant x session. Use it to check the
pipeline end to end and to practise the analysis before real data exist.

Needs: a local web server on the repo root and Playwright with Chrome/Chromium.
    python3 -m http.server 8000            # in the repo root, separate terminal
    pip install playwright && playwright install chromium
    python3 tools/simulate_batch.py --n 16 --lambda 0.06 --k 0 --out data_sim/repulsion

Sessions 1 and 2 of a participant run in the same browser profile, so session 2
picks up the session-1 staircase values exactly as on a lab machine.
"""
import argparse, os, time
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--base", default="http://localhost:8000/index.html")
ap.add_argument("--gdrive", default="", help="Drive receiver URL to send simulated data to (normally leave empty)")
ap.add_argument("--n", type=int, default=16)
ap.add_argument("--lambda", dest="lam", type=float, default=0.05)
ap.add_argument("--k", type=float, default=0.0)
ap.add_argument("--extra", default="", help="extra URL parameters, e.g. '&sigma_repro=0.15'")
ap.add_argument("--out", default="data_sim")
ap.add_argument("--chrome", default=None, help="path to a Chrome binary (optional)")
a = ap.parse_args()
os.makedirs(a.out, exist_ok=True)
with sync_playwright() as p:
    kw = {"executable_path": a.chrome} if a.chrome else {}
    b = p.chromium.launch(**kw)
    for i in range(1, a.n + 1):
        pid = f"P{i:02d}"
        ctx = b.new_context()
        pg = ctx.new_page()
        for s in (1, 2):
            pg.goto(f"{a.base}?sim=1&autostart=1&pid={pid}&session={s}&lambda={a.lam}&k={a.k}{a.extra}" + (f"&gdrive={a.gdrive}" if a.gdrive else ""))
            pg.wait_for_function("window.TA_DONE === true", timeout=60000)
            time.sleep(0.2)
            open(os.path.join(a.out, f"{pid}_S{s}_sim.csv"), "w").write(pg.evaluate("TA_SAVE.toCSV()"))
        ctx.close()
        print(pid, "done", flush=True)
    b.close()
