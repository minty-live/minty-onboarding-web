"use client";

/**
 * Page and error tracking for onboarding (`@minty/shared/usageTracker`, the user, 2026-12-22).
 * The wizard is one route, so its steps name their own screens (`/step/basic-information`, sent
 * by components/OnboardingApp.tsx through `trackStep`); errors come from the shared pieces, the
 * toasts and the crash screen. The tab's token says who and which company - verified by
 * accounts-api, never trusted. Drawn once, in app/layout.tsx.
 */

import { trackScreen } from "@minty/shared/tracker";
import { UsageTracker } from "@minty/shared/usageTracker";

import { FLASK_BASE } from "@/lib/flaskBase";
import { readTabToken, TAB_ENTITY_KEY } from "@/lib/wizardSession";
import { STEPS } from "@/lib/wizardSteps";

const APP_VERSION = (process.env.APP_VERSION ?? "").trim() || "dev";

function tabEntityId(): string | undefined {
  try {
    return window.sessionStorage.getItem(TAB_ENTITY_KEY) || undefined;
  } catch {
    return undefined;
  }
}

/** A wizard step's screen, named after it, never anything typed in it. */
export function stepScreen(id: number): string {
  const label = STEPS.find((s) => s.id === id)?.label ?? String(id);
  return `/step/${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
}

export function trackStep(id: number) {
  trackScreen(stepScreen(id));
}

export function UsageTrackerHost() {
  return (
    <UsageTracker
      app="onboarding"
      accountsApiUrl={FLASK_BASE}
      appVersion={APP_VERSION}
      getToken={() => readTabToken() || undefined}
      getEntityId={tabEntityId}
      manual={() => true}
    />
  );
}
