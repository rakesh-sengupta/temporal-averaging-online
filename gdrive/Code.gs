/**
 * Code.gs -- Google Apps Script that receives the experiment's data and saves it to Google Drive.
 *
 * Setup (once):
 *   1. Make a Drive folder for the data. Its ID is the part of the folder URL after /folders/.
 *   2. script.google.com -> New project -> paste this file. Put the folder ID (not the whole URL)
 *      in FOLDER_ID below. Save.
 *   3. Deploy -> New deployment -> Web app. Execute as: Me. Who has access: Anyone. Authorise.
 *   4. Copy the URL ending in /exec into online.gdrive_url in js/config.js.
 *   5. Open the /exec URL in a browser: it should show "ok":true and the folder's name.
 * After any edit: Deploy -> Manage deployments -> edit -> Version: New version.
 *
 * What it does with each POST (JSON body sent as text/plain):
 *   {kind: "final" | "partial", filename, csv, pid, session, n_rows, s2_link, note}
 *   - final:   saved in the data folder; never overwrites (a timestamp is added on a name clash).
 *   - partial: saved in the subfolder "partial", replacing the previous partial of the same name.
 *              Partials guard against drop-outs; the analysis reads only the main folder.
 *   - every POST is logged as a row of the spreadsheet "submissions" in the data folder,
 *     including the participant's session-2 link (send it to them after 24 h).
 */
const FOLDER_ID = "PASTE_THE_DRIVE_FOLDER_ID_HERE";
const PARTIAL_SUBFOLDER = "partial";
const LOG_NAME = "submissions";
const NAME_OK = /^[A-Za-z0-9_.\-]{1,120}$/;

function doGet() {
  try {
    const folder = DriveApp.getFolderById(FOLDER_ID);
    return json_({ ok: true, folder: folder.getName(), time: new Date().toISOString() });
  } catch (err) {
    return json_({ ok: false, error: "Cannot open FOLDER_ID: " + err });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const p = JSON.parse(e.postData.contents);
    if (!p.filename || !NAME_OK.test(p.filename) || !/\.csv$/.test(p.filename)) {
      return json_({ ok: false, error: "bad filename" });
    }
    if (typeof p.csv !== "string" || p.csv.length === 0) {
      return json_({ ok: false, error: "empty csv" });
    }
    const folder = DriveApp.getFolderById(FOLDER_ID);
    let saved;
    if (p.kind === "partial") {
      const sub = subfolder_(folder, PARTIAL_SUBFOLDER);
      const it = sub.getFilesByName(p.filename);
      if (it.hasNext()) {
        const f = it.next();
        f.setContent(p.csv);
        saved = f.getName();
      } else {
        saved = sub.createFile(p.filename, p.csv, MimeType.CSV).getName();
      }
    } else {
      let name = p.filename;
      if (folder.getFilesByName(name).hasNext()) {
        const stamp = Utilities.formatDate(new Date(), "UTC", "yyyyMMdd'T'HHmmss'Z'");
        name = name.replace(/\.csv$/, "_" + stamp + ".csv");
      }
      saved = folder.createFile(name, p.csv, MimeType.CSV).getName();
    }
    log_(folder, [new Date(), p.pid || "", p.session || "", p.kind || "final", saved,
      p.n_rows || "", p.s2_link || "", p.note || ""]);
    return json_({ ok: true, saved: saved });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function subfolder_(folder, name) {
  const it = folder.getFoldersByName(name);
  return it.hasNext() ? it.next() : folder.createFolder(name);
}

function log_(folder, row) {
  const props = PropertiesService.getScriptProperties();
  let id = props.getProperty("LOG_ID");
  let ss = null;
  if (id) {
    try { ss = SpreadsheetApp.openById(id); } catch (err) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(LOG_NAME);
    DriveApp.getFileById(ss.getId()).moveTo(folder);
    ss.getSheets()[0].appendRow(["received", "pid", "session", "kind", "file", "rows", "session2_link", "note"]);
    props.setProperty("LOG_ID", ss.getId());
  }
  ss.getSheets()[0].appendRow(row);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
