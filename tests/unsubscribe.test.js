const { describe, it, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const { verifyUnsubscribeToken, signUnsubscribeToken } = require("../api/lib/unsubscribe-token");

describe("unsubscribe token", () => {
  const original = process.env.UNSUBSCRIBE_SIGNING_SECRET;

  afterEach(() => {
    if (original === undefined) delete process.env.UNSUBSCRIBE_SIGNING_SECRET;
    else process.env.UNSUBSCRIBE_SIGNING_SECRET = original;
  });

  it("signs and verifies email token", () => {
    process.env.UNSUBSCRIBE_SIGNING_SECRET = "unit-test-secret";
    const email = "user@example.com";
    const token = signUnsubscribeToken(email, []);
    assert.ok(token);
    const check = verifyUnsubscribeToken(email, [], token);
    assert.equal(check.ok, true);
  });

  it("rejects tampered email", () => {
    process.env.UNSUBSCRIBE_SIGNING_SECRET = "unit-test-secret";
    const token = signUnsubscribeToken("user@example.com", []);
    const check = verifyUnsubscribeToken("other@example.com", [], token);
    assert.equal(check.ok, false);
  });
});

describe("POST /api/unsubscribe handler", () => {
  const handler = require("../api/unsubscribe");
  let env = {};

  beforeEach(() => {
    env = {
      TURNSTILE_SECRET_KEY: "",
      RESEND_API_KEY: "re_test",
      RESEND_AUDIENCE_ZEN: "aud_zen",
      RESEND_AUDIENCE_BOOK_COPLANNER: "aud_book",
    };
    for (const [k, v] of Object.entries(env)) process.env[k] = v;
    delete process.env.UNSUBSCRIBE_SIGNING_SECRET;
  });

  afterEach(() => {
    for (const k of Object.keys(env)) delete process.env[k];
    delete process.env.CONSENT_MIRROR_WEBHOOK_URL;
    mock.restoreAll();
  });

  function mockRes() {
    const state = { status: 200, body: null, headers: {} };
    return {
      state,
      setHeader(k, v) {
        this.state.headers[k] = v;
      },
      status(code) {
        this.state.status = code;
        return this;
      },
      json(body) {
        this.state.body = body;
      },
    };
  }

  it("rejects invalid email", async () => {
    const res = mockRes();
    await handler({ method: "POST", headers: {}, body: { email: "not-an-email" }, query: {} }, res);
    assert.equal(res.state.status, 400);
  });

  /** Fake Resend + fake Apps Script on global.fetch. */
  function installFakes({ contacts = {}, mirror = "ok", patchOk = true } = {}) {
    const log = [];
    const state = JSON.parse(JSON.stringify(contacts)); // audienceId -> { email: {id, unsubscribed} }
    mock.method(global, "fetch", async (url, options = {}) => {
      const u = String(url);
      const method = options.method || "GET";
      log.push(`${method} ${u}`);
      const json = (status, body) => ({
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify(body),
      });
      if (u.startsWith("https://script.google.com/")) {
        if (mirror === "html") {
          return { ok: false, status: 403, headers: { get: () => "text/html" }, text: async () => "<!DOCTYPE html><html>You need access</html>" };
        }
        const payload = JSON.parse(options.body);
        log.push(`MIRROR ${JSON.stringify(payload)}`);
        return json(200, { ok: true, action: "appended_row" });
      }
      const m = u.match(/api\.resend\.com\/audiences\/([^/]+)\/contacts(?:\/([^?]+))?(\?.*)?$/);
      assert.ok(m, "unexpected url " + u);
      const aud = m[1];
      const key = m[2] ? decodeURIComponent(m[2]) : null;
      const book = state[aud] || {};
      if (!key) return json(200, { object: "list", has_more: false, data: Object.entries(book).map(([email, c]) => ({ email, ...c })) });
      const hit = book[key] ? { email: key, ...book[key] } : Object.entries(book).map(([email, c]) => ({ email, ...c })).find((c) => c.id === key);
      if (method === "PATCH") {
        if (!hit || !patchOk) return json(hit ? 500 : 404, { message: "nope" });
        book[hit.email].unsubscribed = true;
        return json(200, { id: hit.id });
      }
      return hit ? json(200, hit) : json(404, { message: "not found" });
    });
    return { log, state };
  }

  const req = (email, extra = {}) => ({
    method: "POST",
    headers: { "x-forwarded-for": "198.51.100." + Math.floor(Math.random() * 200 + 1) },
    body: { email, ...extra },
    query: {},
    socket: {},
  });

  it("unsubscribes a contact in BOTH audiences, reads back, then writes the mirror", async () => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    const fakes = installFakes({
      contacts: {
        aud_zen: { "pat@example.com": { id: "c1", unsubscribed: false } },
        aud_book: { "pat@example.com": { id: "c2", unsubscribed: false } },
      },
    });
    const res = mockRes();
    await handler(req("Pat@Example.com"), res);
    assert.equal(res.state.status, 200);
    assert.equal(res.state.body.ok, true);
    assert.equal(fakes.state.aud_zen["pat@example.com"].unsubscribed, true);
    assert.equal(fakes.state.aud_book["pat@example.com"].unsubscribed, true);
    const mirrorCall = fakes.log.find((l) => l.startsWith("MIRROR "));
    const payload = JSON.parse(mirrorCall.slice(7));
    assert.equal(payload.action, "unsubscribe");
    assert.equal(payload.email, "pat@example.com");
    assert.equal(payload.source_page, "saaniya-software.com/unsubscribe");
    assert.ok(payload.unsubscribed_date);
  });

  it("not a contact in either audience: still succeeds and still records in the mirror", async () => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    const fakes = installFakes({ contacts: {} });
    const res = mockRes();
    await handler(req("cold@example.com"), res);
    assert.equal(res.state.status, 200);
    assert.ok(fakes.log.some((l) => l.startsWith("MIRROR ")));
  });

  it("never shows success when the mirror write fails (Apps Script access page)", async () => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    installFakes({ contacts: {}, mirror: "html" });
    const res = mockRes();
    await handler(req("cold2@example.com"), res);
    assert.equal(res.state.status, 502);
    assert.ok(res.state.body.error);
    assert.equal(res.state.body.ok, undefined);
  });

  it("never shows success when the mirror webhook is not configured", async () => {
    delete process.env.CONSENT_MIRROR_WEBHOOK_URL;
    installFakes({ contacts: {} });
    const res = mockRes();
    await handler(req("cold3@example.com"), res);
    assert.equal(res.state.status, 502);
  });

  it("never shows success when Resend cannot unsubscribe the contact", async () => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    const fakes = installFakes({
      contacts: { aud_zen: { "pat@example.com": { id: "c1", unsubscribed: false } } },
      patchOk: false,
    });
    const res = mockRes();
    await handler(req("pat@example.com"), res);
    assert.equal(res.state.status, 502);
    assert.ok(!fakes.log.some((l) => l.startsWith("MIRROR ")), "mirror not written after Resend failure");
  });

  it("a filled honeypot field does not silently skip the unsubscribe", async () => {
    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    const fakes = installFakes({
      contacts: { aud_zen: { "auto@example.com": { id: "c9", unsubscribed: false } } },
    });
    const res = mockRes();
    await handler(req("auto@example.com", { website: "autofilled" }), res);
    assert.equal(res.state.status, 200);
    assert.equal(fakes.state.aud_zen["auto@example.com"].unsubscribed, true);
  });

  it("rejects a one-click POST without a valid token", async () => {
    process.env.UNSUBSCRIBE_SIGNING_SECRET = "one-click-secret";
    installFakes({ contacts: {} });
    const res = mockRes();
    await handler(
      { method: "POST", headers: { "list-unsubscribe-post": "List-Unsubscribe=One-Click" }, body: "List-Unsubscribe=One-Click", query: { email: "x@example.com" }, socket: {} },
      res
    );
    assert.equal(res.state.status, 400);
  });

  it("accepts RFC 8058 one-click POST with signed token", async () => {
    process.env.UNSUBSCRIBE_SIGNING_SECRET = "one-click-secret";
    const email = "oneclick@example.com";
    const token = signUnsubscribeToken(email, []);

    process.env.CONSENT_MIRROR_WEBHOOK_URL = "https://script.google.com/macros/s/TEST/exec";
    installFakes({ contacts: {} });

    const res = mockRes();
    await handler(
      {
        method: "POST",
        headers: { "list-unsubscribe-post": "List-Unsubscribe=One-Click" },
        body: "List-Unsubscribe=One-Click",
        query: { email, token },
        socket: {},
      },
      res
    );

    assert.equal(res.state.status, 200);
    assert.equal(res.state.body.ok, true);
  });
});