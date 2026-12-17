/*
 * main.js -- online version: participant landing page, consent, volume and headphone checks,
 * then the experiment built from the participant's trial list, with data saved to Google Drive.
 *
 * Participant links
 *   ?pid=P07                       session 1
 *   ?pid=P07&session=2&st=..&t=..  session 2 (shown at the end of session 1 and logged in Drive);
 *                                  st carries the session-1 staircase values, t the session-1 end time
 *
 * Testing parameters (never in participant links)
 *   debug=1             short real-time run, no 24-h gate
 *   sim=1&autostart=1   data-only simulation with the model observer (no sound)
 *   lambda=..&k=..      simulated-observer parameters (with sim=1)
 *   gdrive=URL          override the Drive receiver URL
 *   fresh=1             ignore a finished or unfinished run stored in this browser
 */
(function () {
  "use strict";

  const C = window.TA_CONFIG;
  const O = C.online;
  const P = new URLSearchParams(window.location.search);
  const SIM = P.get("sim") === "1";
  const DEBUG = P.get("debug") === "1";
  const FRESH = P.get("fresh") === "1";
  O.gdrive_url_effective = P.get("gdrive") || O.gdrive_url;

  if (SIM) {
    window.TA_SIM = {};
    Object.keys(C.sim).forEach((k) => { if (P.has(k)) window.TA_SIM[k] = parseFloat(P.get(k)); });
  }

  const $ = (id) => document.getElementById(id);
  let LIST = null, LIST_HASH = null, PID = null, SESSION = 1;
  let jsPsych = null, stairs = null, runId = null, stInit = "delta0";
  let s2Link = null, s2OpensAt = null;
  const email = O.contact_email;

  // ------------------------------------------------------------- landing ----
  function landing(html) { $("landing-body").innerHTML = html; }
  function contactLine() { return `<p>If you think this is a mistake, write to <a href="mailto:${email}">${email}</a>.</p>`; }

  function normalisePid(raw) {
    if (!raw) return null;
    raw = raw.trim().toUpperCase();
    const m = raw.match(/^P?0*(\d{1,3})$/);
    if (m) return "P" + String(parseInt(m[1], 10)).padStart(2, "0");
    return /^[A-Z0-9_-]{1,20}$/.test(raw) ? raw : null;
  }

  function isMobile() {
    const ua = navigator.userAgent || "";
    if (navigator.userAgentData && navigator.userAgentData.mobile) return true;
    // iPadOS reports itself as a Mac, but with a touch screen
    return /Mobi|Android|iPhone|iPad|iPod/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  }

  async function setup() {
    $("study-title").textContent = O.study_title;
    $("mode-note").textContent = SIM ? "SIMULATION MODE" : DEBUG ? "DEBUG MODE: shortened run, not for data" : "";
    PID = normalisePid(P.get("pid"));
    SESSION = parseInt(P.get("session") || "1", 10) === 2 ? 2 : 1;
    if (!PID) {
      landing(`<p>This page needs your personal study link, which looks like
        <code>${location.origin}${location.pathname}?pid=P07</code>.</p>${contactLine()}`);
      return;
    }
    if (O.block_mobile && !SIM && isMobile()) {
      landing("<p>This study needs a laptop or desktop computer with a keyboard and headphones. Please open your link on a computer.</p>");
      return;
    }
    let res;
    try { res = await fetch(`lists/${PID}_S${SESSION}.json`, { cache: "no-store" }); } catch (e) { res = null; }
    if (!res || !res.ok) {
      landing(`<p>We could not find the study for code <b>${PID}</b>, session ${SESSION}. Please check your link.</p>${contactLine()}`);
      return;
    }
    const text = await res.text();
    LIST = JSON.parse(text);
    LIST_HASH = await sha256(text);
    const problems = checkDesign(LIST.design);
    if (problems.length) {
      landing(`<p class="ta-bad">Configuration error (${problems.join(", ")}). The study cannot start.</p>${contactLine()}`);
      return;
    }
    TA_SAVE.init(PID, SESSION, null, {});

    // session 2: not before the gap has passed
    if (SESSION === 2 && !DEBUG && !SIM) {
      const t = parseInt(P.get("t") || "0", 10);
      const opens = t + O.min_hours_between_sessions * 3600e3;
      if (t > 0 && Date.now() < opens) {
        landing(`<p>Your second session opens on <b>${fmtTime(opens)}</b>, ${O.min_hours_between_sessions} hours after the first.</p>
          <p>Please come back then using the same link.</p>`);
        return;
      }
    }

    const prog = TA_SAVE.getProgress(PID, SESSION);
    if (prog && prog.done && !FRESH && !SIM) {
      landing(prog.note === "completed"
        ? `<p>You have already completed this session on this computer. Thank you!</p>${contactLine()}`
        : `<p>This session has already ended on this computer.</p>${contactLine()}`);
      return;
    }
    const canResume = !FRESH && prog && !prog.done && prog.next_trial_global > 1 && prog.next_trial_global <= LIST.n_main_trials;

    if (SIM && P.get("autostart") === "1") { start(false); return; }

    if (canResume) {
      landing(`<p>Welcome back. Your session stopped part-way through.</p>
        <p>Put your headphones on, make sure you will not be interrupted, and press <b>Continue</b>.
        You will first hear a short stream of tones.</p>
        <p class="ta-center"><button id="go" class="jspsych-btn">Continue</button></p>`);
      $("go").addEventListener("click", () => start(true));
      return;
    }

    const consent = TA_CONSENT.html.replace(/\{EMAIL\}/g, `<a href="mailto:${email}">${email}</a>`).replace(/\{IRB\}/g, TA_CONSENT.irb_number);
    const s2note = SESSION === 2 ? `<p><b>This is your second session</b> (about 50 minutes). The tasks are the same as last time.</p>` : "";
    landing(`${s2note}
      <div class="ta-consent">${consent}</div>
      <label class="ta-check"><input type="checkbox" id="agree"> I have read the information above, I am 18 or older, and I agree to take part.</label>
      <label class="ta-check"><input type="checkbox" id="ready"> I am on a computer with a keyboard, I have headphones on, and I can work for about 50 minutes without interruption.</label>
      <p class="ta-center"><button id="go" class="jspsych-btn" disabled>Start</button></p>`);
    const upd = () => { $("go").disabled = !($("agree").checked && $("ready").checked); };
    $("agree").addEventListener("change", upd);
    $("ready").addEventListener("change", upd);
    $("go").addEventListener("click", () => start(false));
  }

  function checkDesign(d) {
    const out = [];
    const D = C.design;
    if (d.mu_ms.S !== D.mu_ms.S || d.mu_ms.L !== D.mu_ms.L) out.push("context means");
    if (d.s_log.narrow !== D.s_log.narrow || d.s_log.wide !== D.s_log.wide) out.push("widths");
    if (JSON.stringify(d.anchors_ms) !== JSON.stringify(D.anchors_ms)) out.push("anchors");
    ["n_topup", "n_initial", "n_readapt"].forEach((k) => { if (d[k] !== D[k]) out.push(k); });
    return out;
  }

  async function sha256(text) {
    if (!window.crypto || !crypto.subtle) return "unavailable";
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function fmtTime(ms) {
    return new Date(ms).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  }

  // ---- staircase values carried in the session-2 link: st = deltas x 1000, ids sorted, "-"-joined
  function encodeStairs(deltas) {
    return Object.keys(deltas).sort().map((k) => Math.round(deltas[k] * 1000)).join("-");
  }
  function decodeStairs(st, ids) {
    if (!st) return null;
    const v = st.split("-").map((x) => parseInt(x, 10));
    const keys = ids.slice().sort();
    if (v.length !== keys.length || v.some((x) => !(x >= 10 && x <= 700))) return null;
    const out = {};
    keys.forEach((k, i) => (out[k] = v[i] / 1000));
    return out;
  }

  // --------------------------------------------------------------- start ----
  function start(resume) {
    if (!window.TA_AUDIO_CTX && !SIM) {
      try { window.TA_AUDIO_CTX = new AudioContext({ sampleRate: C.audio.sample_rate, latencyHint: "interactive" }); }
      catch (e) { window.TA_AUDIO_CTX = new AudioContext({ latencyHint: "interactive" }); }
      window.TA_AUDIO_CTX.resume();
    }
    runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const ids = [];
    LIST.blocks.forEach((b) => b.halves.forEach((h) => h.trials.forEach((t) => {
      if (!t.catch && t.stair_id && !ids.includes(t.stair_id)) ids.push(t.stair_id);
    })));
    let startDeltas = null;
    if (SESSION === 2) {
      startDeltas = decodeStairs(P.get("st"), ids);
      if (startDeltas) stInit = "link";
      else {
        startDeltas = TA_SAVE.getFinalStairs(PID, 1);
        stInit = startDeltas ? "this_browser" : "delta0";
      }
    }
    const header = {
      pid: PID, session: SESSION, cb_cell: LIST.cb_cell, width: LIST.width, s_log: LIST.s_log,
      list_file: `${PID}_S${SESSION}.json`, list_hash: LIST_HASH.slice(0, 16),
      generator_version: LIST.generator_version, config_version: C.version, jspsych_version: "8.4.0",
      consent_version: TA_CONSENT.version, stairs_init: stInit, setting: "online",
      user_agent: navigator.userAgent, screen: `${screen.width}x${screen.height}`, sim: SIM, debug: DEBUG,
    };
    TA_SAVE.init(PID, SESSION, runId, header);
    stairs = new TAStaircaseSet(ids, C.staircase, startDeltas);
    let from = 1;
    if (resume) {
      const prog = TA_SAVE.getProgress(PID, SESSION);
      if (prog && prog.stairs) stairs.restore(prog.stairs);
      from = prog ? prog.next_trial_global : 1;
    }

    $("landing").style.display = "none";
    if (!SIM) window.onbeforeunload = () => "The session is still running.";
    jsPsych = initJsPsych({
      display_element: "jspsych-target",
      on_data_update: (row) => TA_SAVE.append(row),
    });
    jsPsych.data.addProperties({ pid: PID, session: SESSION, run_id: runId });
    window.TA_JSPSYCH = jsPsych; // for automated tests
    const timeline = buildTimeline(resume, from);
    if (SIM) {
      jsPsych.simulate(timeline, "data-only").then(async () => {
        const r = await finalize("completed");
        window.TA_RESULT = r;
        window.TA_DONE = true;
      });
    } else {
      jsPsych.run(timeline);
    }
  }

  // Mark the session done, save to Drive, build the session-2 link. Returns the Drive result.
  async function finalize(note) {
    const deltas = stairs.finalDeltas();
    TA_SAVE.setFinalStairs(deltas);
    TA_SAVE.setProgress({ done: true, note, run_id: runId, updated: new Date().toISOString() });
    if (SESSION === 1 && note === "completed") {
      const t = Date.now();
      s2OpensAt = t + O.min_hours_between_sessions * 3600e3;
      s2Link = `${location.origin}${location.pathname}?pid=${PID}&session=2&st=${encodeStairs(deltas)}&t=${t}`;
    }
    const r = await TA_SAVE.gdrive("final", { s2_link: s2Link || "", note });
    TA_SAVE.append({ phase: "drive_save", drive_kind: "final", drive_ok: r.ok, drive_file: r.saved || r.filename, drive_reason: r.reason || "" });
    window.onbeforeunload = null;
    return r;
  }

  function partialSave(tag) {
    TA_SAVE.gdrive("partial", { note: tag }).then((r) => {
      TA_SAVE.append({ phase: "drive_save", drive_kind: "partial", drive_ok: r.ok, drive_reason: r.reason || "", note: tag });
    });
  }

  // ------------------------------------------------------------ schedules ----
  const T = C.timing;

  function streamSchedule(durs) {
    const s = [];
    durs.forEach((d, i) => {
      if (i > 0) s.push({ kind: "silence", ms: T.isi_ms, role: "isi" });
      s.push({ kind: "tone", ms: d, role: "context" });
    });
    s.push({ kind: "silence", ms: T.tail_ms, role: "tail" });
    return s;
  }

  function testSchedule(topups, tests) {
    const s = [];
    let t = 0;
    (topups || []).forEach((d, i) => {
      if (i > 0) { s.push({ kind: "silence", ms: T.isi_ms, role: "isi" }); t += T.isi_ms; }
      s.push({ kind: "tone", ms: d, role: "topup" }); t += d;
    });
    s.push({ kind: "silence", ms: T.pause_ms, role: "pause" });
    const ring = t + T.pause_ms / 2;
    if (tests.length === 2) {
      s.push({ kind: "tone", ms: tests[0], role: "test1" });
      s.push({ kind: "silence", ms: T.gap_ms, role: "gap" });
      s.push({ kind: "tone", ms: tests[1], role: "test2" });
    } else {
      s.push({ kind: "tone", ms: tests[0], role: "probe" });
    }
    s.push({ kind: "silence", ms: T.tail_ms, role: "tail" });
    return { schedule: s, ring_at_ms: ring };
  }

  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  const r3 = (x) => Math.round(x * 1000) / 1000;

  // ---------------------------------------------------------------- nodes ----
  const audioParams = () => ({
    freq_hz: C.audio.freq_hz, ramp_ms: C.audio.ramp_ms, amplitude: C.audio.amplitude,
    lead_ms: C.audio.cue_ms, response_timeout_ms: T.response_timeout_ms, go_delay_ms: T.go_delay_ms,
    too_early_ms: T.too_early_ms, feedback_ms: T.feedback_ms, repro_key: C.keys.reproduce,
    feedback_short: C.repro.feedback_short, feedback_long: C.repro.feedback_long, pause_key: C.keys.pause,
  });

  function screen(html, opts) {
    return Object.assign({
      type: jsPsychHtmlKeyboardResponse,
      stimulus: `<div class="ta-text">${html}</div>`,
      choices: [" "],
      data: { phase: "screen" },
    }, opts || {});
  }

  function endScreen(html, note, phase) {
    // saves (final, with a note) and stops the experiment, leaving a message on screen
    return screen(`${html}<p class="ta-small">Saving&hellip; please keep this window open.</p>`, {
      choices: "NO_KEYS", data: { phase },
      on_load: async () => {
        exitFs();
        const r = await finalize(note);
        if (!r.ok) TA_SAVE.download();
        jsPsych.abortExperiment(`<div class="ta-text">${html}<p class="ta-small">${r.ok ? "Saved. You can close this window." : fallbackHtml(r)}</p></div>`);
      },
    });
  }

  function exitFs() {
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) { /* ok */ }
  }

  function fallbackHtml(r) {
    return `<span class="ta-bad">We could not save your data online.</span> A file named
      <b>${r.filename.replace(".csv", "")}_&hellip;.csv</b> has been downloaded to your computer. Please email it to
      <a href="mailto:${email}">${email}</a>. Do not rename it.`;
  }

  function passiveNode(durs, meta, cue) {
    return Object.assign({ type: jsPsychToneTrial, mode: "passive", cue_text: cue || "LISTEN",
      schedule: streamSchedule(durs), meta, allow_pause: true, post_trial_gap: 300 }, audioParams());
  }

  function ifcNode(t, meta, opts) {
    return Object.assign({
      type: jsPsychToneTrial, mode: "2ifc", cue_text: "COMPARE",
      choices: [LIST.keys.first, LIST.keys.second], schedule: [], meta, post_trial_gap: T.iti_ms,
      on_start: (trial) => {
        const useStair = meta.phase === "main" && !t.catch;
        const delta = useStair ? stairs.get(t.stair_id).current() : t.delta_log;
        const comp = t.anchor_T * Math.exp(t.direction === "longer" ? delta : -delta);
        const tests = t.anchor_first ? [t.anchor_T, comp] : [comp, t.anchor_T];
        const sc = testSchedule(t.topup_ms, tests);
        trial.schedule = sc.schedule;
        trial.ring_at_ms = sc.ring_at_ms;
        trial.meta = Object.assign({}, trial.meta, { delta_log: r6(delta), comp_ms: r3(comp) });
      },
      on_finish: (data) => {
        if (meta.phase !== "main") return;
        if (!t.catch && !data.paused && !data.timeout && data.correct != null) stairs.get(t.stair_id).update(data.correct);
        if (!t.catch) {
          const s = stairs.get(t.stair_id).toJSON();
          data.stair_state = { delta: s.delta, run: s.run, reversals: s.reversals, n: s.n, init: s.initSource };
        }
        saveProgress(t.trial_global + 1);
      },
    }, audioParams(), opts || {});
  }

  function reproNode(t, meta, opts) {
    const sc = testSchedule(t.topup_ms, [t.probe_ms]);
    return Object.assign({
      type: jsPsychToneTrial, mode: "reproduce", cue_text: "REPRODUCE",
      schedule: sc.schedule, ring_at_ms: sc.ring_at_ms, meta, post_trial_gap: T.iti_ms,
      on_finish: () => { if (meta.phase === "main") saveProgress(t.trial_global + 1); },
    }, audioParams(), opts || {});
  }

  function saveProgress(next) {
    TA_SAVE.setProgress({ run_id: runId, next_trial_global: next, stairs: stairs.states(), updated: new Date().toISOString() });
  }

  let stopRequested = false;
  function pauseNode(readaptDurs, block) {
    const lastPaused = () => {
      const last = jsPsych.data.get().last(1).values()[0];
      return !!(last && last.paused === true);
    };
    return {
      conditional_function: lastPaused,
      timeline: [
        screen(`<h2>Paused</h2><p>Press <span class="ta-key">C</span> to continue.</p>
          <p>If you want to stop the session, press <span class="ta-key">Q</span>. What you have done so far will be saved.</p>`, {
          choices: [C.keys.pause_continue, C.keys.pause_abort], data: { phase: "pause" },
          on_finish: (d) => { stopRequested = jsPsych.pluginAPI.compareKeys(d.response, C.keys.pause_abort); },
        }),
        {
          conditional_function: () => stopRequested,
          timeline: [endScreen("<h2>Session stopped</h2><p>Thank you for your time.</p>", "stopped_by_participant", "stopped")],
        },
        passiveNode(readaptDurs, { phase: "readapt_after_pause", block: block.block, context: block.context, context_mu: block.context_mu }),
      ],
    };
  }

  function survey(spec) {
    if (!SIM) return Object.assign({ type: jsPsychSurveyHtmlForm }, spec);
    return { type: jsPsychHtmlKeyboardResponse, stimulus: "", data: spec.data, simulation_options: spec.simulation_options };
  }

  function yesNo(name, q) {
    return `<p>${q}<br><label><input type="radio" name="${name}" value="no" required> No</label>
      &nbsp; <label><input type="radio" name="${name}" value="yes"> Yes</label></p>`;
  }

  // ------------------------------------------------------- headphone check ----
  function headphoneCheck() {
    const H = O.headphone_check;
    let attempt = 0;
    const lastAttemptCorrect = () => jsPsych.data.get().filter({ phase: "headphone_check", hp_attempt: attempt }).filter({ correct: true }).count();
    const triplets = () => {
      const out = [];
      for (let i = 0; i < H.trials; i++) {
        const perm = [0, 1, 2].sort(() => Math.random() - 0.5);
        out.push({
          type: jsPsychHeadphoneCheck, mode: "triplet", quiet_pos: perm[0], antiphase_pos: perm[1],
          freq_hz: H.freq_hz, tone_ms: H.tone_ms, ramp_ms: H.ramp_ms, gap_ms: H.gap_ms,
          quiet_db: H.quiet_db, amplitude: H.amplitude, trial_label: `(${i + 1} of ${H.trials})`,
          data: { phase: "headphone_check" },
          on_start: (tr) => {
            if (attempt > 0) { const p2 = [0, 1, 2].sort(() => Math.random() - 0.5); tr.quiet_pos = p2[0]; tr.antiphase_pos = p2[1]; }
          },
          on_finish: (d) => { d.hp_attempt = attempt; },
        });
      }
      return out;
    };
    const passed = () => lastAttemptCorrect() >= H.pass;
    return [
      { type: jsPsychHeadphoneCheck, mode: "calibrate", cal_freq_hz: C.audio.freq_hz, amplitude: C.audio.amplitude, data: { phase: "volume" } },
      {
        timeline: [
          {
            timeline: [screen(`<h2>Headphone check</h2><p>Next you will hear ${H.trials} sets of three tones. In each set, click the tone
              that was the <b>quietest</b>. This checks that your headphones are working.</p>
              <p>Press <span class="ta-key">SPACE</span> to start.</p>`, { data: { phase: "headphone_intro" } })],
            conditional_function: () => attempt === 0,
          },
          {
            timeline: [screen(`<h2>Let's try that once more</h2><p>Please make sure your headphones are on and plugged in,
              and that the sound is coming through both ears.</p><p>Press <span class="ta-key">SPACE</span> to try again.</p>`, { data: { phase: "headphone_retry" } })],
            conditional_function: () => attempt > 0,
          },
          { timeline: triplets() },
        ],
        loop_function: () => {
          if (passed()) return false;
          attempt += 1;
          return attempt < H.attempts;
        },
      },
      {
        conditional_function: () => !passed(),
        timeline: [endScreen(`<h2>Thank you</h2><p>This study needs headphones, and the check suggests the sound is not
          reaching you through headphones. We are sorry we cannot continue.</p>${contactLine()}`, "headphone_check_failed", "headphone_fail")],
      },
    ];
  }

  // ------------------------------------------------------------- timeline ----
  function buildTimeline(resume, from) {
    const tl = [];
    const keyFirst = LIST.keys.first.toUpperCase(), keySecond = LIST.keys.second.toUpperCase();

    if (!SIM) tl.push({ type: jsPsychFullscreen, fullscreen_mode: true, message: "<div class='ta-text'><p>The study runs in full screen. Press the button to switch.</p></div>", button_label: "Full screen" });

    if (!resume) {
      tl.push(...headphoneCheck());

      tl.push(survey({
        preamble: "<div class='ta-text'><h2>A few questions</h2></div>",
        html: `<div class="ta-form">
          ${yesNo("hearing", "Do you have any known hearing difficulty?")}
          ${yesNo("tinnitus", "Do you experience tinnitus (ringing or buzzing in the ears)?")}
          ${yesNo("caffeine", "Have you had coffee, tea or another caffeinated drink in the last 2 hours?")}</div>`,
        button_label: "Continue",
        data: { phase: "screening" },
        simulation_options: { data: { response: { hearing: "no", tinnitus: "no", caffeine: "no" } } },
      }));
      const scr = () => jsPsych.data.get().filter({ phase: "screening" }).last(1).values()[0].response;
      tl.push({
        conditional_function: () => { const r = scr(); return r.hearing === "yes" || r.tinnitus === "yes"; },
        timeline: [endScreen(`<h2>Thank you</h2><p>This study is open only to people without hearing difficulties or tinnitus,
          because both change how short tones are heard. Thank you for your interest.</p>`, "screened_out_hearing", "screened_out")],
      });
      tl.push({
        conditional_function: () => scr().caffeine === "yes",
        timeline: [screen(`<h2>Please come back a little later</h2><p>Caffeine changes how we judge time, so please wait until 2 hours
          after your last caffeinated drink, then open the same link again.</p><p>You can close this window now.</p>`, {
          choices: "NO_KEYS", data: { phase: "caffeine_defer" },
          on_load: () => {
            window.onbeforeunload = null;
            exitFs();
            TA_SAVE.gdrive("partial", { note: "caffeine_defer" });
            jsPsych.abortExperiment(`<div class="ta-text"><h2>Please come back a little later</h2><p>Caffeine changes how we judge time, so please wait until 2 hours
              after your last caffeinated drink, then open the same link again.</p><p>You can close this window now.</p></div>`);
          },
        })],
      });

      tl.push(screen(`<h2>Your two tasks</h2>
        <p>On every trial you will first hear a few short tones. Just listen to them.</p>
        <p>Then the cross turns into a <span class="ta-cyan">ring</span>. The tones you hear while the ring is shown are the ones you judge.</p>
        <p>A word above the cross tells you which task comes next.</p><p>Press <span class="ta-key">SPACE</span>.</p>`));
      tl.push(screen(`<h2>COMPARE</h2>
        <p>While the ring is shown you hear <b>two</b> tones. Decide which one lasted longer.</p>
        <p><span class="ta-key">${keyFirst}</span> = the 1st was longer &nbsp;&nbsp; <span class="ta-key">${keySecond}</span> = the 2nd was longer</p>
        <p>Answer only after the second tone has ended. If unsure, make your best guess.</p><p>Press <span class="ta-key">SPACE</span>.</p>`));
      tl.push(screen(`<h2>REPRODUCE</h2>
        <p>While the ring is shown you hear <b>one</b> tone. Remember how long it lasted.</p>
        <p>When the ring turns <span class="ta-good">green</span>, press and hold <span class="ta-key">SPACE</span> for the same length of time, then release.</p>
        <p>Do not count; just try to match the duration. Wait for green before pressing.</p><p>Press <span class="ta-key">SPACE</span>.</p>`));
      tl.push(screen(`<h2>Before you start</h2>
        <p>The session has 4 parts. Each part starts with a stream of tones lasting up to a minute: just listen.
        There is a short rest in the middle of each part and a break between parts.</p>
        <p>Please stay in this window, keep the volume as it is, and avoid other noise. If you need to pause, press <span class="ta-key">ESC</span>.</p>
        <p>Next: a short practice. Press <span class="ta-key">SPACE</span>.</p>`));

      const pr = LIST.practice;
      const nPr = DEBUG ? 3 : 99;
      tl.push(screen("<h2>Practice 1: COMPARE</h2><p>You will be told whether you were right.</p><p>Press <span class=\"ta-key\">SPACE</span>.</p>"));
      pr.ifc.slice(0, nPr).forEach((t, i) => tl.push(ifcNode(t, { phase: "practice_ifc", practice_index: i + 1, anchor_T: t.anchor_T, direction: t.direction, anchor_first: t.anchor_first, context_mu: null }, { feedback: "2ifc" })));
      tl.push(screen("<h2>Practice 2: REPRODUCE</h2><p>You will be told roughly how close you were.</p><p>Press <span class=\"ta-key\">SPACE</span>.</p>"));
      pr.repro.slice(0, nPr).forEach((t, i) => tl.push(reproNode(t, { phase: "practice_repro", practice_index: i + 1, probe_nominal_ms: t.probe_ms, context_mu: null }, { feedback: "repro" })));
      tl.push(screen("<h2>Practice 3: both tasks</h2><p>Now the two tasks are mixed, as in the real session. Watch the word above the cross. No more feedback from here on.</p><p>Press <span class=\"ta-key\">SPACE</span>.</p>"));
      pr.mixed.slice(0, nPr).forEach((t, i) => {
        const meta = { phase: "practice_mixed", practice_index: i + 1, anchor_T: t.anchor_T, context_mu: pr.context_mu };
        tl.push(t.mode === "2ifc" ? ifcNode(t, Object.assign(meta, { direction: t.direction, anchor_first: t.anchor_first }))
          : reproNode(t, Object.assign(meta, { probe_nominal_ms: t.probe_ms, jitter_u: t.jitter_u })));
      });
      tl.push(screen("<h2>Practice finished</h2><p>The main part starts now. Press <span class=\"ta-key\">SPACE</span>.</p>"));
    } else {
      tl.push({ type: jsPsychHeadphoneCheck, mode: "calibrate", cal_freq_hz: C.audio.freq_hz, amplitude: C.audio.amplitude, data: { phase: "volume_resume" } });
      tl.push(screen(`<h2>Resuming</h2><p>We will continue where the session stopped, starting with a short listening stream.</p><p>Press <span class="ta-key">SPACE</span>.</p>`, { data: { phase: "resume", resume_from: from } }));
    }

    const nb = LIST.blocks.length;
    LIST.blocks.forEach((b, bi) => {
      const lastG = b.halves[1].trials[b.halves[1].trials.length - 1].trial_global;
      if (lastG < from) return;
      const firstG = b.halves[0].trials[0].trial_global;
      const resumingInside = from > firstG;
      const nInit = DEBUG ? C.debug.n_initial : b.initial_ms.length;

      tl.push(screen(`<h2>Part ${b.block} of ${nb}</h2><p>First you will hear a stream of tones. Just listen.</p><p>Press <span class="ta-key">SPACE</span> to start.</p>`, { data: { phase: "block_intro", block: b.block } }));
      tl.push(passiveNode(b.initial_ms.slice(0, nInit), { phase: "adapt", block: b.block, context: b.context, context_mu: b.context_mu, resumed: resumingInside }));

      b.halves.forEach((h) => {
        let trials = h.trials;
        if (DEBUG) trials = trials.slice(0, C.debug.trials_per_half);
        trials = trials.filter((t) => t.trial_global >= from);
        if (!trials.length) return;
        const halfStartsHere = trials[0] === h.trials[0];
        if (h.half === 2 && halfStartsHere && !(resumingInside && from === h.trials[0].trial_global)) {
          tl.push(screen(`<h2>Short rest</h2><p>Press <span class="ta-key">SPACE</span> when you are ready to go on.</p><p class="ta-small">The session continues by itself after one minute.</p>`, {
            trial_duration: DEBUG ? C.debug.rest_ms : T.mid_rest_max_ms, data: { phase: "mid_rest", block: b.block } }));
          const nRe = DEBUG ? C.debug.n_readapt : h.readapt_ms.length;
          tl.push(passiveNode(h.readapt_ms.slice(0, nRe), { phase: "readapt", block: b.block, context: b.context, context_mu: b.context_mu }));
        }
        const readaptForPause = (b.halves[1].readapt_ms || b.initial_ms.slice(0, C.design.n_readapt));
        trials.forEach((t) => {
          const meta = {
            phase: "main", block: b.block, half: h.half, trial_in_block: t.trial_in_block, trial_global: t.trial_global,
            context: b.context, context_mu: b.context_mu, anchor_T: t.anchor_T, stair_id: t.stair_id, catch: t.catch,
            direction: t.direction || null, anchor_first: t.anchor_first ?? null, jitter_u: t.jitter_u ?? null,
            probe_nominal_ms: t.probe_ms ?? null, burn_in: t.burn_in,
          };
          tl.push(t.mode === "2ifc" ? ifcNode(t, meta) : reproNode(t, meta));
          tl.push(pauseNode(readaptForPause.slice(0, DEBUG ? C.debug.n_readapt : undefined), b));
        });
      });

      if (bi < nb - 1) {
        tl.push(screen(`<h2>Break</h2><p>Part ${b.block} of ${nb} is done. Please rest for a minute.</p>`, {
          choices: "NO_KEYS", trial_duration: DEBUG ? C.debug.rest_ms : T.break_min_ms, data: { phase: "break", block: b.block },
          on_start: () => partialSave("after_block_" + b.block),
        }));
        tl.push(screen(`<p>Press <span class="ta-key">SPACE</span> when you are ready for part ${b.block + 1}.</p>`, { data: { phase: "break_end", block: b.block } }));
      }
    });

    tl.push(survey({
      preamble: "<div class='ta-text'><h2>Almost done</h2></div>",
      html: `<div class="ta-form"><p>Did you use any particular strategy for either task (for example, counting)?</p>
        <textarea name="strategy" rows="3" cols="60"></textarea>
        <p>Were you interrupted, or was anything distracting (noise, other windows)?</p><textarea name="interruptions" rows="2" cols="60"></textarea>
        <p>What headphones did you use (brand or type, if you know)?</p><input name="headphones" size="40">
        <p>Anything else you want to tell us?</p><textarea name="comments" rows="2" cols="60"></textarea></div>`,
      button_label: "Finish", data: { phase: "debrief" },
      simulation_options: { data: { response: { strategy: "", interruptions: "", headphones: "", comments: "" } } },
    }));
    if (!SIM) tl.push({ type: jsPsychFullscreen, fullscreen_mode: false });
    if (!SIM) tl.push(finalNode());
    return tl;
  }

  function finalNode() {
    return {
      type: jsPsychHtmlKeyboardResponse, choices: "NO_KEYS", data: { phase: "end" },
      stimulus: `<div class="ta-text" id="ta-final"><h2>Saving your data&hellip;</h2><p>Please keep this window open for a moment.</p></div>`,
      on_load: async () => {
        const r = await finalize("completed");
        const el = document.getElementById("ta-final");
        let html = "<h2>Thank you!</h2>";
        if (SESSION === 1) {
          html += `<p>Session 1 is complete.</p>
            <p><b>Your link for session 2</b> (please copy it and keep it; we will also email it to you):</p>
            <input class="ta-link" id="s2" readonly value="${s2Link}">
            <p class="ta-center"><button class="jspsych-btn" id="copy">Copy link</button></p>
            <p>Session 2 opens on <b>${fmtTime(s2OpensAt)}</b> (24 hours from now). Please do it within the following few days, again with headphones and no caffeine in the 2 hours before.</p>`;
        } else {
          html += `<p>You have completed both sessions of the study. We are grateful for your time.</p>`;
        }
        html += r.ok ? `<p class="ta-small">Your data have been saved. You can close this window.</p>` : `<p>${fallbackHtml(r)}</p>`;
        el.innerHTML = html;
        if (!r.ok) TA_SAVE.download();
        const copy = document.getElementById("copy");
        if (copy) copy.addEventListener("click", () => {
          const inp = document.getElementById("s2");
          inp.select();
          (navigator.clipboard ? navigator.clipboard.writeText(s2Link) : Promise.reject()).then(
            () => { copy.textContent = "Copied"; }, () => { document.execCommand("copy"); copy.textContent = "Copied"; });
        });
      },
    };
  }

  window.addEventListener("DOMContentLoaded", setup);
})();
