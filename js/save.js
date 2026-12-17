/*
 * save.js -- incremental saving, resume state and CSV export.
 *
 * Every jsPsych row is written to localStorage as soon as it exists, so a crash
 * loses at most the trial in progress. At session end a CSV is downloaded.
 * Online, the CSV also goes to Google Drive through gdrive/Code.gs (partial after each block,
 * final at the end); if that fails the participant downloads it and emails it.
 * Optional: JATOS, if the page runs inside JATOS.
 *
 * localStorage belongs to one browser profile on one machine: run both sessions
 * of a participant on the same lab machine and browser profile, and do not clear
 * site data between sessions (session 2 reads the session-1 staircase values).
 */
(function () {
  "use strict";

  const NS = "ta:v1";
  const mem = {};               // fallback if localStorage is unavailable
  let storageOK = true;

  function lsGet(k) {
    try { const v = window.localStorage.getItem(k); return v == null ? (k in mem ? mem[k] : null) : v; }
    catch (e) { storageOK = false; return k in mem ? mem[k] : null; }
  }
  function lsSet(k, v) {
    mem[k] = v;
    try { window.localStorage.setItem(k, v); }
    catch (e) { storageOK = false; }
  }

  const PREFERRED = [
    "pid", "session", "run_id", "cb_cell", "width", "s_log", "trial_type", "phase", "block", "half",
    "trial_in_block", "trial_global", "mode", "context_mu", "anchor_T", "stair_id", "catch",
    "direction", "delta_log", "comp_ms", "anchor_first", "test1_ms", "test2_ms", "response_key",
    "chose_second", "correct", "rt_from_offset", "early_press", "probe_ms", "jitter_u", "repro_ms",
    "repro_start_latency", "anticipation", "timeout", "paused", "burn_in", "topup_ms",
    "topup_mean_log", "seq_samples", "sample_rate", "base_latency", "output_latency",
    "audio_start_ctx", "audio_start_perf", "ts_source", "stair_state", "rt", "response",
    "time_elapsed",
  ];

  const TA_SAVE = {
    pid: null, session: null, runId: null, header: {},

    init(pid, session, runId, header) {
      this.pid = pid; this.session = session; this.runId = runId; this.header = header || {};
      // probe storage
      try { window.localStorage.setItem(NS + ":probe", "1"); window.localStorage.removeItem(NS + ":probe"); }
      catch (e) { storageOK = false; }
      return storageOK;
    },
    storageOK() { return storageOK; },
    key(pid, session, suffix) { return `${NS}:${pid}:S${session}:${suffix}`; },

    nRows(pid, session) {
      return parseInt(lsGet(this.key(pid || this.pid, session || this.session, "nrows")) || "0", 10);
    },

    append(row) {
      const full = Object.assign({}, this.header, { run_id: this.runId, saved_at: new Date().toISOString() }, row);
      const n = this.nRows();
      lsSet(this.key(this.pid, this.session, "row:" + n), JSON.stringify(full));
      lsSet(this.key(this.pid, this.session, "nrows"), String(n + 1));
      if (window.jatos && typeof window.jatos.appendResultData === "function") {
        try { window.jatos.appendResultData(JSON.stringify(full) + "\n"); } catch (e) { /* keep going */ }
      }
    },

    rows(pid, session) {
      pid = pid || this.pid; session = session || this.session;
      const n = this.nRows(pid, session);
      const out = [];
      for (let i = 0; i < n; i++) {
        const v = lsGet(this.key(pid, session, "row:" + i));
        if (v) { try { out.push(JSON.parse(v)); } catch (e) { /* skip corrupt row */ } }
      }
      return out;
    },

    setProgress(obj) { lsSet(this.key(this.pid, this.session, "progress"), JSON.stringify(obj)); },
    getProgress(pid, session) {
      const v = lsGet(this.key(pid || this.pid, session || this.session, "progress"));
      return v ? JSON.parse(v) : null;
    },
    clearProgress() { lsSet(this.key(this.pid, this.session, "progress"), JSON.stringify({ done: true })); },

    setFinalStairs(deltas) { lsSet(this.key(this.pid, this.session, "final_stairs"), JSON.stringify(deltas)); },
    getFinalStairs(pid, session) {
      const v = lsGet(this.key(pid, session, "final_stairs"));
      return v ? JSON.parse(v) : null;
    },

    toCSV(rows) {
      rows = rows || this.rows();
      const keys = new Set();
      rows.forEach((r) => Object.keys(r).forEach((k) => keys.add(k)));
      const cols = PREFERRED.filter((k) => keys.has(k))
        .concat(Object.keys(this.header).filter((k) => keys.has(k) && !PREFERRED.includes(k)))
        .concat([...keys].filter((k) => !PREFERRED.includes(k) && !(k in this.header)).sort());
      const esc = (v) => {
        if (v === null || v === undefined) return "";
        if (typeof v === "object") v = JSON.stringify(v);
        v = String(v);
        return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      };
      return [cols.join(",")].concat(rows.map((r) => cols.map((c) => esc(r[c])).join(","))).join("\n");
    },

    filename(suffix) {
      const t = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      return `${this.pid}_S${this.session}_${suffix || "data"}_${t}.csv`;
    },

    download(pid, session) {
      pid = pid || this.pid; session = session || this.session;
      const csv = this.toCSV(this.rows(pid, session));
      const blob = new Blob([csv], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${pid}_s${session}_${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.csv`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },

    /*
     * Send the CSV to the Google Apps Script receiver (gdrive/Code.gs).
     * kind "partial": cumulative CSV after each block (replaces the previous partial in Drive).
     * kind "final":   the whole session (never overwritten in Drive).
     * Tries `gdrive_attempts` times and reads the receiver's {"ok":true} reply. If every try
     * fails, sends one unconfirmable no-cors request as a last resort and returns ok:false,
     * so the caller can offer the participant a download.
     */
    async gdrive(kind, extra) {
      const O = window.TA_CONFIG.online;
      const url = O.gdrive_url_effective || O.gdrive_url;
      const filename = `${this.pid}_s${this.session}${kind === "partial" ? "_partial" : ""}.csv`;
      if (!url) return { ok: false, reason: "no_url", filename };
      const body = JSON.stringify(Object.assign({
        kind, filename, csv: this.toCSV(), pid: this.pid, session: this.session, n_rows: this.nRows(),
      }, extra || {}));
      let last = "";
      for (let i = 0; i < (O.gdrive_attempts || 3); i++) {
        try {
          const r = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body, redirect: "follow" });
          const j = await r.json();
          if (j && j.ok) return { ok: true, saved: j.saved, attempts: i + 1, filename };
          last = (j && j.error) || ("HTTP " + r.status);
        } catch (e) {
          last = String(e);
        }
        await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
      }
      try {
        await fetch(url, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain;charset=utf-8" }, body });
      } catch (e) { /* nothing more to do */ }
      return { ok: false, reason: last, filename };
    },
  };

  window.TA_SAVE = TA_SAVE;
})();
