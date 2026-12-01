const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { writeConsentMirror } = require("../api/subscribe");

const ROW = { email: "user@example.com", audiences: "zen", consent_date: "2026-12-01T00:00:00Z" };
const URL_ = "https://script.google.com/macros/s/TESTID/exec";

function res({ status = 200, body = "", type = "application/json", url = URL_, redirected = false }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    redirected,
    headers: { get: (k) => (k.toLowerCase() === "content-type" ? type : null) },
    text: async () => body,
  };
}

describe("writeConsentMirror", () => {
  const original = process.env.CONSENT_MIRROR_WEBHOOK_URL;
  beforeEach(() => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = URL_;
    mock.method(console, "error", () => {});
    mock.method(console, "warn", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
    if (original === undefined) delete process.env.CONSENT_MIRROR_WEBHOOK_URL;
    else process.env.CONSENT_MIRROR_WEBHOOK_URL = original;
  });

  it("posts the row as JSON and follows the Apps Script redirect", async () => {
    let seen;
    const out = await writeConsentMirror(ROW, async (u, init) => {
      seen = { u, init };
      return res({ body: '{"ok":true}', url: "https://script.googleusercontent.com/macros/echo?x=1", redirected: true });
    });
    assert.deepEqual(out, { ok: true });
    assert.equal(seen.u, URL_);
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.redirect, "follow");
    assert.equal(seen.init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(seen.init.body), ROW);
  });

  it("flags a 403 Google HTML page as an Apps Script access problem", async () => {
    const out = await writeConsentMirror(ROW, async () =>
      res({ status: 403, type: "text/html; charset=utf-8", body: "<!DOCTYPE html><html>" })
    );
    assert.equal(out.ok, false);
    assert.equal(out.reason, "apps_script_access");
    const logged = console.error.mock.calls[0].arguments.join(" ");
    assert.match(logged, /Who has access: Anyone/);
    assert.doesNotMatch(logged, /TESTID/); // deployment id is not logged
  });

  it("treats a 200 sign-in HTML page as failure, not success", async () => {
    const out = await writeConsentMirror(ROW, async () =>
      res({ status: 200, type: "text/html", body: "<html>Sign in</html>", url: "https://accounts.google.com/ServiceLogin", redirected: true })
    );
    assert.equal(out.ok, false);
    assert.equal(out.reason, "apps_script_access");
  });

  it("skips with a warning when the webhook URL is unset", async () => {
    delete process.env.CONSENT_MIRROR_WEBHOOK_URL;
    const out = await writeConsentMirror(ROW, async () => assert.fail("should not fetch"));
    assert.deepEqual(out, { skipped: true });
  });

  it("reports network errors without throwing", async () => {
    const out = await writeConsentMirror(ROW, async () => { throw new Error("ECONNRESET"); });
    assert.equal(out.reason, "network");
  });
});
