/**
 * Saaniya marketing consent mirror — Apps Script web app (system of record for consent/suppression).
 *
 * Sheet: "Saaniya marketing consent mirror"
 *   1ZW32y9EJuPmYpmfiG61g-_DC9l-7V7jLCtYOVelHPII
 * Header (row 1):
 *   email,first_name,audiences,consent_date,source_page,consent_text_version,ip_hash,unsubscribed_date
 *
 * Callers: api/subscribe.js  -> POST {action:"subscribe", email, first_name, audiences, consent_date, ...}
 *          api/unsubscribe.js -> POST {action:"unsubscribe", email, unsubscribed_date, source_page, ip_hash}
 *
 * Append-only: rows are never deleted. subscribe appends a row. unsubscribe sets unsubscribed_date on the
 * LATEST row for that email, or appends a new row (email + unsubscribed_date + source_page) if none exists.
 *
 * DEPLOY (must be done in the Google account that owns the Sheet):
 *   1. Open the Sheet -> Extensions -> Apps Script (or open the existing project) and paste this file.
 *   2. Deploy -> Manage deployments -> pencil -> Version: New version  (or New deployment -> Web app)
 *        Execute as:      Me
 *        Who has access:  Anyone
 *   3. If a NEW deployment was created, copy its /exec URL into the Vercel env var
 *      CONSENT_MIRROR_WEBHOOK_URL (nasneeraj-com project, Production). Editing the existing deployment
 *      keeps the same URL.
 *   4. Optional hardening: Project Settings -> Script properties -> add MIRROR_SECRET = <random string>,
 *      and set the same value in Vercel as CONSENT_MIRROR_SECRET.
 *   Test:  curl -sL "<exec url>"  -> {"ok":true,"service":"consent-mirror"}  (not a Google "You need access" page)
 */
var SHEET_ID = '1ZW32y9EJuPmYpmfiG61g-_DC9l-7V7jLCtYOVelHPII';
var HEADER = ['email', 'first_name', 'audiences', 'consent_date', 'source_page', 'consent_text_version', 'ip_hash', 'unsubscribed_date'];

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Neutralise spreadsheet-formula injection from user-supplied text. */
function safe_(v) {
  v = String(v == null ? '' : v);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function doGet() {
  return json_({ ok: true, service: 'consent-mirror' });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var data = JSON.parse((e && e.postData && e.postData.contents) || '{}');

    var secret = PropertiesService.getScriptProperties().getProperty('MIRROR_SECRET');
    if (secret && data.secret !== secret) return json_({ ok: false, error: 'forbidden' });

    var email = String(data.email || '').trim().toLowerCase();
    if (!email) return json_({ ok: false, error: 'email required' });

    var sheet = SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
    if (sheet.getLastRow() === 0) sheet.appendRow(HEADER);
    var action = data.action === 'unsubscribe' || (!data.action && data.unsubscribed_date && !data.consent_date) ? 'unsubscribe' : 'subscribe';

    if (action === 'unsubscribe') {
      var unsubCol = HEADER.indexOf('unsubscribed_date') + 1;
      var last = sheet.getLastRow();
      var row = 0;
      if (last >= 2) {
        var emails = sheet.getRange(2, 1, last - 1, 1).getValues();
        for (var i = emails.length - 1; i >= 0; i--) {
          if (String(emails[i][0]).trim().toLowerCase() === email) { row = i + 2; break; }
        }
      }
      var when = String(data.unsubscribed_date || new Date().toISOString());
      if (row) {
        sheet.getRange(row, unsubCol).setValue(when);
        return json_({ ok: true, action: 'updated_row', row: row });
      }
      var fresh = HEADER.map(function (h) { return ''; });
      fresh[0] = safe_(email);
      fresh[HEADER.indexOf('source_page')] = String(data.source_page || '');
      fresh[HEADER.indexOf('ip_hash')] = String(data.ip_hash || '');
      fresh[unsubCol - 1] = when;
      sheet.appendRow(fresh);
      return json_({ ok: true, action: 'appended_row', row: sheet.getLastRow() });
    }

    var out = HEADER.map(function (h) { return h === 'email' ? safe_(email) : safe_(data[h]); });
    sheet.appendRow(out);
    return json_({ ok: true, action: 'appended_row', row: sheet.getLastRow() });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}
