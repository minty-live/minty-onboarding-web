/**
 * Every call to the onboarding API goes through here (the owner's decisions doc S1, 2026-11-19: in
 * every app, a 30-minute sign-in renewed quietly, and signed out after 60 minutes without activity).
 *
 * A 401 on a call that carried the person's token means the token ran out (30 minutes) or the Minty
 * sign-in behind it ended (60 minutes idle, or signed out): the wizard is relaunched through
 * accounts-api (`signInAgainUrl`), which hands over a fresh token while the sign-in lives - the
 * quiet renewal - and asks the person to sign in first when it has ended. A token handed over in
 * the last minute that is still refused is a refusal, not an expiry: the answer comes back as it
 * is, so a bad token can never loop.
 *
 * A 401 carrying `reason: "session_expired"` (the sign-in behind the token has ENDED, 2026-11-19)
 * is the server's word, fresh token or not: "Your session has expired" (lib/sessionExpired.ts),
 * then the hub's sign-in page through accounts-api's front door, with the wizard's relaunch as
 * `next` - instead of the quiet relaunch.
 *
 * A 403 carrying `code: "terms_acceptance_required"` (the T&C rework, 2026-12-02, fail closed: the
 * person owes Minty's Terms) goes to the hub's acceptance panel - accounts-api's `/entity`, which
 * hands the browser to minty-web's company list - once, and the answer comes back as it is. This
 * app reads it with `@minty/shared/termsOwed` (`isTermsOwed`, `termsPanelUrl`), as every app does.
 *
 * A 403 carrying `code: "setup_owner_only"` (owner, 2026-12-08: only the person who started the
 * setup finishes it) goes to the company list - accounts-api's `/entity` - once, and the answer
 * comes back as it is: the company is still being set up, and this person is not the one doing it.
 *
 * Every call sends a fresh `X-Request-ID` and this tab's `X-Minty-Session` (ui_event, 2026-12-22):
 * the API's error row carries both, and a failed call is noted (`noteFailure`) so the error toast
 * it causes names its code and request.
 */

import { isTermsOwed, termsPanelUrl } from "@minty/shared/termsOwed";
import { noteFailure, tabSessionId, uuid } from "@minty/shared/tracker";

import { FLASK_BASE } from "@/lib/flaskBase";
import { isSessionExpired, sessionExpiredShown, showSessionExpired } from "@/lib/sessionExpired";
import { readJwtClaims, readTabToken, signInAgainUrl, TAB_ENTITY_KEY } from "@/lib/wizardSession";

/** accounts-api's onboarding token life (hub/handoffs.py ONBOARDING_TOKEN_MINUTES). */
export const TOKEN_MINUTES = 30;

function carriesToken(init?: RequestInit): boolean {
  const headers = new Headers(init?.headers);
  return (headers.get("Authorization") || "").startsWith("Bearer ");
}

/** Handed over under a minute ago: a refusal of it is not an expiry. */
export function freshToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const claims = readJwtClaims(token);
  if (!claims || !claims.exp) return false;
  return claims.exp - nowSeconds > TOKEN_MINUTES * 60 - 60;
}

function tabEntityId(): string | null {
  try {
    return window.sessionStorage.getItem(TAB_ENTITY_KEY);
  } catch {
    return null;
  }
}

/** accounts-api's front door, which sends the person to the hub's sign-in page with `next` = the
 * wizard's relaunch for this tab's company (someone signed in again meanwhile goes straight on). */
export function sessionExpiredLoginUrl(): string {
  const back = new URL(signInAgainUrl(FLASK_BASE, tabEntityId()));
  return `${FLASK_BASE}/?${new URLSearchParams({ next: back.pathname + back.search }).toString()}`;
}

/** Gone to the acceptance panel or the company list already: the browser goes once. */
let sentAway = false;

/** Test seam: forget that the acceptance panel was gone to. */
export function _resetTermsPanelForTests() {
  sentAway = false;
}

// The check and the panel's address are @minty/shared's (`termsOwed`, v0.44+), the same as every
// app's; only the once-only navigation stays here.
async function owesTerms(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return isTermsOwed(res.status, body);
}

/** onboarding-api's answer to a member who did not start the company's setup. */
export const SETUP_OWNER_ONLY = "setup_owner_only";

/** accounts-api's company list (it hands the browser on to minty-web's). */
export function companyListUrl(): string {
  return `${FLASK_BASE}/entity`;
}

async function notTheirSetup(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return (body as { code?: unknown } | null)?.code === SETUP_OWNER_ONLY;
}

export async function onboardingFetch(input: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  const requestId = uuid();
  headers.set("X-Request-ID", requestId);
  headers.set("X-Minty-Session", tabSessionId());
  let res: Response;
  try {
    res = await fetch(input, { ...init, headers });
  } catch (dropped) {
    noteFailure(dropped);
    throw dropped;
  }
  if (!res.ok) {
    // Noted before the caller reads the answer, so the toast it shows finds it.
    const body: unknown = await res
      .clone()
      .json()
      .catch(() => null);
    noteFailure({ status: res.status, body, requestId });
  }
  if (await notTheirSetup(res)) {
    if (!sentAway) {
      sentAway = true;
      window.location.href = companyListUrl();
    }
    return res;
  }
  if (await owesTerms(res)) {
    if (!sentAway) {
      sentAway = true;
      window.location.href = termsPanelUrl(FLASK_BASE);
    }
    return res;
  }
  if (res.status !== 401 || !carriesToken(init) || sessionExpiredShown()) return res;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  if (isSessionExpired(body)) showSessionExpired(sessionExpiredLoginUrl());
  else if (!freshToken(readTabToken()))
    window.location.href = signInAgainUrl(FLASK_BASE, tabEntityId());
  return res;
}
