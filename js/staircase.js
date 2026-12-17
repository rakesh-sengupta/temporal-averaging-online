/*
 * staircase.js -- 1-up-2-down staircases on the log ratio delta = |ln(comparison / anchor)|.
 *
 * The staircases only place stimuli. Thresholds are estimated afterwards by a
 * maximum-likelihood fit to every trial (analysis/analyse.py), not from reversals.
 */
(function () {
  "use strict";

  class TAStaircase {
    constructor(id, opts) {
      this.id = id;
      this.step = opts.step;
      this.min = opts.min;
      this.max = opts.max;
      this.delta = opts.delta0;
      this.run = 0;            // consecutive correct responses since the last change
      this.lastDir = null;     // "up" | "down"
      this.reversals = 0;
      this.n = 0;
      this.history = [];       // [delta, correct] per completed trial
      this.initSource = opts.initSource || "delta0";
    }

    current() {
      return this.delta;
    }

    update(correct) {
      this.n += 1;
      this.history.push([round6(this.delta), correct ? 1 : 0]);
      let dir = null;
      if (correct) {
        this.run += 1;
        if (this.run >= 2) {
          this.delta = this.delta / this.step;
          this.run = 0;
          dir = "down";
        }
      } else {
        this.delta = this.delta * this.step;
        this.run = 0;
        dir = "up";
      }
      this.delta = Math.min(this.max, Math.max(this.min, this.delta));
      if (dir) {
        if (this.lastDir && dir !== this.lastDir) this.reversals += 1;
        this.lastDir = dir;
      }
    }

    toJSON() {
      return {
        id: this.id, delta: round6(this.delta), run: this.run, lastDir: this.lastDir,
        reversals: this.reversals, n: this.n, history: this.history, initSource: this.initSource,
      };
    }

    static fromJSON(obj, opts) {
      const s = new TAStaircase(obj.id, Object.assign({}, opts, { delta0: obj.delta, initSource: obj.initSource }));
      s.run = obj.run;
      s.lastDir = obj.lastDir;
      s.reversals = obj.reversals;
      s.n = obj.n;
      s.history = obj.history || [];
      return s;
    }
  }

  class TAStaircaseSet {
    /*
     * ids: array of staircase ids.
     * startDeltas: optional {id: delta} from the previous session (session 2 starts
     * each staircase at its session-1 final value).
     */
    constructor(ids, opts, startDeltas) {
      this.opts = opts;
      this.map = {};
      ids.forEach((id) => {
        const d0 = startDeltas && startDeltas[id] != null ? startDeltas[id] : opts.delta0;
        const src = startDeltas && startDeltas[id] != null ? "previous_session" : "delta0";
        this.map[id] = new TAStaircase(id, Object.assign({}, opts, { delta0: d0, initSource: src }));
      });
    }
    get(id) {
      return this.map[id];
    }
    states() {
      const out = {};
      Object.keys(this.map).forEach((k) => (out[k] = this.map[k].toJSON()));
      return out;
    }
    finalDeltas() {
      const out = {};
      Object.keys(this.map).forEach((k) => (out[k] = round6(this.map[k].delta)));
      return out;
    }
    restore(states) {
      Object.keys(states).forEach((k) => {
        this.map[k] = TAStaircase.fromJSON(states[k], this.opts);
      });
    }
  }

  function round6(x) {
    return Math.round(x * 1e6) / 1e6;
  }

  window.TAStaircase = TAStaircase;
  window.TAStaircaseSet = TAStaircaseSet;
})();
