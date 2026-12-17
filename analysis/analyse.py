#!/usr/bin/env python3
"""
analyse.py -- preregistered analysis pipeline for the temporal-averaging experiment.

Reads every CSV in a folder (default ../data), applies the exclusion rules, and
estimates H1 (reproduction context slope), H2 (central-disadvantage contrast on
2IFC thresholds) and H3 (width difference in the H1 slope), plus manipulation
checks. Writes tables and a plain-text summary to ../results.

    python3 analysis/analyse.py                 # data/ -> results/
    python3 analysis/analyse.py --data path/to/csvs --out path/to/results

The model is never rescaled onto the data: model predictions are compared by sign
and location only (protocol v2, Part IV).

Requires: numpy, pandas, scipy, statsmodels.
"""
import argparse
import glob
import json
import math
import os
import warnings

import numpy as np
import pandas as pd
from scipy import optimize, stats

LN2 = math.log(2)
Z75 = stats.norm.ppf(0.75)

# ----------------------------------------------------------- parameters ----
REPRO_MIN, REPRO_MAX = 80.0, 2500.0
MAD_K = 3.0
CATCH_MIN_PROP = 13 / 16
REPRO_SLOPE_MIN = 0.30
REPRO_EXCL_MAX = 0.20
LAPSE_MAX = 0.06


def load(folder):
    files = sorted(glob.glob(os.path.join(folder, "*.csv")))
    if not files:
        raise SystemExit(f"no CSV files in {folder}")
    d = pd.concat([pd.read_csv(f, low_memory=False).assign(_file=os.path.basename(f)) for f in files], ignore_index=True)
    main = d[d["phase"] == "main"].copy()
    for c in ["session", "trial_global", "context_mu", "anchor_T", "test1_ms", "test2_ms",
              "probe_ms", "repro_ms", "delta_log", "trial_in_block", "block"]:
        if c in main:
            main[c] = pd.to_numeric(main[c], errors="coerce")
    for c in ["catch", "correct", "chose_second", "anticipation", "timeout", "paused", "burn_in"]:
        if c in main:
            main[c] = main[c].map({True: True, False: False, "True": True, "False": False, "true": True, "false": False})
    # a resumed session has several runs; one row per trial, the last one wins
    main = main.sort_values("saved_at").drop_duplicates(["pid", "session", "trial_global"], keep="last")
    return d, main


# ---------------------------------------------------------- exclusions ----
def trial_exclusions(main):
    r = main[main["mode"] == "reproduce"].copy()
    r["excl"] = (r["anticipation"] == True) | (r["timeout"] == True) | (r["paused"] == True) | r["repro_ms"].isna()
    r.loc[~r["excl"], "excl"] = (r["repro_ms"] < REPRO_MIN) | (r["repro_ms"] > REPRO_MAX)
    r["lr"] = np.log(r["repro_ms"] / r["probe_ms"])
    ok = ~r["excl"]

    def mad_flag(g):
        med = g.median()
        mad = stats.median_abs_deviation(g, scale="normal")
        return (g - med).abs() > MAD_K * mad if mad > 0 else pd.Series(False, index=g.index)

    flags = r[ok].groupby(["pid", "anchor_T", "context_mu"])["lr"].transform(mad_flag)
    r.loc[flags[flags].index, "excl"] = True
    f = main[main["mode"] == "2ifc"].copy()
    f["excl"] = (f["timeout"] == True) | (f["paused"] == True) | f["chose_second"].isna()
    return r, f


def participant_exclusions(r, f):
    rows = []
    for pid, g in r.groupby("pid"):
        fc = f[(f["pid"] == pid) & (f["catch"] == True)]
        catch_prop = fc["correct"].mean() if len(fc) else np.nan
        excl_prop = g["excl"].mean()
        slopes = {}
        for s, gs in g[~g["excl"]].groupby("session"):
            slopes[int(s)] = np.polyfit(np.log(gs["probe_ms"]), np.log(gs["repro_ms"]), 1)[0] if len(gs) > 5 else np.nan
        sessions = sorted(set(g["session"].astype(int)))
        reasons = []
        if not (catch_prop >= CATCH_MIN_PROP):
            reasons.append(f"catch {catch_prop:.2f}")
        if any((v < REPRO_SLOPE_MIN) or np.isnan(v) for v in slopes.values()):
            reasons.append("repro slope")
        if excl_prop > REPRO_EXCL_MAX:
            reasons.append(f"repro excluded {excl_prop:.2f}")
        if sessions != [1, 2]:
            reasons.append("sessions " + ",".join(map(str, sessions)))
        rows.append({"pid": pid, "catch_prop": catch_prop, "repro_excl_prop": excl_prop,
                     "repro_slope_s1": slopes.get(1, np.nan), "repro_slope_s2": slopes.get(2, np.nan),
                     "excluded": bool(reasons), "reasons": "; ".join(reasons)})
    return pd.DataFrame(rows)


# ------------------------------------------------------------------ H1/H3 --
def context_slope(g):
    """OLS of ln(R/d) on anchor dummies + x, x = ln d - ln mu. Returns coefficient on x."""
    g = g.copy()
    g["y"] = np.log(g["repro_ms"] / g["probe_ms"])
    g["x"] = np.log(g["probe_ms"]) - np.log(g["context_mu"])
    anchors = sorted(g["anchor_T"].unique())
    X = np.column_stack([(g["anchor_T"] == a).astype(float) for a in anchors] + [g["x"].values])
    beta, *_ = np.linalg.lstsq(X, g["y"].values, rcond=None)
    return beta[-1]


def h1_h3(r, keep):
    rr = r[~r["excl"] & r["pid"].isin(keep)]
    rows = []
    for pid, g in rr.groupby("pid"):
        row = {"pid": pid, "h1_slope": context_slope(g)}
        for w, gw in g.groupby("width"):
            row[f"slope_{w}"] = context_slope(gw)
        # raw cross-context contrast at the geometric-mean anchor (ln R, S minus L)
        mid = sorted(g["anchor_T"].unique())[1]
        gm = g[g["anchor_T"] == mid]
        lr = np.log(gm["repro_ms"])
        row["contrast_mid"] = lr[gm["context_mu"] == gm["context_mu"].min()].mean() - lr[gm["context_mu"] == gm["context_mu"].max()].mean()
        rows.append(row)
    out = pd.DataFrame(rows)
    if "slope_narrow" in out and "slope_wide" in out:
        out["h3_diff"] = out["slope_narrow"] - out["slope_wide"]
    return out


# --------------------------------------------------------- 2IFC fits / H2 --
def fit_psychometric(x, y):
    """P(choose 2nd) = lam/2 + (1-lam) Phi((x - pse)/sigma), x = ln(test2/test1)."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)

    def nll(p):
        pse, ls, lam = p
        s = math.exp(ls)
        pr = lam / 2 + (1 - lam) * stats.norm.cdf((x - pse) / s)
        pr = np.clip(pr, 1e-6, 1 - 1e-6)
        return -np.sum(y * np.log(pr) + (1 - y) * np.log(1 - pr))

    best = None
    for ls0 in (math.log(0.05), math.log(0.12), math.log(0.3)):
        res = optimize.minimize(nll, [0.0, ls0, 0.02], method="L-BFGS-B",
                                bounds=[(-0.5, 0.5), (math.log(0.005), math.log(1.5)), (0.0, LAPSE_MAX)])
        if best is None or res.fun < best.fun:
            best = res
    pse, ls, lam = best.x
    sigma = math.exp(ls)
    return {"pse": pse, "sigma": sigma, "lapse": lam, "W": math.exp(Z75 * sigma) - 1, "n": len(x),
            "converged": bool(best.success), "at_bound": bool(abs(ls - math.log(1.5)) < 1e-3 or abs(ls - math.log(0.005)) < 1e-3)}


def fits_2ifc(f, keep):
    ff = f[~f["excl"] & (f["catch"] != True) & f["pid"].isin(keep)].copy()
    ff["x"] = np.log(ff["test2_ms"] / ff["test1_ms"])
    rows = []
    for (pid, mu, T), g in ff.groupby(["pid", "context_mu", "anchor_T"]):
        fit = fit_psychometric(g["x"], g["chose_second"].astype(float))
        rows.append(dict(pid=pid, context_mu=mu, anchor_T=T, **fit))
    return pd.DataFrame(rows)


def h2(fits):
    import statsmodels.formula.api as smf
    d = fits[fits["anchor_T"].isin([fits["context_mu"].min(), fits["context_mu"].max()])].copy()
    d["lnW"] = np.log(d["W"])
    d["match"] = (d["anchor_T"] == d["context_mu"]).astype(int)
    d["anchor"] = d["anchor_T"].astype(int).astype(str)
    d["context"] = d["context_mu"].astype(int).astype(str)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        m = smf.mixedlm("lnW ~ C(anchor) + C(context) + match", d, groups=d["pid"]).fit(reml=True)
    ci = m.conf_int().loc["match"].tolist()
    return {"coef": m.params["match"], "ci": ci, "p": m.pvalues["match"], "n_pid": d["pid"].nunique()}


def holm(ps):
    order = np.argsort(ps)
    adj = np.empty(len(ps))
    running = 0.0
    for rank, i in enumerate(order):
        running = max(running, min(1.0, (len(ps) - rank) * ps[i]))
        adj[i] = running
    return adj


def ttest1(v):
    v = np.asarray(v, float)
    v = v[~np.isnan(v)]
    t, p = stats.ttest_1samp(v, 0.0)
    se = v.std(ddof=1) / math.sqrt(len(v))
    return {"mean": v.mean(), "ci": [v.mean() - stats.t.ppf(0.975, len(v) - 1) * se, v.mean() + stats.t.ppf(0.975, len(v) - 1) * se],
            "t": t, "df": len(v) - 1, "p": p, "dz": v.mean() / v.std(ddof=1), "n": len(v)}


def buildup(r, keep):
    """Exploratory: cross-context contrast at the middle anchor by position in block."""
    rr = r[~r["excl"] & r["pid"].isin(keep)].copy()
    mid = sorted(rr["anchor_T"].unique())[1]
    rr = rr[rr["anchor_T"] == mid]
    rr["pos"] = pd.cut(rr["trial_in_block"], [0, 20, 41, 62], labels=["1-20", "21-41", "42-62"])
    rr["lr"] = np.log(rr["repro_ms"])
    lo, hi = rr["context_mu"].min(), rr["context_mu"].max()
    g = rr.groupby(["pid", "pos", "context_mu"], observed=True)["lr"].mean().unstack("context_mu")
    g["contrast"] = g[lo] - g[hi]
    return g["contrast"].groupby(level="pos", observed=True).agg(["mean", "sem", "count"])


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=os.path.join(here, "..", "data"))
    ap.add_argument("--out", default=os.path.join(here, "..", "results"))
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    _, main_rows = load(a.data)
    r, f = trial_exclusions(main_rows)
    pex = participant_exclusions(r, f)
    keep = set(pex.loc[~pex["excluded"], "pid"])
    slopes = h1_h3(r, keep)
    fits = fits_2ifc(f, keep)
    pex.to_csv(os.path.join(a.out, "participants.csv"), index=False)
    slopes.to_csv(os.path.join(a.out, "reproduction_slopes.csv"), index=False)
    fits.to_csv(os.path.join(a.out, "psychometric_fits.csv"), index=False)

    L = []
    L.append(f"Participants: {len(pex)} loaded, {len(keep)} kept, {int(pex['excluded'].sum())} excluded")
    for _, row in pex[pex["excluded"]].iterrows():
        L.append(f"  excluded {row['pid']}: {row['reasons']}")
    L.append(f"Reproduction trials excluded: {r['excl'].mean():.3f}; 2IFC trials excluded: {f['excl'].mean():.3f}")
    res = {}
    if len(keep) >= 3:
        h1 = ttest1(slopes["h1_slope"])
        res["H1"] = h1
        sign = "REPULSION (positive)" if h1["mean"] > 0 else "ATTRACTION (negative)"
        L.append("")
        L.append(f"H1 (primary) context slope on ln(R/d): mean {h1['mean']:+.4f}, 95% CI [{h1['ci'][0]:+.4f}, {h1['ci'][1]:+.4f}], "
                 f"t({h1['df']}) = {h1['t']:.2f}, p = {h1['p']:.4g}, dz = {h1['dz']:.2f}  -> sign: {sign}")
        mid = ttest1(slopes["contrast_mid"])
        L.append(f"   raw contrast at middle anchor, ln R(short ctx) - ln R(long ctx): {mid['mean']:+.4f} "
                 f"[{mid['ci'][0]:+.4f}, {mid['ci'][1]:+.4f}]")
        ps, names = [], []
        if "h3_diff" in slopes:
            h3 = ttest1(slopes["h3_diff"])
            res["H3"] = h3
            ps.append(h3["p"]); names.append("H3")
        try:
            h2r = h2(fits)
            res["H2"] = h2r
            ps.append(h2r["p"]); names.append("H2")
        except Exception as e:  # noqa: BLE001
            L.append(f"H2 model failed: {e}")
        adj = dict(zip(names, holm(ps))) if ps else {}
        if "H2" in res:
            h = res["H2"]
            L.append(f"H2 (secondary) match coefficient on ln W: {h['coef']:+.4f}, 95% CI [{h['ci'][0]:+.4f}, {h['ci'][1]:+.4f}], "
                     f"p = {h['p']:.4g}, Holm p = {adj['H2']:.4g}  (positive = central disadvantage)")
        if "H3" in res:
            h = res["H3"]
            L.append(f"H3 (secondary) slope narrow - wide: {h['mean']:+.4f}, 95% CI [{h['ci'][0]:+.4f}, {h['ci'][1]:+.4f}], "
                     f"t({h['df']}) = {h['t']:.2f}, p = {h['p']:.4g}, Holm p = {adj['H3']:.4g}")
        L.append("")
        L.append("Manipulation check: 2IFC PSE by context (should be ~0 in both)")
        for mu, g in fits.groupby("context_mu"):
            t = ttest1(g.groupby("pid")["pse"].mean())
            L.append(f"   context {int(mu)} ms: mean PSE {t['mean']:+.4f} [{t['ci'][0]:+.4f}, {t['ci'][1]:+.4f}]")
        L.append(f"Median W across cells: {fits['W'].median():.3f}; fits at a sigma bound: {int(fits['at_bound'].sum())} of {len(fits)}")
        L.append("")
        L.append("Exploratory: middle-anchor contrast by position in block")
        L.append(buildup(r, keep).to_string())
    txt = "\n".join(L)
    open(os.path.join(a.out, "summary.txt"), "w").write(txt + "\n")
    json.dump(res, open(os.path.join(a.out, "results.json"), "w"), indent=1, default=float)
    print(txt)


if __name__ == "__main__":
    main()
