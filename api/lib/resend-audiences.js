/**
 * Resend marketing audiences used for subscribe / unsubscribe.
 */
const INTEREST_TO_ENV = {
  zen: "RESEND_AUDIENCE_ZEN",
  book_coplanner: "RESEND_AUDIENCE_BOOK_COPLANNER",
};

const INTEREST_LABELS = {
  zen: "GuruVidyaZen / Riyaz Studio",
  book_coplanner: "Book + CoPlanner",
};

function configuredAudienceIds() {
  const out = [];
  for (const [interest, envName] of Object.entries(INTEREST_TO_ENV)) {
    const id = process.env[envName]?.trim();
    if (id) out.push({ interest, id, label: INTEREST_LABELS[interest] });
  }
  return out;
}

async function resendFetch(apiKey, path, options = {}) {
  const r = await fetch(`https://api.resend.com${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { ok: r.ok, status: r.status, data };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Resend allows ~2 requests/second: retry 429s with a short back-off. */
async function resendCall(apiKey, path, options) {
  let res;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await resendFetch(apiKey, path, options);
    if (res.status !== 429) return res;
    await sleep(700 * (attempt + 1));
  }
  return res;
}

/** Keep "@" literal in the path segment (some gateways 404 on %40); encode everything else. */
function emailPathSegment(email) {
  return encodeURIComponent(email).replace(/%40/g, "@");
}

/**
 * Find a contact in an audience: direct lookup by email, then a paged list scan as a fallback
 * (a direct-lookup 404 must never be taken as proof the person is not on the list).
 * @returns {{ ok: true, contact: object|null } | { ok: false, error: string }}
 */
async function findContact(apiKey, audienceId, email) {
  const direct = await resendCall(apiKey, `/audiences/${audienceId}/contacts/${emailPathSegment(email)}`);
  if (direct.ok && direct.data && direct.data.id) return { ok: true, contact: direct.data };
  if (!direct.ok && direct.status !== 404) {
    return { ok: false, error: `lookup HTTP ${direct.status}` };
  }

  let after;
  for (let page = 0; page < 20; page++) {
    const qs = `?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const list = await resendCall(apiKey, `/audiences/${audienceId}/contacts${qs}`);
    if (!list.ok) return { ok: false, error: `list HTTP ${list.status}` };
    const rows = Array.isArray(list.data?.data) ? list.data.data : [];
    const hit = rows.find((c) => String(c.email || "").trim().toLowerCase() === email);
    if (hit) return { ok: true, contact: hit };
    if (!list.data?.has_more || !rows.length) break;
    after = rows[rows.length - 1].id;
  }
  return { ok: true, contact: null };
}

/**
 * Mark the contact unsubscribed in one audience and READ IT BACK.
 * @returns {{ ok: true, state: "unsubscribed"|"already_unsubscribed"|"not_a_contact" } | { ok: false, error: string }}
 */
async function unsubscribeFromAudience(apiKey, audienceId, email) {
  const found = await findContact(apiKey, audienceId, email);
  if (!found.ok) return found;
  if (!found.contact) return { ok: true, state: "not_a_contact" };

  const wasUnsub = found.contact.unsubscribed === true;
  if (!wasUnsub) {
    const patchOpts = { method: "PATCH", body: JSON.stringify({ unsubscribed: true }) };
    let patch = await resendCall(apiKey, `/audiences/${audienceId}/contacts/${encodeURIComponent(found.contact.id)}`, patchOpts);
    if (!patch.ok) {
      patch = await resendCall(apiKey, `/audiences/${audienceId}/contacts/${emailPathSegment(email)}`, patchOpts);
    }
    if (!patch.ok) {
      const msg = (patch.data && (patch.data.message || patch.data.error)) || `HTTP ${patch.status}`;
      return { ok: false, error: `patch ${String(msg).slice(0, 120)}` };
    }
  }

  const back = await resendCall(apiKey, `/audiences/${audienceId}/contacts/${encodeURIComponent(found.contact.id)}`);
  if (!back.ok) return { ok: false, error: `read-back HTTP ${back.status}` };
  if (back.data?.unsubscribed !== true) return { ok: false, error: "read-back shows still subscribed" };
  return { ok: true, state: wasUnsub ? "already_unsubscribed" : "unsubscribed" };
}

/**
 * Unsubscribe from selected interests or all configured audiences.
 * Succeeds only when EVERY target audience is confirmed unsubscribed or confirmed not a contact.
 */
async function unsubscribeEmail(apiKey, email, interests) {
  const audiences = configuredAudienceIds();
  if (!audiences.length) {
    return { ok: false, error: "Audiences not configured" };
  }

  let targets = audiences;
  if (Array.isArray(interests) && interests.length) {
    const set = new Set(interests.map((i) => String(i).toLowerCase()));
    targets = audiences.filter((a) => set.has(a.interest));
  }
  if (!targets.length) {
    return { ok: false, error: "No matching audiences" };
  }

  const results = [];
  let allOk = true;
  for (const { interest, id } of targets) {
    const r = await unsubscribeFromAudience(apiKey, id, email);
    results.push({ interest, ...r });
    if (!r.ok) allOk = false;
  }
  return { ok: allOk, results };
}

module.exports = {
  INTEREST_TO_ENV,
  INTEREST_LABELS,
  configuredAudienceIds,
  unsubscribeEmail,
  unsubscribeFromAudience,
};