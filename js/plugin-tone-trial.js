/*
 * plugin-tone-trial.js -- jsPsych 8 plugin for the temporal-averaging experiment.
 *
 * One trial = one Web Audio buffer. Every tone and silence of the trial (context or
 * top-up tones, pause, test tones, gaps) is rendered sample by sample into a single
 * AudioBuffer and played with one AudioBufferSourceNode. Durations and gaps are
 * therefore exact to one sample whatever the browser's output latency is; latency
 * only shifts the whole sequence. Visual events and response windows are scheduled
 * from the audio clock (AudioContext.getOutputTimestamp), not from chains of timers.
 *
 * Modes
 *   passive    adaptation / re-adaptation streams and the level check; no response
 *   2ifc       "which of the two test tones was longer?" (two keys)
 *   reproduce  hold the space bar for as long as the probe lasted (silent reproduction)
 *
 * Escape ends the trial at once with paused = true; main.js then shows a pause screen.
 *
 * The plugin also implements simulate() for jsPsych's data-only simulation mode,
 * driven by the reduced-form observer of the paper (adaptation + optional prior).
 */
var jsPsychToneTrial = (function (jspsych) {
  "use strict";

  const PT = jspsych.ParameterType;

  const info = {
    name: "tone-trial",
    version: "1.0.0",
    parameters: {
      /** "passive" | "2ifc" | "reproduce" */
      mode: { type: PT.STRING, default: "passive" },
      /** Array of {kind: "tone"|"silence", ms: number, role: string}. Roles of test tones:
       *  "test1", "test2" (2ifc) or "probe" (reproduce). */
      schedule: { type: PT.COMPLEX, default: [] },
      freq_hz: { type: PT.FLOAT, default: 440 },
      ramp_ms: { type: PT.FLOAT, default: 5 },
      amplitude: { type: PT.FLOAT, default: 0.25 },
      /** Text shown above the fixation cross, e.g. COMPARE / REPRODUCE / LISTEN */
      cue_text: { type: PT.HTML_STRING, default: "" },
      /** Cue + fixation time before the first sample of the buffer is heard */
      lead_ms: { type: PT.INT, default: 500 },
      /** Time from buffer start at which the cross becomes the cyan ring (null = never) */
      ring_at_ms: { type: PT.FLOAT, default: null },
      /** 2ifc keys: [key meaning "1st was longer", key meaning "2nd was longer"] */
      choices: { type: PT.KEYS, default: ["f", "j"] },
      response_timeout_ms: { type: PT.INT, default: 4000 },
      go_delay_ms: { type: PT.INT, default: 500 },
      too_early_ms: { type: PT.INT, default: 1000 },
      repro_key: { type: PT.STRING, default: " " },
      /** null | "2ifc" | "repro"  (practice only) */
      feedback: { type: PT.STRING, default: null },
      feedback_ms: { type: PT.INT, default: 800 },
      feedback_short: { type: PT.FLOAT, default: 0.8 },
      feedback_long: { type: PT.FLOAT, default: 1.25 },
      allow_pause: { type: PT.BOOL, default: true },
      pause_key: { type: PT.STRING, default: "Escape" },
      /** Extra fields copied into the trial's data (block, anchor, staircase id, ...) */
      meta: { type: PT.OBJECT, default: {} },
    },
    data: {
      mode: { type: PT.STRING },
      test1_ms: { type: PT.FLOAT },
      test2_ms: { type: PT.FLOAT },
      probe_ms: { type: PT.FLOAT },
      topup_ms: { type: PT.COMPLEX },
      topup_mean_log: { type: PT.FLOAT },
      seq_samples: { type: PT.COMPLEX },
      response_key: { type: PT.STRING },
      chose_second: { type: PT.BOOL },
      correct: { type: PT.BOOL },
      rt_from_offset: { type: PT.FLOAT },
      early_press: { type: PT.BOOL },
      n_early_press: { type: PT.INT },
      repro_ms: { type: PT.FLOAT },
      repro_start_latency: { type: PT.FLOAT },
      anticipation: { type: PT.BOOL },
      timeout: { type: PT.BOOL },
      paused: { type: PT.BOOL },
      sample_rate: { type: PT.INT },
      base_latency: { type: PT.FLOAT },
      output_latency: { type: PT.FLOAT },
      audio_start_ctx: { type: PT.FLOAT },
      audio_start_perf: { type: PT.FLOAT },
      ts_source: { type: PT.STRING },
      simulated: { type: PT.BOOL },
    },
  };

  // ------------------------------------------------------------ helpers ----
  function layout(schedule, sr) {
    let pos = 0;
    const els = schedule.map((e) => {
      const n = Math.max(0, Math.round((e.ms * sr) / 1000));
      const el = { kind: e.kind, role: e.role || e.kind, ms_nominal: e.ms, n, start: pos, end: pos + n };
      pos += n;
      return el;
    });
    return { els, total: pos };
  }

  function summarise(lay, sr) {
    const ms = (n) => Math.round((n / sr) * 1000 * 1000) / 1000; // 3 decimals
    const find = (role) => lay.els.find((e) => e.role === role);
    const t1 = find("test1"), t2 = find("test2"), pr = find("probe");
    const tops = lay.els.filter((e) => e.kind === "tone" && e.role === "topup");
    const lastTest = t2 || pr || null;
    const topupMs = tops.map((e) => ms(e.n));
    return {
      test1_ms: t1 ? ms(t1.n) : null,
      test2_ms: t2 ? ms(t2.n) : null,
      probe_ms: pr ? ms(pr.n) : null,
      topup_ms: topupMs.length ? topupMs : null,
      topup_mean_log: topupMs.length ? topupMs.reduce((a, b) => a + Math.log(b), 0) / topupMs.length : null,
      seq_samples: lay.els.map((e) => e.n),
      last_test_end_s: lastTest ? lastTest.end / sr : null,
      total_s: lay.total / sr,
    };
  }

  function render(ctx, lay, freq, rampMs, amp) {
    const sr = ctx.sampleRate;
    const buf = ctx.createBuffer(1, Math.max(1, lay.total), sr);
    const d = buf.getChannelData(0);
    const nr = Math.max(1, Math.round((rampMs * sr) / 1000));
    const w = (2 * Math.PI * freq) / sr;
    lay.els.forEach((e) => {
      if (e.kind !== "tone" || e.n === 0) return;
      const r = Math.min(nr, Math.floor(e.n / 2));
      for (let i = 0; i < e.n; i++) {
        let g = 1;
        if (i < r) g = 0.5 * (1 - Math.cos((Math.PI * i) / r));
        else if (i >= e.n - r) g = 0.5 * (1 - Math.cos((Math.PI * (e.n - 1 - i)) / r));
        d[e.start + i] = amp * g * Math.sin(w * i);
      }
    });
    return buf;
  }

  function makeClock(ctx) {
    let ts = null;
    try { ts = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null; } catch (e) { ts = null; }
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      return { src: "outputTimestamp", toPerf: (t) => ts.performanceTime + (t - ts.contextTime) * 1000 };
    }
    const now = performance.now();
    const ct = ctx.currentTime;
    const lat = ctx.outputLatency || ctx.baseLatency || 0;
    return { src: "currentTime+latency", toPerf: (t) => now + (t - ct) * 1000 + lat * 1000 };
  }

  function norm(k) {
    if (k === " " || k === "space" || k === "Spacebar") return " ";
    return typeof k === "string" && k.length === 1 ? k.toLowerCase() : k;
  }

  function randn() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  // ------------------------------------------------------------- plugin ----
  class ToneTrialPlugin {
    constructor(jsPsych) {
      this.jsPsych = jsPsych;
    }

    trial(display_element, trial, on_load) {
      const ctx = window.TA_AUDIO_CTX;
      if (!ctx) throw new Error("tone-trial: window.TA_AUDIO_CTX is not set (main.js creates it on Start)");
      const api = this.jsPsych.pluginAPI;
      const sr = ctx.sampleRate;
      const lay = layout(trial.schedule, sr);
      const sum = summarise(lay, sr);
      const buffer = render(ctx, lay, trial.freq_hz, trial.ramp_ms, trial.amplitude);
      const keys = trial.choices.map(norm);
      const reproKey = norm(trial.repro_key);

      display_element.innerHTML =
        `<div class="ta-stage"><div class="ta-cue">${trial.cue_text || ""}</div>` +
        `<div id="ta-fix" class="ta-fix">+</div><div id="ta-prompt" class="ta-prompt"></div></div>`;
      const fix = display_element.querySelector("#ta-fix");
      const prompt = display_element.querySelector("#ta-prompt");

      const st = {
        phase: "sound", key: null, keyTs: null, earlyN: 0, anticipation: false,
        downTs: null, upTs: null, goPaint: null, goPerf: null, timeout: false, paused: false,
        offPerf: null, ended: false,
      };
      let src = null, clock = null, t0 = null;

      const self = this;
      const end = (extra) => {
        if (st.ended) return;
        st.ended = true;
        document.removeEventListener("keydown", onDown, true);
        document.removeEventListener("keyup", onUp, true);
        api.clearAllTimeouts();
        if (src) { try { src.stop(); } catch (e) { /* already stopped */ } try { src.disconnect(); } catch (e) { /* ok */ } }
        const data = Object.assign({}, trial.meta, {
          mode: trial.mode,
          test1_ms: sum.test1_ms, test2_ms: sum.test2_ms, probe_ms: sum.probe_ms,
          topup_ms: sum.topup_ms, topup_mean_log: sum.topup_mean_log, seq_samples: sum.seq_samples,
          sample_rate: sr, base_latency: ctx.baseLatency ?? null, output_latency: ctx.outputLatency ?? null,
          audio_start_ctx: t0, audio_start_perf: clock ? clock.toPerf(t0) : null,
          ts_source: clock ? clock.src : null,
          early_press: st.earlyN > 0, n_early_press: st.earlyN,
          anticipation: st.anticipation, timeout: st.timeout, paused: st.paused, simulated: false,
        }, extra || {});
        self.jsPsych.finishTrial(data);
      };

      const at = (perf, fn) => api.setTimeout(fn, Math.max(0, perf - performance.now()));

      function finish2ifc() {
        const longer = sum.test1_ms > sum.test2_ms ? 1 : 2;
        let extra = { response_key: null, chose_second: null, correct: null, rt_from_offset: null };
        if (st.key != null) {
          const chose = st.key === keys[1] ? 2 : 1;
          extra = {
            response_key: st.key, chose_second: chose === 2, correct: chose === longer,
            rt_from_offset: Math.round((st.keyTs - st.offPerf) * 1000) / 1000,
          };
        }
        if (trial.feedback === "2ifc" && st.key != null) {
          showFeedback(extra.correct ? "Correct" : "Incorrect", extra.correct ? "ta-good" : "ta-bad", () => end(extra));
        } else end(extra);
      }

      function finishRepro() {
        const extra = { repro_ms: null, repro_start_latency: null };
        if (st.downTs != null && st.upTs != null) {
          extra.repro_ms = Math.round((st.upTs - st.downTs) * 1000) / 1000;
          const goT = st.goPaint != null ? st.goPaint : st.goPerf;
          extra.repro_start_latency = Math.round((st.downTs - goT) * 1000) / 1000;
        }
        if (trial.feedback === "repro" && extra.repro_ms != null) {
          const r = extra.repro_ms / sum.probe_ms;
          const msg = r < trial.feedback_short ? "Too short" : r > trial.feedback_long ? "Too long" : "About right";
          showFeedback(msg, msg === "About right" ? "ta-good" : "ta-bad", () => end(extra));
        } else end(extra);
      }

      function showFeedback(text, cls, then) {
        fix.className = "ta-fix";
        fix.textContent = "+";
        prompt.innerHTML = `<span class="${cls}">${text}</span>`;
        api.setTimeout(then, trial.feedback_ms);
      }

      function onDown(e) {
        if (st.ended) return;
        const k = norm(e.key);
        if (trial.allow_pause && e.key === trial.pause_key) {
          e.preventDefault();
          st.paused = true;
          end({});
          return;
        }
        if (k === " ") e.preventDefault();
        if (trial.mode === "2ifc") {
          if (!keys.includes(k)) return;
          if (st.phase === "respond" && st.key == null) {
            st.key = k;
            st.keyTs = e.timeStamp;
            st.phase = "done";
            finish2ifc();
          } else if (st.phase === "sound") {
            st.earlyN += 1;
          }
        } else if (trial.mode === "reproduce") {
          if (k !== reproKey || e.repeat) return;
          if (st.phase === "sound") {
            st.anticipation = true;
          } else if (st.phase === "go" && st.downTs == null) {
            st.downTs = e.timeStamp;
            fix.classList.add("ta-holding");
          }
        }
      }

      function onUp(e) {
        if (st.ended || trial.mode !== "reproduce") return;
        const k = norm(e.key);
        if (k !== reproKey) return;
        e.preventDefault();
        if (st.phase === "go" && st.downTs != null && st.upTs == null) {
          st.upTs = e.timeStamp;
          st.phase = "done";
          finishRepro();
        }
      }

      const start = () => {
        src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        t0 = ctx.currentTime + trial.lead_ms / 1000;
        src.start(t0);
        clock = makeClock(ctx);
        document.addEventListener("keydown", onDown, true);
        document.addEventListener("keyup", onUp, true);
        on_load();

        if (trial.ring_at_ms != null) {
          at(clock.toPerf(t0 + trial.ring_at_ms / 1000), () => {
            fix.textContent = "";
            fix.classList.add("ta-ring");
          });
        }

        if (trial.mode === "passive") {
          at(clock.toPerf(t0 + sum.total_s) + 100, () => end({}));
        } else if (trial.mode === "2ifc") {
          st.offPerf = clock.toPerf(t0 + sum.last_test_end_s);
          at(st.offPerf, () => {
            if (st.ended) return;
            st.phase = "respond";
            prompt.innerHTML =
              `Which tone was longer?<br><span class="ta-key">${labelKey(keys[0])}</span> 1st ` +
              `&nbsp;&nbsp; 2nd <span class="ta-key">${labelKey(keys[1])}</span>`;
            api.setTimeout(() => {
              if (st.phase === "respond") { st.timeout = true; st.phase = "done"; finish2ifc(); }
            }, trial.response_timeout_ms);
          });
        } else if (trial.mode === "reproduce") {
          const goPerf = clock.toPerf(t0 + sum.last_test_end_s) + trial.go_delay_ms;
          at(goPerf, () => {
            if (st.ended) return;
            if (st.anticipation) {
              st.phase = "done";
              prompt.innerHTML = `<span class="ta-bad">Too early &mdash; wait for the green ring</span>`;
              api.setTimeout(() => end({ repro_ms: null, repro_start_latency: null }), trial.too_early_ms);
              return;
            }
            st.phase = "go";
            st.goPerf = performance.now();
            fix.classList.add("ta-go");
            prompt.innerHTML = "Hold <span class=\"ta-key\">SPACE</span> for as long as the last tone lasted";
            requestAnimationFrame((ts) => { st.goPaint = ts; });
            api.setTimeout(() => {
              if (st.phase === "go") { st.timeout = true; st.phase = "done"; finishRepro(); }
            }, trial.response_timeout_ms);
          });
        }
      };

      if (ctx.state !== "running") {
        ctx.resume().then(start, start);
      } else {
        start();
      }
    }

    // -------------------------------------------------------- simulation ----
    simulate(trial, simulation_mode, simulation_options, load_callback) {
      const sr = (window.TA_AUDIO_CTX && window.TA_AUDIO_CTX.sampleRate) || 48000;
      const lay = layout(trial.schedule, sr);
      const sum = summarise(lay, sr);
      const o = Object.assign({}, (window.TA_CONFIG && window.TA_CONFIG.sim) || {}, window.TA_SIM || {});
      const mu = trial.meta && trial.meta.context_mu ? Math.log(trial.meta.context_mu) : null;
      const m = (L) => {
        if (mu == null) return L;
        const x = L - mu;
        const adapted = L + o.lambda * (x / o.q) * Math.exp(-(x * x) / (2 * o.q * o.q));
        return (1 - o.k) * adapted + o.k * mu;
      };
      const data = Object.assign({}, trial.meta, {
        mode: trial.mode,
        test1_ms: sum.test1_ms, test2_ms: sum.test2_ms, probe_ms: sum.probe_ms,
        topup_ms: sum.topup_ms, topup_mean_log: sum.topup_mean_log, seq_samples: sum.seq_samples,
        sample_rate: sr, base_latency: null, output_latency: null, audio_start_ctx: null,
        audio_start_perf: null, ts_source: "simulated",
        early_press: false, n_early_press: 0, anticipation: false, timeout: false, paused: false,
        simulated: true,
      });
      const keys = trial.choices.map(norm);
      if (trial.mode === "2ifc") {
        if (Math.random() < o.p_timeout) {
          Object.assign(data, { timeout: true, response_key: null, chose_second: null, correct: null, rt_from_offset: null });
        } else {
          let second;
          if (Math.random() < o.lapse) second = Math.random() < 0.5;
          else {
            const z1 = m(Math.log(sum.test1_ms)) + o.sigma_2ifc * randn();
            const z2 = m(Math.log(sum.test2_ms)) + o.sigma_2ifc * randn();
            second = z2 > z1;
          }
          const longer = sum.test1_ms > sum.test2_ms ? 1 : 2;
          Object.assign(data, {
            response_key: second ? keys[1] : keys[0], chose_second: second,
            correct: (second ? 2 : 1) === longer, rt_from_offset: 400 + 200 * Math.random(),
          });
        }
      } else if (trial.mode === "reproduce") {
        const r = Math.random();
        if (r < o.p_anticipation) {
          Object.assign(data, { anticipation: true, repro_ms: null, repro_start_latency: null });
        } else if (r < o.p_anticipation + o.p_timeout) {
          Object.assign(data, { timeout: true, repro_ms: null, repro_start_latency: null });
        } else {
          const L = m(Math.log(sum.probe_ms)) + o.motor_bias + o.sigma_repro * randn();
          Object.assign(data, { repro_ms: Math.round(Math.exp(L) * 1000) / 1000, repro_start_latency: 300 + 200 * Math.random() });
        }
      }
      Object.assign(data, (simulation_options && simulation_options.data) || {});
      load_callback();
      this.jsPsych.finishTrial(data);
    }
  }

  function labelKey(k) {
    return k === " " ? "SPACE" : String(k).toUpperCase();
  }

  ToneTrialPlugin.info = info;
  // exposed for tools/loopback_test.html, which must render sound exactly as trials do
  ToneTrialPlugin.layout = layout;
  ToneTrialPlugin.summarise = summarise;
  ToneTrialPlugin.render = render;
  ToneTrialPlugin.makeClock = makeClock;
  return ToneTrialPlugin;
})(jsPsychModule);
