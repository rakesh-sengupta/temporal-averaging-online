#!/usr/bin/env python3
"""
make_lists.py -- seeded trial-list generator for the temporal-averaging experiment.

Writes one JSON file per participant x session to ../lists/, a check report per
file to ../lists/checks/, and ../lists/manifest.json.

Every random choice in the experiment except the staircase delta values is fixed
here, offline, so that lists can be inspected and audited before anyone is run.

Usage:
    python3 tools/make_lists.py                 # P01-P96, sessions 1 and 2
    python3 tools/make_lists.py --n 40          # P01-P40
    python3 tools/make_lists.py --pids P90 P91  # pilot IDs

Only the Python standard library is used.
"""
import argparse
import hashlib
import json
import math
import random
from pathlib import Path
from statistics import NormalDist, mean, pstdev

GENERATOR_VERSION = "1.0.0"

# ---------------------------------------------------------------- design ----
# Keep these in step with js/config.js. The generator writes the values it used
# into every list, and the experiment refuses a list whose design block differs
# from config.js.
DESIGN = {
    "mu_ms": {"S": 250.0, "L": 750.0},          # context means (D1)
    "s_log": {"narrow": 0.14, "wide": 0.36},     # context widths (D2)
    "trunc_sd": 2.0,                             # truncate at +/- 2 s in log units (resample)
    "deck_size": 20,                             # stratified quantiles per deck
    "n_initial": 40,                             # initial adaptation tones per block
    "n_readapt": 12,                             # re-adaptation tones after mid-block rest
    "n_topup": 4,                                # top-up tones per trial (D5)
    "n_blocks": 4,
    "per_half": {"stair": 15, "repro": 15, "catch": 1},
    "repro_jitter": 0.08,                        # probe = T * exp(u), u ~ U(-j, j)
    "catch_delta": round(math.log(2.0), 4),      # 2:1 ratio
    "max_run_same_task": 4,
    "no_catch_first_n": 4,
    "burn_in_n": 4,
    "practice_mu_ms": 433.0,                     # neutral practice context (geometric mean)
}
DESIGN["anchors_ms"] = [
    DESIGN["mu_ms"]["S"],
    round(math.sqrt(DESIGN["mu_ms"]["S"] * DESIGN["mu_ms"]["L"]), 1),
    DESIGN["mu_ms"]["L"],
]

ND = NormalDist()


def seed_for(pid, session):
    h = hashlib.sha256(f"temporal-averaging|{pid}|S{session}|{GENERATOR_VERSION}".encode()).hexdigest()
    return int(h[:12], 16)


def cb_cell_for(pid):
    """P01..P08 -> cells 1..8, P09 -> 1, ... Pilot IDs (non-numeric) -> cell 1."""
    digits = "".join(ch for ch in pid if ch.isdigit())
    n = int(digits) if digits else 1
    return ((n - 1) % 8) + 1


def cell_factors(cell):
    c = cell - 1
    return {
        "first_context": "L" if c & 1 else "S",
        "wide_first": bool(c & 2),
        "keys_reversed": bool(c & 4),
    }


def quantile_deck(mu, s, n, trunc):
    """n equally spaced quantiles of a log-normal truncated at +/- trunc SD (log units)."""
    a, b = ND.cdf(-trunc), ND.cdf(trunc)
    zs = [ND.inv_cdf(a + (b - a) * (i + 0.5) / n) for i in range(n)]
    return [round(mu * math.exp(s * z), 1) for z in zs]


class ContextStream:
    """Cycles through freshly shuffled stratified decks."""

    def __init__(self, mu, s, rng):
        self.deck = quantile_deck(mu, s, DESIGN["deck_size"], DESIGN["trunc_sd"])
        self.rng = rng
        self.buf = []
        self.issued = []

    def take(self, k):
        out = []
        for _ in range(k):
            if not self.buf:
                self.buf = self.deck[:]
                self.rng.shuffle(self.buf)
            out.append(self.buf.pop())
        self.issued.extend(out)
        return out


def max_run(seq):
    best = run = 1
    for i in range(1, len(seq)):
        run = run + 1 if seq[i] == seq[i - 1] else 1
        best = max(best, run)
    return best


def shuffle_half(items, rng, is_first_half):
    """Shuffle with: run of same task <= max_run_same_task; no catch early in a block."""
    for _ in range(20000):
        rng.shuffle(items)
        tasks = [t["mode"] for t in items]
        if max_run(tasks) > DESIGN["max_run_same_task"]:
            continue
        if is_first_half and any(t["catch"] for t in items[: DESIGN["no_catch_first_n"]]):
            continue
        return items
    raise RuntimeError("could not satisfy shuffle constraints")


def stair_ids(ctx):
    return [f"{ctx}_{int(round(T))}_{d}" for T in DESIGN["anchors_ms"] for d in ("longer", "shorter")]


def make_practice(rng, s):
    anchors = DESIGN["anchors_ms"]
    ifc = []
    for d in [0.55, 0.50, 0.45, 0.40, 0.35, 0.30, 0.30, 0.25]:
        ifc.append({
            "mode": "2ifc", "anchor_T": rng.choice(anchors), "delta_log": d,
            "direction": rng.choice(["longer", "shorter"]), "anchor_first": rng.random() < 0.5,
        })
    rep = []
    for _ in range(8):
        d = math.exp(rng.uniform(math.log(200), math.log(900)))
        rep.append({"mode": "reproduce", "probe_ms": round(d, 1)})
    stream = ContextStream(DESIGN["practice_mu_ms"], s, rng)
    mixed = []
    modes = ["2ifc"] * 4 + ["reproduce"] * 4
    rng.shuffle(modes)
    for m in modes:
        T = rng.choice(anchors)
        tr = {"mode": m, "anchor_T": T, "topup_ms": stream.take(DESIGN["n_topup"])}
        if m == "2ifc":
            tr.update({"delta_log": 0.30, "direction": rng.choice(["longer", "shorter"]),
                       "anchor_first": rng.random() < 0.5})
        else:
            u = rng.uniform(-DESIGN["repro_jitter"], DESIGN["repro_jitter"])
            tr.update({"jitter_u": round(u, 4), "probe_ms": round(T * math.exp(u), 1)})
        mixed.append(tr)
    return {"ifc": ifc, "repro": rep, "mixed": mixed, "context_mu": DESIGN["practice_mu_ms"]}


def make_list(pid, session):
    seed = seed_for(pid, session)
    rng = random.Random(seed)
    cell = cb_cell_for(pid)
    f = cell_factors(cell)
    narrow_first = not f["wide_first"]
    width = "narrow" if ((session == 1) == narrow_first) else "wide"
    s = DESIGN["s_log"][width]
    X = f["first_context"]
    Y = "L" if X == "S" else "S"
    block_ctx = [X, Y, Y, X]
    keys = {"first": "j", "second": "f"} if f["keys_reversed"] else {"first": "f", "second": "j"}

    # ---- staircase appearances per half: 3 staircases [3,2,3,2], 3 staircases [2,3,2,3]
    per_half_counts = {}
    for ctx in ("S", "L"):
        ids = stair_ids(ctx)
        rng.shuffle(ids)
        for i, sid in enumerate(ids):
            per_half_counts[sid] = [3, 2, 3, 2] if i < 3 else [2, 3, 2, 3]
    ctx_half_counter = {"S": 0, "L": 0}

    blocks = []
    for b, ctx in enumerate(block_ctx, start=1):
        mu = DESIGN["mu_ms"][ctx]
        stream = ContextStream(mu, s, rng)
        initial = stream.take(DESIGN["n_initial"])
        halves = []
        for h in (1, 2):
            hi = ctx_half_counter[ctx]
            ctx_half_counter[ctx] += 1
            items = []
            for T in DESIGN["anchors_ms"]:
                for d in ("longer", "shorter"):
                    sid = f"{ctx}_{int(round(T))}_{d}"
                    for _ in range(per_half_counts[sid][hi]):
                        items.append({"mode": "2ifc", "catch": False, "stair_id": sid,
                                      "anchor_T": T, "direction": d})
            for T in DESIGN["anchors_ms"]:
                for _ in range(DESIGN["per_half"]["repro"] // 3):
                    u = rng.uniform(-DESIGN["repro_jitter"], DESIGN["repro_jitter"])
                    items.append({"mode": "reproduce", "catch": False, "stair_id": None,
                                  "anchor_T": T, "jitter_u": round(u, 4),
                                  "probe_ms": round(T * math.exp(u), 1)})
            for _ in range(DESIGN["per_half"]["catch"]):
                items.append({"mode": "2ifc", "catch": True, "stair_id": "catch",
                              "anchor_T": rng.choice(DESIGN["anchors_ms"]),
                              "direction": rng.choice(["longer", "shorter"]),
                              "delta_log": DESIGN["catch_delta"],
                              "anchor_first": rng.random() < 0.5})
            items = shuffle_half(items, rng, h == 1)
            readapt = stream.take(DESIGN["n_readapt"]) if h == 2 else None
            for t in items:
                t["topup_ms"] = stream.take(DESIGN["n_topup"])
            halves.append({"half": h, "readapt_ms": readapt, "trials": items})
        blocks.append({"block": b, "context": ctx, "context_mu": mu, "initial_ms": initial,
                       "halves": halves, "_issued": stream.issued})

    # ---- interval order: per staircase, 5 anchor-first of 10, in temporal order
    order_pool = {}
    for ctx in ("S", "L"):
        for sid in stair_ids(ctx):
            n = sum(per_half_counts[sid])
            pool = [True] * (n // 2) + [False] * (n - n // 2)
            rng.shuffle(pool)
            order_pool[sid] = pool
    g = 0
    for blk in blocks:
        tib = 0
        for half in blk["halves"]:
            for t in half["trials"]:
                g += 1
                tib += 1
                t["trial_global"] = g
                t["trial_in_block"] = tib
                t["burn_in"] = (half["half"] == 1 and tib <= DESIGN["burn_in_n"])
                if t["mode"] == "2ifc" and not t["catch"]:
                    t["anchor_first"] = order_pool[t["stair_id"]].pop()

    practice = make_practice(rng, s)

    lst = {
        "pid": pid, "session": session, "seed": seed, "generator_version": GENERATOR_VERSION,
        "cb_cell": cell, "first_context": X, "wide_first": f["wide_first"],
        "keys_reversed": f["keys_reversed"], "keys": keys,
        "width": width, "s_log": s, "block_contexts": block_ctx,
        "design": {k: v for k, v in DESIGN.items()},
        "practice": practice,
        "blocks": [{k: v for k, v in blk.items() if not k.startswith("_")} for blk in blocks],
        "n_main_trials": g,
    }
    return lst, blocks


def check_report(lst, blocks):
    lines, ok = [], True

    def check(cond, msg):
        nonlocal ok
        lines.append(("PASS " if cond else "FAIL ") + msg)
        ok = ok and cond

    trials = [t for b in lst["blocks"] for h in b["halves"] for t in h["trials"]]
    lines.append(f"{lst['pid']} session {lst['session']}  cell {lst['cb_cell']}  width {lst['width']}  "
                 f"blocks {''.join(lst['block_contexts'])}  keys {lst['keys']}  seed {lst['seed']}")
    check(len(trials) == 248, f"main trials = {len(trials)} (expect 248)")
    for ctx in ("S", "L"):
        for sid in stair_ids(ctx):
            ts = [t for t in trials if t.get("stair_id") == sid]
            nf = sum(t["anchor_first"] for t in ts)
            check(len(ts) == 10 and nf == 5, f"{sid}: n={len(ts)}, anchor-first={nf}")
    ctx_of = {b["block"]: b["context"] for b in lst["blocks"]}
    for ctx in ("S", "L"):
        for T in DESIGN["anchors_ms"]:
            n = sum(1 for b in lst["blocks"] if b["context"] == ctx for h in b["halves"]
                    for t in h["trials"] if t["mode"] == "reproduce" and t["anchor_T"] == T)
            check(n == 20, f"reproduction {ctx} T={T}: n={n} (expect 20)")
    ncatch = sum(t["catch"] for t in trials)
    check(ncatch == 8, f"catch trials = {ncatch} (expect 8)")
    for b in lst["blocks"]:
        for h in b["halves"]:
            mr = max_run([t["mode"] for t in h["trials"]])
            check(mr <= DESIGN["max_run_same_task"], f"block {b['block']} half {h['half']}: max same-task run {mr}")
            if h["half"] == 1:
                early = any(t["catch"] for t in h["trials"][: DESIGN["no_catch_first_n"]])
                check(not early, f"block {b['block']}: no catch in first {DESIGN['no_catch_first_n']} trials")
    for blk in blocks:
        logs = [math.log(d) for d in blk["_issued"]]
        lo = math.log(blk["context_mu"]) - DESIGN["trunc_sd"] * lst["s_log"]
        hi = math.log(blk["context_mu"]) + DESIGN["trunc_sd"] * lst["s_log"]
        check(abs(mean(logs) - math.log(blk["context_mu"])) < 0.01,
              f"block {blk['block']} ({blk['context']}): realised log-mean {mean(logs):.4f} "
              f"vs nominal {math.log(blk['context_mu']):.4f}; log-SD {pstdev(logs):.3f}; n={len(logs)}")
        check(min(logs) >= lo - 1e-9 and max(logs) <= hi + 1e-9,
              f"block {blk['block']}: all context tones within +/-{DESIGN['trunc_sd']} SD "
              f"({math.exp(min(logs)):.0f}-{math.exp(max(logs)):.0f} ms)")
    # quadratic R^2 of distance-to-mean on ln T over all non-catch main trials
    xs, ds = [], []
    for b in lst["blocks"]:
        for h in b["halves"]:
            for t in h["trials"]:
                if t["catch"]:
                    continue
                x = math.log(t["anchor_T"])
                xs.append(x)
                ds.append(abs(x - math.log(b["context_mu"])))
    r2 = quad_r2(xs, ds)
    check(r2 < 0.05, f"quadratic R^2 of |ln T - ln mu| on ln T = {r2:.4f} (expect ~0)")
    return ok, "\n".join(lines)


def quad_r2(xs, ys):
    # least squares on [1, x, x^2] via normal equations (3x3)
    n = len(xs)
    X = [[1.0, x, x * x] for x in xs]
    XtX = [[sum(X[k][i] * X[k][j] for k in range(n)) for j in range(3)] for i in range(3)]
    Xty = [sum(X[k][i] * ys[k] for k in range(n)) for i in range(3)]
    beta = solve3(XtX, Xty)
    fit = [sum(beta[i] * X[k][i] for i in range(3)) for k in range(n)]
    my = mean(ys)
    sst = sum((y - my) ** 2 for y in ys)
    sse = sum((y - f) ** 2 for y, f in zip(ys, fit))
    return 1 - sse / sst if sst > 0 else 0.0


def solve3(A, b):
    M = [row[:] + [bb] for row, bb in zip(A, b)]
    for i in range(3):
        p = max(range(i, 3), key=lambda r: abs(M[r][i]))
        M[i], M[p] = M[p], M[i]
        for r in range(3):
            if r != i:
                f = M[r][i] / M[i][i]
                M[r] = [a - f * c for a, c in zip(M[r], M[i])]
    return [M[i][3] / M[i][i] for i in range(3)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=96)
    ap.add_argument("--pids", nargs="*")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "lists"))
    a = ap.parse_args()
    pids = a.pids or [f"P{i:02d}" for i in range(1, a.n + 1)]
    out = Path(a.out)
    (out / "checks").mkdir(parents=True, exist_ok=True)
    manifest = {"generator_version": GENERATOR_VERSION, "design": DESIGN, "files": []}
    all_ok = True
    for pid in pids:
        for session in (1, 2):
            lst, blocks = make_list(pid, session)
            text = json.dumps(lst, separators=(",", ":"))
            name = f"{pid}_S{session}.json"
            (out / name).write_text(text)
            ok, rep = check_report(lst, blocks)
            (out / "checks" / f"{pid}_S{session}.txt").write_text(rep + "\n")
            all_ok = all_ok and ok
            manifest["files"].append({"file": name, "pid": pid, "session": session, "cb_cell": lst["cb_cell"],
                                      "width": lst["width"], "blocks": "".join(lst["block_contexts"]),
                                      "sha256": hashlib.sha256(text.encode()).hexdigest()[:16], "checks_pass": ok})
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    print(f"wrote {len(manifest['files'])} lists to {out}; all checks pass: {all_ok}")
    if not all_ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
