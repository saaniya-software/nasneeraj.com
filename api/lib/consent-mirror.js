/**
 * Consent-evidence mirror: one Google Sheet, written through an Apps Script web app.
 * Env: CONSENT_MIRROR_WEBHOOK_URL (the /exec URL), optional CONSENT_MIRROR_SECRET.
 * Script source: docs/ops/consent-mirror-apps-script.gs
 *
 * A web app that is not deployed "Execute as: Me / Who has access: Anyone" answers with a
 * Google "You need access" HTML page (HTTP 403, or 200 after the redirect). doPost never
 * runs in that case, so HTML is always treated as a FAILED write, never as success.
 */
function describeUrl(u) {
  try {
    const x = new URL(u);
    return `${x.host}${x.pathname.replace(/\/macros\/s\/[^/]+/, "/macros/s/<id>")}`;
  } catch {
    return "invalid-url";
  }
}

/**
 * @param {object} row  fields for the Sheet (email, source_page, unsubscribed_date, ...)
 * @param {{ action?: "subscribe"|"unsubscribe", fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ ok: boolean, skipped?: boolean, reason?: string, status?: number, data?: any }>}
 */
async function writeConsentMirror(row, opts = {}) {
  const action = opts.action || "subscribe";
  const fetchImpl = opts.fetchImpl || fetch;
  const url = process.env.CONSENT_MIRROR_WEBHOOK_URL?.trim();
  if (!url) {
    console.error(`[consent-mirror] ${action} skipped: CONSENT_MIRROR_WEBHOOK_URL not set`);
    return { ok: false, skipped: true, reason: "not_configured" };
  }

  const payload = { ...row, action };
  const secret = process.env.CONSENT_MIRROR_SECRET?.trim();
  if (secret) payload.secret = secret;

  let r;
  try {
    r = await fetchImpl(url, {
      method: "POST",
      // text/plain avoids a CORS preflight and is what Apps Script e.postData.contents expects.
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow",
    });
  } catch (err) {
    console.error(`[consent-mirror] ${action} network error`, describeUrl(url), String(err?.message || err).slice(0, 200));
    return { ok: false, reason: "network" };
  }

  const text = await r.text().catch(() => "");
  const contentType = String(r.headers?.get?.("content-type") || "");
  const looksHtml = /text\/html/i.test(contentType) || /^\s*<!doctype html|^\s*<html/i.test(text);

  if (!r.ok || looksHtml) {
    const reason = r.status === 401 || r.status === 403 || looksHtml ? "apps_script_access" : "http";
    console.error(
      `[consent-mirror] ${action} FAILED`,
      r.status,
      reason,
      describeUrl(url),
      reason === "apps_script_access"
        ? "web app must be deployed Execute as: Me, Who has access: Anyone (use the /exec URL)"
        : text.slice(0, 200)
    );
    return { ok: false, status: r.status, reason };
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* older script versions answer with plain text */
  }
  if (data && data.ok === false) {
    console.error(`[consent-mirror] ${action} script error`, String(data.error || "").slice(0, 200));
    return { ok: false, status: r.status, reason: "script_error", data };
  }
  return { ok: true, status: r.status, data };
}

module.exports = { writeConsentMirror };
