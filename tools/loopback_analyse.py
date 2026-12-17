#!/usr/bin/env python3
"""
loopback_analyse.py -- measure what the experiment actually played.

Input: a WAV recording of the headphone output (loopback cable into a line input)
made while tools/loopback_test.html ran, and the loopback_log.json it saved.

Output: for every tone, measured vs scheduled duration; for every silence between
tones, measured vs scheduled gap; and the jitter of sequence onsets relative to the
times the page scheduled them. Pass criteria (Pilot 0): |duration error| and
|gap error| below 1 ms for every tone. Report the onset jitter SD in the methods
(paper draft section 5.6 asks for it if it exceeds 10 ms).

    python3 tools/loopback_analyse.py recording.wav loopback_log.json [--plot]

Tone edges are found where the Hilbert envelope crosses half of the tone's peak.
With raised-cosine ramps of r ms, the half-amplitude points sit r/2 inside each end,
so a tone of nominal duration D measures D - r and a gap G measures G + r; both are
corrected before errors are computed.

Requires numpy and scipy.
"""
import argparse
import json
import sys

import numpy as np
from scipy.io import wavfile
from scipy.signal import hilbert


def tone_edges(x, sr, min_tone_ms=20.0, min_gap_ms=20.0):
    env = np.abs(hilbert(x))
    k = max(1, int(sr * 0.0005))
    env = np.convolve(env, np.ones(k) / k, mode="same")
    peak = np.percentile(env, 99.9)
    on = env > 0.5 * peak
    d = np.diff(on.astype(int))
    starts = list(np.where(d == 1)[0] + 1)
    ends = list(np.where(d == -1)[0] + 1)
    if on[0]:
        starts = [0] + starts
    if on[-1]:
        ends = ends + [len(x)]
    segs = []
    for s, e in zip(starts, ends):
        if segs and (s - segs[-1][1]) < min_gap_ms * sr / 1000:
            segs[-1] = (segs[-1][0], e)          # merge ripple inside a tone
        else:
            segs.append((s, e))
    segs = [(s, e) for s, e in segs if (e - s) >= min_tone_ms * sr / 1000]
    # sub-sample refinement by linear interpolation at the threshold
    out = []
    thr = 0.5 * peak
    for s, e in segs:
        def interp(i):
            if i <= 0 or i >= len(env):
                return float(i)
            y0, y1 = env[i - 1], env[i]
            return (i - 1) + (thr - y0) / (y1 - y0) if y1 != y0 else float(i)
        out.append((interp(s), interp(e)))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("wav")
    ap.add_argument("log")
    a = ap.parse_args()
    sr, x = wavfile.read(a.wav)
    x = x.astype(float)
    if x.ndim > 1:
        x = x.mean(axis=1)
    lg = json.load(open(a.log))
    ramp = lg["ramp_ms"]
    srl = lg["sample_rate"]

    expected = []         # (seq index, element index, kind, duration ms)
    for sq in lg["sequences"]:
        for j, (kind, n) in enumerate(zip(sq["kinds"], sq["seq_samples"])):
            expected.append((sq["i"], j, kind, 1000.0 * n / srl))
    exp_tones = [e for e in expected if e[2] == "tone"]
    edges = tone_edges(x, sr)
    print(f"recording: {len(x) / sr:.1f} s at {sr} Hz; log: {len(lg['sequences'])} sequences at {srl} Hz")
    print(f"tones detected {len(edges)}, expected {len(exp_tones)}")
    if len(edges) != len(exp_tones):
        print("MISMATCH: check the recording level (no clipping, tones well above noise) and that the whole run was recorded.")
        sys.exit(1)

    dur_err = []
    for (s, e), t in zip(edges, exp_tones):
        meas = 1000.0 * (e - s) / sr + ramp
        dur_err.append(meas - t[3])
    dur_err = np.array(dur_err)

    # gaps: silences that sit between two tones of the same sequence
    gap_err = []
    k = 0
    tone_idx = {}
    for (si, j, kind, dms) in expected:
        if kind == "tone":
            tone_idx[(si, j)] = k
            k += 1
    for sq in lg["sequences"]:
        kinds = sq["kinds"]
        for j in range(1, len(kinds) - 1):
            if kinds[j] == "silence" and kinds[j - 1] == "tone" and kinds[j + 1] == "tone":
                a_, b_ = tone_idx[(sq["i"], j - 1)], tone_idx[(sq["i"], j + 1)]
                meas = 1000.0 * (edges[b_][0] - edges[a_][1]) / sr - ramp
                gap_err.append(meas - 1000.0 * sq["seq_samples"][j] / srl)
    gap_err = np.array(gap_err)

    # sequence onset jitter: measured first-tone onset vs scheduled page time
    first_meas, first_sched = [], []
    for sq in lg["sequences"]:
        j = sq["kinds"].index("tone")
        off_ms = 1000.0 * sum(sq["seq_samples"][:j]) / srl
        first_meas.append(1000.0 * edges[tone_idx[(sq["i"], j)]][0] / sr - ramp / 2)
        first_sched.append(sq["audio_start_perf"] + off_ms)
    resid = np.array(first_meas) - np.array(first_sched)
    resid -= resid.mean()

    def show(name, v):
        print(f"{name:<34} n={len(v):4d}  mean {v.mean():+.3f} ms  SD {v.std(ddof=1):.3f} ms  max|.| {np.abs(v).max():.3f} ms")

    show("tone duration error", dur_err)
    if len(gap_err):
        show("within-sequence gap error", gap_err)
    show("sequence onset jitter (re schedule)", resid)
    ok = np.abs(dur_err).max() < 1.0 and (len(gap_err) == 0 or np.abs(gap_err).max() < 1.0)
    print("PASS" if ok else "FAIL", "(criterion: every duration and gap error below 1 ms)")
    if resid.std(ddof=1) > 10:
        print("NOTE: onset jitter SD exceeds 10 ms; report it in the methods (paper section 5.6).")


if __name__ == "__main__":
    main()
