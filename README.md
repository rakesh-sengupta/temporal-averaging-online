# Events, Averages, and the Arrow of Time: online experiment

Online (GitHub Pages + Google Drive) version of the temporal-averaging experiment.
Computational Cognition Laboratory, Krea University. PI: Rakesh Sengupta; student researcher: Navyaa Aggarwal.

Participants hear streams of tones whose durations come from a short (250 ms) or long (750 ms)
log-normal context, and then either **compare** two tones (2IFC) or **reproduce** one tone by holding
the space bar. The sign of the context effect on reproduction tells adaptation (repulsion) from a
Bayesian prior (attraction). Two sessions of about 50 minutes, at least 24 h apart (narrow and wide
context width).

The trial design is identical to the lab version. What the online version adds:

| | |
| --- | --- |
| **Data to Google Drive** | `gdrive/Code.gs` receives a cumulative CSV after every block (`partial/`) and the whole session at the end. Final files are never overwritten. Every upload is logged in a `submissions` sheet. If Drive cannot be reached after 3 tries, the participant's browser downloads the CSV and asks them to email it. |
| **Participant entry** | Personal links `?pid=P07`. Consent page (`js/consent.js`), two confirmations, then Start. |
| **Headphone check** | Volume setting, then the antiphase test of Woods et al. (2017): 6 trials, pass 5, one retry. Failing ends the session politely (data saved). |
| **Screening** | Hearing difficulty or tinnitus ends the session; caffeine in the last 2 h defers it (same link works later). |
| **Session 2 link** | Shown at the end of session 1 with a Copy button, and logged in the `submissions` sheet. It carries the session-1 staircase values (`st=`) and end time (`t=`), so session 2 works on any browser and refuses to open before 24 h. |
| **Crash recovery** | Reopening the link in the same browser offers *Continue* from the next unfinished trial. |
| **Device check** | Phones and tablets are turned away. |

## Files

```
index.html                     landing page + experiment
js/config.js                   all parameters; put the Drive URL in online.gdrive_url
js/consent.js                  consent text (REPLACE with the IRB-approved wording)
js/main.js                     participant flow and timeline
js/plugin-tone-trial.js        one audio buffer per trial: 2IFC, reproduction, passive streams
js/plugin-headphone-check.js   volume setting and the Woods et al. (2017) check
js/staircase.js, js/save.js    staircases; saving, resume, Drive upload
vendor/jspsych/                jsPsych 8.4.0 + 3 plugins (MIT), served from the site itself
lists/                         P01-P96 x 2 sessions (12 per counterbalancing cell), manifest, checks/
gdrive/Code.gs                 Google Apps Script receiver (not served on the site)
tools/make_lists.py            regenerate lists (with design checks)
tools/make_links.py            participant roster with session-1 links
tools/simulate_batch.py        simulated participants -> CSVs
analysis/analyse.py            exclusions, H1-H3, checks (reads the Drive CSVs)
.github/workflows/pages.yml    publishes the site
```

## 1. Save data to Google Drive (once)

1. Make a Drive folder for the data. Its **ID** is the part of the folder URL after `/folders/`.
2. <https://script.google.com> → New project → paste `gdrive/Code.gs`. Put the folder ID (not the whole
   URL) in `FOLDER_ID`. Save.
3. Deploy → New deployment → **Web app**. Execute as: **Me**. Who has access: **Anyone**. Authorise.
4. Copy the URL ending in `/exec` into `online.gdrive_url` in `js/config.js`. Commit and push.
5. Open the `/exec` URL in a browser. It should show `"ok":true` and the folder's name.
6. Test: open the experiment with `?pid=P90&debug=1`, click through (about 5 minutes), and check that
   `P90_s1.csv` and a `submissions` sheet appear in the folder.

After any edit to `Code.gs`: Deploy → Manage deployments → edit → Version: **New version**, or the old
code keeps running.

## 2. Publish on GitHub Pages (once)

1. The repository must be **public** (Pages on a private repository needs a paid plan).
2. Push with git or GitHub Desktop. *Drag-and-drop upload in the GitHub web page skips hidden folders*,
   so `.github/` and `.nojekyll` would be missing.
3. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
4. Settings → Actions → General: allow actions. Then push to `main`, or Actions → *Deploy experiment to
   GitHub Pages* → Run workflow. The site URL appears in the run summary.

| Symptom | Fix |
| --- | --- |
| No workflow in the Actions tab | `.github/` was not uploaded: push with git, or create `.github/workflows/pages.yml` in the web editor. |
| Run fails at *deploy*: "Branch not allowed" | Settings → Environments → github-pages → allow `main`. |
| Run fails at *configure-pages* | Pages Source is not "GitHub Actions". |
| Page says the list cannot be found | The `lists/` folder is missing from the push, or the code is outside P01–P96. |
| Old version still showing | Hard-reload (Ctrl+Shift+R); Pages takes 1–2 minutes after a green run. |

## 3. Run the study

* Before anything: replace the text in `js/consent.js` with the IRB-approved wording and approval
  number, and check `online.contact_email` in `js/config.js`.
* `python3 tools/make_links.py https://<user>.github.io/<repo>/` writes `roster.csv` with every
  participant's session-1 link. Keep names and emails only in your private copy of the roster.
* Assign codes in order (P01, P02, …). Consecutive codes cycle through the 8 counterbalancing cells
  (first context × width order × key mapping), so every 8 participants balance exactly. A replacement
  for an excluded participant takes the next unused code **in the same cell** (same value of
  `cb_cell` in the roster).
* After a participant's session 1, their session-2 link is in the `submissions` sheet. Email it after
  24 h. The link refuses to open earlier.
* Participants who email a fallback CSV: put it in the Drive folder unchanged.

Participant links never contain `debug`, `sim`, `gdrive` or `fresh`; those are for testing:

| Parameter | Effect |
| --- | --- |
| `debug=1` | Short real-time run (3 trials per half-block, short streams); no 24-h gate |
| `sim=1&autostart=1` | Whole session simulated in < 1 s with a model observer; `lambda`, `k` set it |
| `gdrive=<url>` | Use another receiver URL for this visit |
| `fresh=1` | Ignore a finished or unfinished run stored in this browser |

## 4. Analyse

Download the Drive folder (not the `partial/` subfolder) and run

```bash
pip install -r tools/requirements.txt
python3 analysis/analyse.py --data path/to/drive_folder --out results
```

The script keeps one row per participant × session × trial, so resumed sessions and duplicate
uploads are handled. To check the pipeline on simulated data first:

```bash
python3 -m http.server 8000 &
python3 tools/simulate_batch.py --n 16 --lambda 0.06 --k 0 --out data_sim/repulsion
python3 analysis/analyse.py --data data_sim/repulsion --out results_sim/repulsion
```

## Things to state in the methods

* Online audio: every trial's sound is one Web Audio buffer, so durations are exact to the sample on
  any machine; what varies across participants is output latency (it shifts a whole trial, not a
  duration) and keyboard latency (it adds noise to reproductions). Each row records the sample rate,
  output latency and browser.
* Headphone screening: Woods, K. J. P., Siegel, M. H., Traer, J., & McDermott, J. H. (2017). Headphone
  screening to facilitate web-based auditory experiments. *Attention, Perception, & Psychophysics, 79*,
  2064–2072.
* jsPsych: de Leeuw, J. R., Gilbert, R. A., & Luchterhandt, B. (2023). *Journal of Open Source Software,
  8*(85), 5351.

Add a licence for this repository's own code before making it public (jsPsych is MIT-licensed).
