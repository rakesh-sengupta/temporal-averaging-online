/*
 * config.js -- every parameter of the experiment in one place.
 *
 * Duration parameters of the DESIGN (context means, widths, anchors, tone counts)
 * live in tools/make_lists.py and are written into every list file. The block
 * below must match them; main.js refuses to run a list whose design differs.
 */
window.TA_CONFIG = {
  version: "1.0.0",

  design: {
    mu_ms: { S: 250.0, L: 750.0 },
    s_log: { narrow: 0.14, wide: 0.36 },
    anchors_ms: [250.0, 433.0, 750.0],
    n_topup: 4,
    n_initial: 40,
    n_readapt: 12,
  },

  audio: {
    freq_hz: 440,
    ramp_ms: 5,              // raised-cosine on- and off-ramps, inside the tone duration
    amplitude: 0.25,         // linear, of full scale; the level is set on the machine
    sample_rate: 48000,      // requested; the browser may refuse, the actual rate is logged
    cue_ms: 500,             // task cue + fixation before the first sound
  },

  timing: {
    isi_ms: 300,             // between context / top-up tones
    pause_ms: 600,           // top-up -> first test tone
    gap_ms: 700,             // between 2IFC intervals
    tail_ms: 50,             // silence at end of buffer
    go_delay_ms: 500,        // probe offset -> go cue (reproduction)
    response_timeout_ms: 4000,
    iti_ms: 900,
    too_early_ms: 1000,
    feedback_ms: 800,
    mid_rest_max_ms: 60000,
    break_min_ms: 60000,
  },

  keys: {
    reproduce: " ",          // hold the space bar
    pause: "Escape",
    pause_continue: "c",
    pause_abort: "q",
  },

  staircase: {
    delta0: 0.20,            // log ratio at start of session 1
    step: 1.26,              // multiplicative; x step after an error, / step after 2 correct
    min: 0.02,
    max: 0.60,
  },

  repro: {
    min_ms: 80,              // used by the analysis, logged here for reference
    max_ms: 2500,
    feedback_short: 0.8,     // practice only: R/d below this -> "too short"
    feedback_long: 1.25,     // practice only: R/d above this -> "too long"
  },

  online: {
    // URL of the Google Apps Script web app (gdrive/Code.gs), ending in /exec.
    // Empty = no Drive saving (only the local CSV fallback). Can be overridden in the URL
    // with ?gdrive=... for testing.
    gdrive_url: "https://script.google.com/macros/s/AKfycbxljAdfbA55vjPM9VSOY5R6Xg9r4sUfK6z7Sdyp-7Ot7xAKi64vT4GQJ_l5PjiASwie4Q/exec",
    gdrive_attempts: 3,          // tries per upload before falling back to a download
    contact_email: "rakesh.sengupta@krea.edu.in",
    study_title: "How we judge the duration of sounds",
    min_hours_between_sessions: 24,
    headphone_check: {           // Woods, Siegel, Traer & McDermott (2017)
      trials: 6,
      pass: 5,                   // correct out of `trials`
      attempts: 2,               // a second full attempt is allowed after a failure
      freq_hz: 200,
      tone_ms: 1000,
      ramp_ms: 100,
      gap_ms: 500,
      quiet_db: -6,
      amplitude: 0.25,
    },
    block_mobile: true,
  },

  // Debug mode (?debug=1): a short real-time run for checking the procedure.
  debug: {
    trials_per_half: 3,
    n_initial: 6,
    n_readapt: 3,
    rest_ms: 3000,
  },

  // Simulated observer (?sim=1). Parameters can be overridden in the URL,
  // e.g. ?sim=1&lambda=0.06&k=0. Reduced form of the paper, eq. (13) plus prior.
  sim: {
    lambda: 0.05,            // adaptation (repulsion) strength, log units
    q: 0.42,                 // half-width of the adaptation profile, log units
    k: 0.0,                  // prior weight (central tendency)
    sigma_2ifc: 0.08,        // per-interval internal noise, log units
    sigma_repro: 0.12,       // reproduction noise, log units
    motor_bias: 0.0,         // log units
    lapse: 0.02,
    p_timeout: 0.005,
    p_anticipation: 0.005,
  },
};
