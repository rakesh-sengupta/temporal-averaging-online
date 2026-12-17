/*
 * plugin-headphone-check.js -- volume calibration and the antiphase headphone check
 * of Woods, Siegel, Traer & McDermott (2017), Attention, Perception, & Psychophysics, 79, 2064-2072.
 *
 * mode "calibrate": a Play button repeats a tone at the experiment's own level; the participant
 *                   sets a comfortable volume, then presses Continue.
 * mode "triplet":   three 200 Hz tones; one is 6 dB quieter (the correct answer), one is in
 *                   antiphase between the ears (it sounds quietest over loudspeakers, not over
 *                   headphones), one is the standard. The participant clicks the quietest.
 *                   The buttons unlock when the sound ends.
 *
 * Uses window.TA_AUDIO_CTX, created by main.js on the participant's first click.
 */
var jsPsychHeadphoneCheck = (function (jspsych) {
  "use strict";
  const PT = jspsych.ParameterType;

  const info = {
    name: "headphone-check",
    version: "1.0.0",
    parameters: {
      mode: { type: PT.STRING, default: "triplet" },
      /** triplet: position (0-2) of the 6 dB quieter in-phase tone (the correct answer) */
      quiet_pos: { type: PT.INT, default: 0 },
      /** triplet: position (0-2) of the antiphase tone */
      antiphase_pos: { type: PT.INT, default: 1 },
      freq_hz: { type: PT.FLOAT, default: 200 },
      tone_ms: { type: PT.FLOAT, default: 1000 },
      ramp_ms: { type: PT.FLOAT, default: 100 },
      gap_ms: { type: PT.FLOAT, default: 500 },
      quiet_db: { type: PT.FLOAT, default: -6 },
      amplitude: { type: PT.FLOAT, default: 0.25 },
      /** calibrate: tone frequency and duration (the experiment's own tone) */
      cal_freq_hz: { type: PT.FLOAT, default: 440 },
      cal_ms: { type: PT.FLOAT, default: 1500 },
      trial_label: { type: PT.STRING, default: "" },
    },
    data: {
      mode: { type: PT.STRING },
      quiet_pos: { type: PT.INT },
      antiphase_pos: { type: PT.INT },
      response: { type: PT.INT },
      correct: { type: PT.BOOL },
      rt: { type: PT.FLOAT },
      n_plays: { type: PT.INT },
    },
  };

  function tone(ctx, n, freq, ramp, amp) {
    const sr = ctx.sampleRate;
    const out = new Float32Array(n);
    const r = Math.min(Math.round((ramp * sr) / 1000), Math.floor(n / 2));
    for (let i = 0; i < n; i++) {
      let g = 1;
      if (i < r) g = 0.5 * (1 - Math.cos((Math.PI * i) / r));
      else if (i >= n - r) g = 0.5 * (1 - Math.cos((Math.PI * (n - 1 - i)) / r));
      out[i] = amp * g * Math.sin((2 * Math.PI * freq * i) / sr);
    }
    return out;
  }

  class HeadphoneCheckPlugin {
    constructor(jsPsych) { this.jsPsych = jsPsych; }

    trial(display_element, trial, on_load) {
      const ctx = window.TA_AUDIO_CTX;
      const sr = ctx.sampleRate;
      let src = null;
      const self = this;
      const stop = () => { if (src) { try { src.stop(); } catch (e) { /* done */ } src = null; } };

      if (trial.mode === "calibrate") {
        let plays = 0;
        display_element.innerHTML = `<div class="ta-text">
          <h2>Set your volume</h2>
          <p>Put on your headphones. Press <b>Play</b> and set your computer's volume so that the tone is
          clearly audible and comfortable. You can play it as often as you like.</p>
          <p>Please do not change the volume again after this step.</p>
          <p class="ta-center"><button class="jspsych-btn" id="hp-play">Play</button>
          &nbsp; <button class="jspsych-btn" id="hp-done" disabled>Continue</button></p></div>`;
        const n = Math.round((trial.cal_ms * sr) / 1000);
        display_element.querySelector("#hp-play").addEventListener("click", () => {
          stop();
          const b = ctx.createBuffer(1, n, sr);
          b.copyToChannel(tone(ctx, n, trial.cal_freq_hz, 20, trial.amplitude), 0);
          src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination);
          if (ctx.state !== "running") ctx.resume();
          src.start();
          plays += 1;
          display_element.querySelector("#hp-done").disabled = false;
        });
        display_element.querySelector("#hp-done").addEventListener("click", () => {
          stop();
          self.jsPsych.finishTrial({ mode: "calibrate", n_plays: plays });
        });
        on_load();
        return;
      }

      // ---- triplet
      const nT = Math.round((trial.tone_ms * sr) / 1000);
      const nG = Math.round((trial.gap_ms * sr) / 1000);
      const lead = Math.round(0.3 * sr);
      const total = lead + 3 * nT + 2 * nG;
      const buf = ctx.createBuffer(2, total, sr);
      const L = new Float32Array(total), R = new Float32Array(total);
      const quiet = Math.pow(10, trial.quiet_db / 20);
      for (let k = 0; k < 3; k++) {
        const amp = trial.amplitude * (k === trial.quiet_pos ? quiet : 1);
        const t = tone(ctx, nT, trial.freq_hz, trial.ramp_ms, amp);
        const off = lead + k * (nT + nG);
        const anti = k === trial.antiphase_pos ? -1 : 1;
        for (let i = 0; i < nT; i++) { L[off + i] = t[i]; R[off + i] = anti * t[i]; }
      }
      buf.copyToChannel(L, 0);
      buf.copyToChannel(R, 1);

      display_element.innerHTML = `<div class="ta-text">
        <h2>Headphone check ${trial.trial_label}</h2>
        <p>You will hear three tones. Which one was the <b>quietest</b>?</p>
        <p class="ta-center ta-hp-buttons">
          <button class="jspsych-btn" data-k="0" disabled>1</button>
          <button class="jspsych-btn" data-k="1" disabled>2</button>
          <button class="jspsych-btn" data-k="2" disabled>3</button></p>
        <p class="ta-small ta-center" id="hp-status">Listen&hellip;</p></div>`;
      const buttons = [...display_element.querySelectorAll("button[data-k]")];
      src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination);
      const go = () => {
        src.start();
        const endMs = (total / sr) * 1000 + 100;
        this.jsPsych.pluginAPI.setTimeout(() => {
          buttons.forEach((b) => (b.disabled = false));
          display_element.querySelector("#hp-status").textContent = "Click 1, 2 or 3.";
          const t0 = performance.now();
          buttons.forEach((b) => b.addEventListener("click", () => {
            const resp = parseInt(b.dataset.k, 10);
            stop();
            self.jsPsych.finishTrial({
              mode: "triplet", quiet_pos: trial.quiet_pos, antiphase_pos: trial.antiphase_pos,
              response: resp, correct: resp === trial.quiet_pos, rt: Math.round(performance.now() - t0),
            });
          }));
        }, endMs);
      };
      on_load();
      if (ctx.state !== "running") ctx.resume().then(go, go); else go();
    }

    simulate(trial, simulation_mode, simulation_options, load_callback) {
      const d = trial.mode === "calibrate"
        ? { mode: "calibrate", n_plays: 1 }
        : { mode: "triplet", quiet_pos: trial.quiet_pos, antiphase_pos: trial.antiphase_pos,
            response: trial.quiet_pos, correct: true, rt: 900 };
      Object.assign(d, (simulation_options && simulation_options.data) || {});
      load_callback();
      this.jsPsych.finishTrial(d);
    }
  }
  HeadphoneCheckPlugin.info = info;
  return HeadphoneCheckPlugin;
})(jsPsychModule);
