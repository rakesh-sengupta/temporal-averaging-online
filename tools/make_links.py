#!/usr/bin/env python3
"""
make_links.py -- write a participant roster with session-1 links.

    python3 tools/make_links.py https://rakesh-sengupta.github.io/temporal-averaging-online/ --n 96

Writes roster.csv (keep it private: add names/emails in your own copy, never in the repo).
Session-2 links are personal (they carry the session-1 staircase values) and are created at the
end of each participant's session 1: copy them from the "submissions" sheet in the Drive folder.
Assign participant codes in order (P01, P02, ...): consecutive codes cycle through the 8
counterbalancing cells, so every 8 participants balance exactly.
"""
import argparse, csv, json
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("base_url")
ap.add_argument("--n", type=int, default=96)
ap.add_argument("--out", default="roster.csv")
a = ap.parse_args()
base = a.base_url if a.base_url.endswith("/") else a.base_url + "/"
man = json.load(open(Path(__file__).resolve().parent.parent / "lists" / "manifest.json"))
info = {(f["pid"], f["session"]): f for f in man["files"]}
with open(a.out, "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["pid", "cb_cell", "session1_width", "session1_link", "session1_sent", "session1_done",
                "session2_link (from submissions sheet)", "session2_sent", "session2_done", "notes"])
    for i in range(1, a.n + 1):
        pid = f"P{i:02d}"
        f = info.get((pid, 1))
        if not f:
            break
        w.writerow([pid, f["cb_cell"], f["width"], f"{base}?pid={pid}", "", "", "", "", "", ""])
print("wrote", a.out)
