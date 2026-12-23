"use client";

/**
 * The ONE app-specific file the packaged sidebar (`@minty/shared/sidebar`) reads of this app -
 * the same host minty-web, minty-payment-request-web and minty-petty-cash-web each write.
 *
 * What differs here:
 *
 * - The token, the company and the person are React state in OnboardingApp, not a cookie. The
 *   wizard hands them over with `setSidebarSession` whenever they change; the host only reads.
 * - No company is reported until "All Set" (step 9). The package draws the module sections and
 *   Settings only inside a company, so through onboarding the menu holds the person, Select
 *   Entity, Manage subscriptions and Logout - the old drawer's "Logout-only until the end" rule,
 *   as far as the shared menu allows (owner, 2026-11-03).
 * - No My Profile sheet (owner, 2026-11-03): Flask's `/api/me/profile` and subscription-api's
 *   `/api/me/subscriptions` do not admit this origin. The person block links to minty-web's, and
 *   the person comes from what the wizard already knows - no read of its own.
 */

import { usePathname } from "next/navigation";

import { moduleClaims } from "@minty/shared/auth";
import { billsUrl, companyPath } from "@minty/shared/companyRef";
import { clearDraftsForUser, draftScopeFromToken } from "@minty/shared/drafts";
import { hubHandoffUrl, logoutUrl, mintyEntryUrl } from "@minty/shared/handoff";
import { setSidebarHost, type SidebarHost, type Viewer } from "@minty/shared/sidebar";
import { primeViewer } from "@minty/shared/viewer";

import { FLASK_BASE } from "@/lib/flaskBase";

export type SidebarSession = {
  token: string;
  entityId: string;
  entityName: string;
  /** Onboarding is finished ("All Set"): only now is the company the menu's. */
  finished: boolean;
  viewer: Viewer | null;
};

let session: SidebarSession | null = null;

/**
 * OnboardingApp's hand-over; null forgets it. The shared viewer (`@minty/shared/viewer`) reads
 * once, when the first badge or cat mounts - and the layout's shell mounts before the wizard's
 * effect hands over, when there is no token yet - so the person is put in its cache here, or the
 * Minty cat (drawn only for a known viewer) never appeared in onboarding.
 */
export function setSidebarSession(next: SidebarSession | null): void {
  session = next;
  if (next?.token && next.viewer) primeViewer(next.viewer);
}

/**
 * Leave by a top-level form POST (no body) - Minty's `/logout` answers a GET with 405 and takes a
 * POST only from a front end's `Origin`. Never `fetch` (the session cookie and the 302 belong to
 * the browser's navigation). The meta first: this app's `Referrer-Policy: same-origin` makes the
 * browser send `Origin: null` on a cross-origin POST, and `strict-origin` names only the origin -
 * what `Origin` says anyway, never a path or query. The page is leaving, so it stays.
 */
export function postNavigate(url: string): void {
  const meta = document.createElement("meta");
  meta.name = "referrer";
  meta.content = "strict-origin";
  document.head.appendChild(meta);
  const form = document.createElement("form");
  form.method = "POST";
  form.action = url;
  form.hidden = true;
  document.body.appendChild(form);
  form.submit();
}

const companyId = () => (session?.finished ? session.entityId : "");
const companyName = () => (session?.finished ? session.entityName : "");

/**
 * Into Minty for the company, on the person's accounts-api session (gap 4: no token in the
 * address); accounts-api's entity list before there is a company.
 */
const enter = (next?: string) =>
  mintyEntryUrl({ mintyBase: FLASK_BASE, entityId: companyId(), next }) ?? `${FLASK_BASE}/entity`;

export const sidebarHost: SidebarHost = {
  app: "minty-onboarding-web",
  entityId: companyId,
  entityName: companyName,
  moduleAccess: () => moduleClaims(session?.token),
  links: {
    /** Flask's `/entity` - minty-web's entity list - as the wizard's own exit does. */
    entities: () => `${FLASK_BASE}/entity`,
    subscriptions: () => hubHandoffUrl(FLASK_BASE, "/subscription", companyId()),
    pettyCashDashboard: () => enter(),
    pettyCashReports: (id) => enter(`/entity/${id}/petty-cash/reports`),
    bills: () => (companyId() ? billsUrl(FLASK_BASE, companyId()) : `${FLASK_BASE}/entity`),
    /** This app has no settings page: the hub's General tab for the new company (every company
     * setting is minty-web's since 2026-11-10; General is its first tab). `@minty/shared` v0.15's
     * `settingsSectionUrl` doesn't list "general" yet, so the same address is built here. */
    settings: () =>
      companyId()
        ? hubHandoffUrl(
            FLASK_BASE,
            companyPath(companyId(), companyName(), "settings", "general"),
            companyId(),
          )
        : `${FLASK_BASE}/entity`,
  },
  usePathname: () => usePathname() ?? "",
  /** The wizard is one page, and none of the menu's items is it. */
  currentOf: () => null,
  lockScroll: () => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  },
  /**
   * Flask's `/logout` ends the session everywhere, as the old drawer's Logout did - a POST. An
   * explicit sign-out first removes this person's auto-saved drafts in this browser
   * (`clearDraftsForUser`, settled within 500 ms), then forgets the token - unlike the 60-minute
   * expiry and the 401 relaunch (lib/onboardingFetch.ts), which keep them.
   */
  logOut: (onLeaving) => {
    onLeaving?.();
    const userId = draftScopeFromToken(session?.token)?.userId;
    void (userId ? clearDraftsForUser(userId) : Promise.resolve()).then(() => {
      session = null;
      postNavigate(logoutUrl(FLASK_BASE));
    });
  },
  currentToken: () => session?.token ?? "",
  loadViewer: async () => session?.viewer ?? null,
};

setSidebarHost(sidebarHost);
