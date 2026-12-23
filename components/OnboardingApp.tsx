"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { onboardingFetch } from "@/lib/onboardingFetch";
import { sessionExpiredShown } from "@/lib/sessionExpired";
import ReactDOM from "react-dom";
import Icon from "./Icon";
import { friendlyError } from "../lib/errorCopy";
import { NavMenu, ViewerBadge } from "./ui/NavMenu";
import { setSidebarSession } from "./ui/sidebarHost";
import {
  StepCreateEntity,
  StepSelectModule,
  StepSalesSetting,
  StepAccountCode,
  StepOthers,
  StepBills,
  StepPettyCodes,
  StepInvite,
  StepAllSet,
} from "./OnboardingSteps";
import { toAmountString } from "@/lib/amount";
import { fetchCurrencies } from "@/lib/refData";
import { currencyDecimals } from "./steps/pettyCashFields";
import { StepAccountingSetup } from "./steps/AccountingSetup";
import { formatToday } from "@/lib/date";
import { urlFor } from "../lib/apiRoutes";
import { FLASK_BASE } from "../lib/flaskBase";
import { HANDOFF_CODE_REFUSED, redeemHandoffCodeOnce } from "@minty/shared/handoff";
import { MODULE_CODE_BY_ID, MODULE_ID_BY_CODE } from "../lib/modules";
import {
  STORAGE_KEY,
  XERO_RESUME_KEY,
  clearTabEntity,
  findLatestSession,
  readJwtClaims,
  TAB_TOKEN_KEY,
  readTabToken,
  sessionKey,
  signInAgainUrl,
  tabResume,
  takeLaunchParams,
  writeTabEntity,
  writeTabToken,
} from "../lib/wizardSession";
import {
  STEPS,
  accountingOf,
  deriveResumeStep,
  getActiveStepIds,
  getDisplaySteps,
  initialState,
  isStepComplete,
  mintyOnItsOwn,
  pettyIds,
  salesTicksOf,
} from "../lib/wizardSteps";
import Stepper from "./Stepper";
import { useToast } from "./Toast";
import { trackStep } from "./ui/UsageTrackerHost";
import type {
  AccountCodesResponse,
  ApiErrorBody,
  BillCodesResponse,
  ContactResult,
  CreateEntityResponse,
  EntityPayload,
  EntityResult,
  FinalizeResult,
  InvitePayload,
  InviteResponse,
  InviteResult,
  Invitation,
  ModuleCode,
  ModuleId,
  OnboardingState,
  PlanCatalog,
  Result,
  SalesMethods,
} from "../lib/api";
import type {
  AccountOptions,
  PettySub,
  StepProps,
  SubmitFn,
  WizardState,
  SetState,
  XeroConflict,
  XeroCurrency,
} from "../lib/types";
import { inviteRows } from "../lib/invites";
import { phoneForApi } from "../lib/validation";
import { useMounted } from "../lib/useMounted";
import { draftKey, draftScopeFromToken, removeDraft } from "@minty/shared/drafts";
import { StepDraftBinding } from "./StepDraft";
import {
  DRAFT_STEPS,
  STEP_DRAFT_FORM,
  draftSlice,
  isDraftStep,
  serverSlicesOf,
  type StepSlice,
} from "../lib/stepDraft";

/** Petty Cash Settings' side menu: each sub-step's name. */
const PETTY_SUB_LABEL: Record<number, string> = {
  5: "Sales",
  6: "Account Code",
  7: "Contact Setup",
};

export default function OnboardingApp() {
  const toast = useToast();
  const [current, setCurrent] = useState(1);
  const [state, setState] = useState(initialState);
  const [maxReached, setMaxReached] = useState(1);
  // The open step's auto-saved draft (lib/stepDraft.ts, components/StepDraft.tsx): each step's
  // values as the server last gave or took them - from GET /state on resume (nothing saved before
  // a company exists), the step's own loads and each successful save - so a draft can say whether
  // it is still based on them. Null until the wizard has settled: no draft is read before.
  const [serverSlices, setServerSlices] = useState<Record<number, StepSlice> | null>(null);
  // Steps 6-8 read their values after they open: their drafts wait for those reads.
  const [stepLoads, setStepLoads] = useState({ accounts: false, petty: false, bills: false });
  // The open step's draft `clear`, called once its own save has succeeded.
  const stepDraftClear = useRef<(() => void) | null>(null);
  // Each step is a screen of its own (ui_event, 2026-12-22), once the wizard has settled on where
  // it resumes - never the step 1 it starts on before then.
  const settled = serverSlices !== null;
  useEffect(() => {
    if (settled) trackStep(current);
  }, [current, settled]);
  const serverSaved = (step: number, part: StepSlice) =>
    setServerSlices((prev) => (prev ? { ...prev, [step]: { ...prev[step], ...part } } : prev));
  // Logged-in user, passed in by Module 1 on the launch URL after entity creation
  // (e.g. /?first=Dan&last=Smith or /?name=Dan%20Smith). No backend call needed.
  const [user, setUser] = useState<{ first: string; last: string; name: string }>({
    first: "",
    last: "",
    name: "",
  });
  // Short-lived JWT from Module 1 used to create the entity on Step 1.
  const [token, setToken] = useState("");
  // Whose drafts these are: the person in the token, and the company once it exists (before step 1
  // is saved there is none - the token's own, if it names one).
  const draftScope = useMemo(() => {
    const scope = draftScopeFromToken(token);
    return scope ? { userId: scope.userId, entityId: state.entity.id || scope.entityId } : null;
  }, [token, state.entity.id]);
  // A launch whose one-time code could not be swapped for the token (gap 4): the sentence to show.
  const [launchRefused, setLaunchRefused] = useState<string | null>(null);
  const [accountOptions, setAccountOptions] = useState<AccountOptions>({
    bank: [],
    cashSale: [],
    director: [],
    discrepancy: [],
    expense: [],
    contacts: [],
    bill: [],
  });
  // Live module prices + bulk-discount unit from Stripe, for Step 2's subscription
  // summary. Stays null until loaded (and if the fetch fails), which hides the
  // summary rather than showing invented figures.
  const [modulePlans, setModulePlans] = useState<PlanCatalog | null>(null);
  // Set on resume when the user landed past step 4 but Xero isn't connected in
  // the DB — drives the "connect to accounting first" pop-up.
  const [needsXeroPrompt, setNeedsXeroPrompt] = useState(false);
  // Set when the Xero OAuth round-trip returns `xero=mismatch` — the user logged
  // in with a Xero account whose email differs from the onboarding initiator's,
  // so the backend refused to connect the entity. Holds the email they MUST use
  // (the initiator's, from the `expected` param) so the Accounting step can show
  // a specific "use the account for X" message. Empty string = no mismatch.
  const [xeroMismatch, setXeroMismatch] = useState("");
  const [xeroChoose, setXeroChoose] = useState(false);
  // Set when the Xero OAuth round-trip returns `xero=conflict` — the chosen Xero
  // org is already linked to a different company, so the backend refused to
  // connect this one. Holds that company (name, id and whether this person may
  // free it) so the Accounting step can OFFER the move rather than only naming
  // what to go and disconnect. null = no conflict.
  const [xeroConflict, setXeroConflict] = useState<XeroConflict | null>(null);
  // Set when the Xero OAuth round-trip returns `xero=currency` (2026-11-24): the organisation's
  // currency isn't the company's, so accounts-api connected nothing. Holds both ISO codes and
  // the organisation's name so the Accounting step can say what to change. null = none.
  const [xeroCurrency, setXeroCurrency] = useState<XeroCurrency | null>(null);
  // Guard the portal for SSR — document.body isn't there during server render.
  const mounted = useMounted();

  // Module price catalog for Step 2's subscription summary. Fetched once the token
  // is in hand; it's entity-independent, so it doesn't wait on entity creation.
  // Failures are swallowed — `modulePlans` stays null and the summary is hidden, so
  // an unreachable Stripe never blocks the user from picking a module.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    onboardingFetch(urlFor(`/api/onboarding/plans`), {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.plans) && data.plans.length > 0) {
          setModulePlans(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token]);

  /* THIS USED TO HOLD `hasBillingConsent`, and it is gone on purpose.
   *
   * A `fetchBillingStatus` ran here on every wizard load, a `billingNonce` re-ran it after
   * a confirmation, and `onBillingConsent` flipped the flag optimistically — all so
   * step 2's Save & Next could decide whether to open the billing sheet. It stopped
   * deciding that when the card became optional, and the two screens that still care
   * (the subscription summary, and All Set's nudge) each read the status for themselves
   * against the entity they are describing.
   *
   * So this was a request per load answering a question nobody asked. Do not reinstate it
   * as shared state: consent is per (entity, payer), and a wizard-level flag is exactly
   * the shape that made the summary panel show a card for an entity that had never been
   * authorised.
   */

  const setupMode = accountingOf(state).mode;
  const activeIds = useMemo(
    () => getActiveStepIds(state.modules, setupMode),
    [state.modules, setupMode],
  );
  const displaySteps = useMemo(
    () => getDisplaySteps(state.modules, setupMode),
    [state.modules, setupMode],
  );
  // Petty Cash Settings' sub-steps by how Minty keeps the books (Minty's own: step 5 alone).
  const pettySteps = pettyIds(setupMode);
  // Step 5 is two pages (owner, 2026-11-18): Sales, then Opening Balance - the side menu lists both.
  const [pettySub, setPettySub] = useState<PettySub>("sales");
  const pettyMenu = pettySteps.flatMap((id) =>
    id === 5
      ? [
          { id, sub: "sales" as PettySub, label: "Sales" },
          { id, sub: "opening" as PettySub, label: "Opening Balance" },
        ]
      : [{ id, sub: undefined as PettySub | undefined, label: PETTY_SUB_LABEL[id] }],
  );

  // Helper: find the next active step id after `c`, or stay if at end.
  const nextActiveId = (c: number) => {
    const i = activeIds.indexOf(c);
    if (i === -1 || i === activeIds.length - 1) return c;
    return activeIds[i + 1];
  };
  const prevActiveId = (c: number) => {
    const i = activeIds.indexOf(c);
    if (i <= 0) return c;
    return activeIds[i - 1];
  };

  const set: SetState = (patch) =>
    setState((prev) => ({ ...prev, ...(typeof patch === "function" ? patch(prev) : patch) }));

  // Latest `state` mirrored into a ref for async flows (cold resume) that must
  // both write the state AND keep using the value they wrote. Reading it inside
  // a setState updater doesn't work: React only runs the updater synchronously
  // when the fiber has no other update pending (the eager-state bailout), so a
  // variable assigned in there is undefined whenever anything else queued first.
  // Writers that need this pair up `stateRef.current = next; setState(next);` so
  // the ref carries the update even before the render commits.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Persist the FE step the user is now on as the resume position. Written on
  // every advance (Save & Next) and on Save & Exit, so resume lands on the
  // furthest step reached — this is what lets the Xero gate fire its pop-up when
  // saved_step > 4 but Xero isn't connected. Best-effort: never block the UI.
  const persistSavedStep = (step: number) => {
    if (!token || !state.entity.id) return;
    try {
      onboardingFetch(urlFor(`/api/onboarding/saved-step`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, saved_step: step }),
      }).catch(() => {});
    } catch {
      /* best-effort — ignore */
    }
  };

  const next = () => {
    // stateRef, not `state`: a writer that just changed the state and moves on in the same tick
    // (step 5's Skip for now) is judged on what it wrote.
    if (!isStepComplete(current, stateRef.current)) return;
    // The step is done (its own save succeeded before this): its draft goes.
    stepDraftClear.current?.();
    const n = nextActiveId(current);
    setCurrent(n);
    setMaxReached((m) => Math.max(m, n));
    persistSavedStep(n);
  };
  const back = () => setCurrent((c) => prevActiveId(c));
  // All Set locks the stepper (goto below); this is its one way back, to a step finalize
  // named as unfinished.
  const returnToStep = (id: number) => {
    if (activeIds.includes(id)) setCurrent(id);
  };
  const goto = (id: number) => {
    if (!activeIds.includes(id)) return;
    // Onboarding is finished on the "All Set" step (9) — lock the stepper so the
    // user can't jump back into earlier steps once they've reached it.
    if (current === 9) return;
    if (id > maxReached) return;
    // Block forward jumps from a step that isn't complete (e.g. sub-step "Account Code" from "Sales")
    if (id > current && !isStepComplete(current, state)) {
      window.dispatchEvent(
        new CustomEvent("onb-validation-blocked", { detail: { from: current, to: id } }),
      );
      return;
    }
    setCurrent(id);
  };
  // If the user toggles a module off after reaching a step belonging to it, snap back
  // to a still-active step so we never sit on a hidden one.
  //
  // Done DURING RENDER (React's "adjusting state when a prop changes"), not in an
  // effect: the condition is false again as soon as the state is corrected, so this
  // settles in one extra render and the hidden step never paints. The effect version
  // committed the hidden step first and corrected it a frame later.
  const closestActiveAtOrBelow = (id: number) => {
    for (let i = id; i >= 1; i--) if (activeIds.includes(i)) return i;
    return 1;
  };
  if (!activeIds.includes(current)) {
    setCurrent(closestActiveAtOrBelow(current - 1));
  }
  // Also clamp maxReached so it never points at a removed step.
  if (!activeIds.includes(maxReached)) {
    setMaxReached(Math.max(closestActiveAtOrBelow(maxReached), current));
  }

  // Without this gate the persist effect fires on first mount with the empty
  // initialState and overwrites the saved session before the load effect can
  // read it (effects run in declaration order, but setState calls from inside
  // them don't take effect until the next render).
  const hydratedRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!hydratedRef.current) return;
    try {
      const key = sessionKey(state.entity.id);
      // The token goes to this tab's sessionStorage only, never into the localStorage blob;
      // the company beside it, so a plain reload can resume it from GET /state.
      writeTabToken(token);
      writeTabEntity(state.entity.id);
      window.localStorage.setItem(
        key,
        JSON.stringify({
          current,
          maxReached,
          state,
          user,
          savedAt: Date.now(),
        }),
      );
      // Once an id exists, the pre-id draft under the bare key is obsolete —
      // drop it so it can't be replayed by a later fresh load.
      if (key !== STORAGE_KEY) window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore quota / serialization errors */
    }
  }, [current, maxReached, state, token, user]);

  // Cold resume: rehydrate the whole wizard from the backend `entities` row
  // (status='onboarding') instead of localStorage, so resume works in a fresh
  // browser / incognito / cleared storage / another device. The backend GET
  // /api/onboarding/state is authoritative; localStorage is a cache-only
  // fallback used if the fetch fails. `resumeToken` is the fresh JWT the resume
  // redirect minted; it authorizes calls for this entity_id (membership-checked).
  const resumeFromServer = async (entityId: string, resumeToken: string) => {
    let payload: OnboardingState | null = null;
    try {
      const res = await onboardingFetch(
        urlFor(`/api/onboarding/state?entity_id=${encodeURIComponent(entityId)}`),
        { headers: { Authorization: `Bearer ${resumeToken}` } },
      );
      if (res.ok) payload = await res.json().catch(() => null);
      // 401/403/404 → fall through to localStorage fallback below. (A 403 `setup_owner_only` -
      // a member who did not start this setup - has already sent the browser to the company
      // list in onboardingFetch; owner, 2026-12-08.)
    } catch {
      /* network error → fall back to localStorage */
    }

    if (payload && payload.entity_id) {
      const modules = (Array.isArray(payload.modules) ? payload.modules : [])
        .map((code: ModuleCode) => MODULE_ID_BY_CODE[code])
        .filter((id): id is ModuleId => Boolean(id));
      // Build the FE-shaped state once so the wizard and the resume-step
      // derivation see exactly the same data (deriveResumeStep/isStepComplete
      // read the FE `state` shape, not the raw backend payload).
      // Rehydrate the petty-cash Sales Setting (step 5) from the backend so a
      // cold resume doesn't show it blank. `sales_methods.{electronic,delivery}`
      // mirror the POST /sales-methods payload. The beginning petty-cash amount
      // lives in the draft's `opening_balance.opening_balance` (the inner field);
      // `opening_balance.cash_addition` is now forced to 0 by the backend and
      // must NOT be used. `opening_balance` (the object) is null when no draft
      // exists yet.
      const sm: Partial<SalesMethods> = payload.sales_methods || {};
      const ob = payload.opening_balance;
      const obAmount = ob?.opening_balance;
      // Built from `stateRef`, not from inside a setState updater: the updater
      // only runs synchronously when nothing else is queued on this component,
      // and the resume path queues setToken/setUser/entity-name first — so the
      // updater ran during the next render and everything below read an
      // undefined `nextState` ("Cannot read properties of undefined").
      // The ref is current by now: the awaited fetch lands in a later task than
      // the init effect, so its batched updates (incl. the URL entity_name) have
      // rendered and the mirror effect has run.
      const prev = stateRef.current;
      const nextState: WizardState = {
        ...prev,
        entity: {
          ...prev.entity,
          id: payload.entity_id,
          // Keep FE display defaults when the server omits a field.
          ...(payload.entity?.name ? { name: payload.entity.name } : {}),
          ...(payload.entity?.country ? { country: payload.entity.country } : {}),
          ...(payload.entity?.currency ? { currency: payload.entity.currency } : {}),
          currencyLocked: payload.entity?.currency_locked === true,
          // Optional and legitimately empty, so key off presence rather than
          // truthiness — otherwise a cleared phone/email would never rehydrate.
          ...(payload.entity?.phone !== undefined ? { phone: payload.entity.phone } : {}),
          ...(payload.entity?.email !== undefined ? { email: payload.entity.email } : {}),
        },
        modules,
        xero: payload.xero?.connected
          ? { connected: true, org: payload.xero.org || prev.xero.org }
          : prev.xero,
        // Step 4's answers (Accounting Setup); absent from an older API, which keeps the defaults.
        accounting: payload.accounting
          ? {
              mode: payload.accounting.mode,
              businessType: payload.accounting.business_type,
              usesSalesCash: payload.accounting.uses_sales_cash,
              // The API answers the ticks in effect; unchosen they stay null (the type picks).
              sellsElectronic: payload.accounting.sales_chosen
                ? (payload.accounting.sells_electronic ?? null)
                : null,
              sellsDelivery: payload.accounting.sales_chosen
                ? (payload.accounting.sells_delivery ?? null)
                : null,
            }
          : accountingOf(prev),
        // Converted: the API says first_name/last_name, the cards read first/last.
        // Written in raw, a resumed wizard showed every invitee with no name.
        invites: Array.isArray(payload.invites)
          ? inviteRows(payload.invites, prev.invites)
          : prev.invites,
        pettyCash: {
          ...prev.pettyCash,
          ...(Array.isArray(sm.electronic) ? { electronicMethods: sm.electronic } : {}),
          ...(Array.isArray(sm.delivery) ? { deliveryMethods: sm.delivery } : {}),
          ...(ob?.opening_date ? { openingDate: ob.opening_date } : {}),
          ...(obAmount !== undefined && obAmount !== null
            ? { openingBalance: String(obAmount) }
            : {}),
          // Step 5 skipped, no balance since (2026-11-26): the step counts as done.
          ...(payload.opening_skipped ? { openingSkipped: true } : {}),
        },
      };
      stateRef.current = nextState;
      setState(nextState);
      setServerSlices(serverSlicesOf(nextState));
      // Seed the "last persisted" snapshot from the resumed entity so a revisit
      // to Step 1 that changes nothing stays a no-op (no needless PUT). Uses the
      // same fields nextState landed on, falling back to FE display defaults.
      // Normalized the same way submitEntity builds its payload, so the
      // unchanged-check compares like with like — otherwise every resumed
      // visit to Step 1 fired a pointless PUT on fields nobody touched.
      savedEntityRef.current = {
        entity_name: nextState.entity.name,
        country: nextState.entity.country,
        currency: nextState.entity.currency,
        business_email: (nextState.entity.email || "").trim(),
        contact_phone: phoneForApi(nextState.entity.phone || ""),
      };
      // Land on the FE step the backend persisted (`payload.saved_step`), with
      // the Xero gate applied — deriveResumeStep handles the contract, including
      // the null-saved_step fallback. We do NOT use the backend's `current_step`
      // as a forward floor: its index space differs and a stale/higher value
      // would shove the user past an incomplete step (the bug where resume
      // jumped straight to "Connect to Accounting"). current_step/max_reached
      // only raise the ceiling so already-reached steps stay unlocked.
      const derived = deriveResumeStep(nextState, payload.saved_step);
      const landing = Math.max(derived.step, 1);
      const ceiling = Math.max(
        landing,
        Number(payload.current_step) || 0,
        Number(payload.max_reached) || 0,
      );
      setCurrent(landing);
      setMaxReached(ceiling);
      // Resumed past the Xero gate without a live connection — prompt the user
      // back to step 4 (they keep their place; the pop-up routes them).
      if (derived.needsXero) setNeedsXeroPrompt(true);
      return;
    }

    // Fallback: server resume unavailable — try this entity's own cached
    // session (per-entity key). (Different/expired sessions are ignored.)
    let fallback: WizardState = stateRef.current;
    try {
      const saved = JSON.parse(window.localStorage.getItem(sessionKey(entityId)) || "null");
      if (saved && saved.state) {
        const sameEntity = saved.state.entity && saved.state.entity.id === entityId;
        if (sameEntity) {
          fallback = { ...initialState(), ...saved.state };
          setState(saved.state);
          if (typeof saved.current === "number" && saved.current >= 1) setCurrent(saved.current);
          if (typeof saved.maxReached === "number" && saved.maxReached >= 1)
            setMaxReached(saved.maxReached);
        }
      }
    } catch {
      /* ignore corrupt storage */
    }
    // No answer from the server: the cached copy is the best guess at what it holds.
    setServerSlices(serverSlicesOf(fallback));
  };

  // Pick up the logged-in user (and optionally the new entity name) from the
  // launch URL that Module 1 opens after the entity is created. Falls back to
  // nothing if absent, so running the app standalone still works.
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Gap 4 (2026-11-09): accounts-api launches with a one-time `code`, never the token (one in
    // the address is dropped by takeLaunchParams). Swap it first (once per code - Strict Mode runs
    // this effect twice), then start as a token launch would: the launch params are cached, so
    // the swapped token joins them.
    const launch = takeLaunchParams();
    const code = (launch.get("code") || "").trim();
    if (code && !launch.get("token")) {
      let live = true;
      redeemHandoffCodeOnce(FLASK_BASE, code).then(
        (swapped) => {
          if (!live) return;
          launch.set("token", swapped);
          hydrate();
        },
        (err: unknown) => {
          if (!live) return;
          setLaunchRefused(
            err instanceof Error && err.message ? err.message : HANDOFF_CODE_REFUSED,
          );
        },
      );
      return () => {
        live = false;
      };
    }
    hydrate();

    function hydrate() {
      try {
        hydrateOnce();
      } finally {
        hydratedRef.current = true;
      }
    }
    function hydrateOnce() {
      // Read once, and out of the address bar before anything else runs (lib/wizardSession).
      const p = takeLaunchParams();

      // Module 1 sends ?fresh=1 when the user clicks "+" (create new entity).
      // fresh and entity_id are mutually exclusive. Start clean: drop any saved
      // pre-id draft so we never resume the last in-progress entity. Per-entity
      // sessions (minty_onboarding_session:<id>) are left intact so other
      // in-progress entities keep their saved progress.
      const isFresh = p.get("fresh") === "1";
      if (isFresh) {
        clearTabEntity();
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          /* ignore */
        }
      }

      // Returning from the real Xero OAuth round-trip (Module 1 → Xero → here).
      // Restore the progress we stashed before leaving and land on the
      // Accounting step (3). Cleared immediately so a later refresh won't resume.
      const xeroParam = (p.get("xero") || "").trim();
      if (xeroParam) {
        let resumed = null;
        try {
          resumed = JSON.parse(window.sessionStorage.getItem(XERO_RESUME_KEY) || "null");
        } catch {
          /* ignore corrupt storage */
        }
        try {
          window.sessionStorage.removeItem(XERO_RESUME_KEY);
        } catch {
          /* ignore */
        }
        const today = formatToday();
        // The Xero tenant/org name reported back by Xero (real connected entity).
        const xeroOrg = (p.get("org") || "").trim();
        // Wrong-account block: the backend refused to connect because the Xero
        // login email didn't match the onboarding initiator. `expected` carries
        // the email the user must log in with (URL-encoded). Record it so the
        // Accounting step can message it; connection state stays false below.
        if (xeroParam === "mismatch") {
          setXeroMismatch((p.get("expected") || "").trim() || "unknown");
        } else {
          setXeroMismatch("");
        }
        // Nothing connected: the Xero login sees several organisations no company holds,
        // so Flask didn't guess which one was picked. The step says how to narrow it down.
        setXeroChoose(xeroParam === "choose");
        // One-org-one-company block: the org the user picked is already linked to
        // another company. `conflict_entity` names it (URL-encoded; searchParams
        // decodes) so the step can say which one to disconnect first. It can be
        // absent in edge cases, so fall back to 'unknown' and render generic copy.
        // `conflict_entity_id` and `conflict_can_move` go with it, so the step can
        // OFFER the move (free it there, then back through Xero) rather than only
        // telling the person to go and do it themselves.
        if (xeroParam === "conflict") {
          setXeroConflict({
            name: (p.get("conflict_entity") || "").trim() || "unknown",
            entityId: (p.get("conflict_entity_id") || "").trim(),
            canMove: p.get("conflict_can_move") === "1",
          });
        } else {
          setXeroConflict(null);
        }
        // Currency block: the organisation keeps its books in another currency. Nothing was
        // connected; the step says which currency to choose in step 1 (or which org to use).
        if (xeroParam === "currency") {
          setXeroCurrency({
            org: xeroOrg,
            xeroCurrency: (p.get("xero_currency") || "").trim(),
            expected: (p.get("expected_currency") || "").trim(),
          });
        } else {
          setXeroCurrency(null);
        }
        // A blocked attempt (mismatch/conflict) leaves the entity unconnected
        // backend-side. Force disconnected rather than restoring the stashed
        // state, which would wrongly show "connected" for a user who was already
        // linked to one org and tried to switch to a conflicting one.
        const blocked =
          xeroParam === "mismatch" || xeroParam === "conflict" || xeroParam === "currency";
        if (resumed) {
          if (resumed.token) setToken(resumed.token);
          if (resumed.user) setUser(resumed.user);
          setState((prev) => ({
            ...prev,
            ...(resumed.state || {}),
            xero:
              xeroParam === "connected"
                ? { connected: true, org: xeroOrg, lastConnected: today }
                : blocked
                  ? {
                      ...((resumed.state && resumed.state.xero) || prev.xero),
                      connected: false,
                      org: "",
                    }
                  : (resumed.state && resumed.state.xero) || prev.xero,
          }));
          setMaxReached((m) => Math.max(m, resumed.maxReached || 4, 4));
        } else if (blocked) {
          setState((prev) => ({ ...prev, xero: { ...prev.xero, connected: false, org: "" } }));
        } else if (xeroParam === "connected") {
          setState((prev) => ({
            ...prev,
            xero: { connected: true, org: xeroOrg, lastConnected: today },
          }));
        }
        // Back from Xero: the person chose Xero on step 4.1, so step 4 opens on Connect to Xero
        // even when the stashed session predates the choice (or there was none).
        setState((prev) => ({ ...prev, accounting: { ...accountingOf(prev), mode: "xero" } }));
        // Connected: the currency is now Xero's, and Step 1 holds it (the API refuses a change).
        if (xeroParam === "connected")
          setState((prev) => ({ ...prev, entity: { ...prev.entity, currencyLocked: true } }));
        setCurrent(4);
        setMaxReached((m) => Math.max(m, 4));
        setServerSlices(
          serverSlicesOf({ ...initialState(), ...((resumed && resumed.state) || {}) }),
        );
        return;
      }

      // Cold resume from the backend. The resume redirect carries both
      // entity_id and a fresh token. When present, the DB row is authoritative —
      // set identity from the URL synchronously, kick off the async server fetch,
      // and skip the localStorage path (resumeFromServer falls back to it on
      // failure). This is what makes resume survive empty localStorage.
      const resumeEntityId = (p.get("entity_id") || "").trim();
      const resumeUrlToken = (p.get("token") || "").trim();
      if (resumeEntityId && resumeUrlToken) {
        setToken(resumeUrlToken);
        const rFirst = (p.get("first") || "").trim();
        const rLast = (p.get("last") || "").trim();
        const rName = (p.get("name") || "").trim();
        if (rFirst || rLast || rName) {
          setUser({ first: rFirst, last: rLast, name: rName || `${rFirst} ${rLast}`.trim() });
        }
        const rEntityName = (p.get("entity_name") || p.get("entity") || "").trim();
        if (rEntityName) {
          setState((prev) => ({ ...prev, entity: { ...prev.entity, name: rEntityName } }));
        }
        // Not awaited — the init effect stays synchronous; setters land on the
        // next render. The params are already out of the address bar (takeLaunchParams).
        resumeFromServer(resumeEntityId, resumeUrlToken);
        return;
      }

      const urlToken = (p.get("token") || "").trim();
      // A plain reload: nothing in the address bar (it was taken out on arrival), but this
      // tab knows its company and holds an unexpired token. Ask the server, exactly as the
      // resume redirect does, rather than trusting a cache that may be missing, expired or
      // another company's (owner, 2026-10-27). resumeFromServer falls back to the cache.
      const reload = !urlToken && !isFresh ? tabResume() : null;
      if (reload) {
        setToken(reload.token);
        resumeFromServer(reload.entityId, reload.token);
        return;
      }
      // No URL entity_id reached here (the resume branch above returns early), so
      // this is the pre-id draft under the bare global key. On a fresh launch it
      // was just cleared, so `saved` will be null and we start clean.
      let saved = null;
      if (!isFresh) {
        try {
          saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "null");
        } catch {
          /* ignore corrupt storage */
        }
        // No pre-id draft under the bare key? Once an entity exists the session
        // moves to `minty_onboarding_session:<id>` (and the bare key is cleared),
        // so an ordinary refresh — which has no entity_id in the URL — must fall
        // back to the most recent per-entity session or it resets to zero.
        if (!saved) saved = findLatestSession();
      }
      if (saved) {
        // A blob written before 2026-10-05 still carries the token; newer ones never do.
        const savedToken = saved.token || readTabToken();
        const savedClaims = readJwtClaims(savedToken);
        const urlClaims = readJwtClaims(urlToken);
        const now = Math.floor(Date.now() / 1000);
        const savedExpired = !!(savedClaims && savedClaims.exp && savedClaims.exp <= now);
        const differentUser = !!(
          urlClaims &&
          savedClaims &&
          urlClaims.user_id !== savedClaims.user_id
        );
        // A launch URL that names an entity is an explicit "onboard THIS entity"
        // intent from Module 1. If the saved blob is for a different entity, it's
        // stale (e.g. a prior abandoned session) — discard it so the new entity
        // wins instead of replaying the old id/name and 403-ing on its modules.
        const urlEntityName = (p.get("entity_name") || p.get("entity") || "").trim();
        const savedEntityName = (
          (saved.state && saved.state.entity && saved.state.entity.name) ||
          ""
        ).trim();
        const differentEntity = !!(
          urlEntityName &&
          savedEntityName &&
          urlEntityName.toLowerCase() !== savedEntityName.toLowerCase()
        );
        if (savedExpired || differentUser || differentEntity) {
          try {
            window.localStorage.removeItem(STORAGE_KEY);
          } catch {
            /* ignore */
          }
        } else {
          if (urlToken) setToken(urlToken);
          else if (savedToken) setToken(savedToken);
          if (saved.user) setUser(saved.user);
          if (saved.state) setState(saved.state);
          if (typeof saved.current === "number" && saved.current >= 1) setCurrent(saved.current);
          if (typeof saved.maxReached === "number" && saved.maxReached >= 1) {
            setMaxReached(saved.maxReached);
          }
          // Before a company exists nothing is saved on the server; after, this copy is it.
          setServerSlices(
            serverSlicesOf(
              saved.state?.entity?.id ? { ...initialState(), ...saved.state } : initialState(),
            ),
          );
          return;
        }
      }

      const first = (p.get("first") || "").trim();
      const last = (p.get("last") || "").trim();
      const name = (p.get("name") || "").trim();
      if (first || last || name) {
        setUser({ first, last, name: name || `${first} ${last}`.trim() });
      }
      const entityName = (p.get("entity_name") || p.get("entity") || "").trim();
      if (entityName) {
        setState((prev) => ({ ...prev, entity: { ...prev.entity, name: entityName } }));
      }
      const t = (p.get("token") || "").trim();
      if (t) setToken(t);
      // A new company: nothing saved on the server yet.
      setServerSlices(serverSlicesOf(initialState()));
    }
  }, []);

  // Kick off the real Xero OAuth flow (Step 3), mirroring Module 1's
  // "Connect to Xero". Stashes progress so the round-trip returns here at the
  // Accounting step. When run standalone (no entity created), it simulates a
  // connection so the prototype still works.
  const connectXero = () => {
    // Starting a fresh attempt clears any prior wrong-account banner so a retry
    // doesn't show a stale "use the account for X" message.
    setXeroMismatch("");
    const today = formatToday();
    if (!state.entity.id) {
      set({
        xero: {
          connected: true,
          org: state.entity.name || "Your entity",
          lastConnected: today,
        },
      });
      return;
    }
    try {
      window.sessionStorage.setItem(
        XERO_RESUME_KEY,
        JSON.stringify({ state, token, user, maxReached }),
      );
    } catch {
      /* ignore quota / serialization errors */
    }
    // Pass the entity context so the backend resolves the exact entity on the
    // OAuth callback (it embeds this into the OAuth state). entity_id is the
    // preferred exact match; entity_name is the fallback. Passing neither falls
    // back to the user's latest in-progress entity — safe, but not exact.
    window.location.href =
      urlFor(`/xero_connect?from=onboarding`) +
      `&entity_id=${encodeURIComponent(state.entity.id)}` +
      `&entity_name=${encodeURIComponent(state.entity.name || "")}`;
  };

  // Disconnect Xero from the Accounting step. The entity stays in onboarding
  // (still resumable); the backend revokes on Xero's side and clears the token.
  // When run standalone (no entity/token), just flip local state so the
  // prototype still works.
  const disconnectXero = async (): Promise<Result> => {
    if (!token || !state.entity.id) {
      set({ xero: { ...state.xero, connected: false, org: "" } });
      return { ok: true };
    }
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/xero/disconnect`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't disconnect that. Mind trying again?"),
        };
      // Disconnected: Step 1's currency opens again, as the API's lock does.
      set({
        xero: { ...state.xero, connected: false, org: "" },
        entity: { ...state.entity, currencyLocked: false },
      });
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // The move the conflict dialog offers: free the organisation on the company
  // holding it, then straight back through Xero for this one. Two steps, because
  // the grant the refused attempt created was handed back to Xero - there is no
  // token left to reuse. `/xero/release` and not `/xero/disconnect`: that one
  // leaves the company it clears in `onboarding` status, right for the company
  // being onboarded and wrong for the live one being freed.
  //
  // Resolves only on a FAILURE. On success connectXero() leaves the page, so the
  // dialog stays as it is rather than flashing a state nobody would see.
  const releaseXeroConflict = async (): Promise<Result> => {
    const holder = xeroConflict?.entityId;
    if (!holder) return { ok: false, error: "I don't know which entity to disconnect." };
    if (!token) return { ok: false, error: "Please sign in again to do that." };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/xero/release`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: holder }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(
            data,
            "I couldn't disconnect that entity from Xero. Mind trying again?",
          ),
        };
      setXeroConflict(null);
      connectXero();
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Re-validate the Xero connection against the backend (same DB-backed
  // GET /api/onboarding/state that resumeFromServer reads), but lightweight:
  // it reads ONLY xero.connected and reconciles that, without touching the
  // current step or other in-session state. Used on an ordinary refresh, where
  // we rehydrate from localStorage — which can carry a stale
  // `xero.connected: true` from before a *different* user (e.g. the invitee)
  // disconnected the entity from Xero on their own session. localStorage is
  // per-browser, so the inviter's cache never sees that revocation; only the
  // backend knows. Best-effort: a network/auth failure leaves the cached state
  // untouched so a transient blip can't wipe a real connection. Returns the
  // backend's connected boolean, the string 'expired' when the token was refused
  // (401 — the caller sends the person to sign in again), or null if unknown.
  const verifyXeroConnection = async () => {
    if (!token || !state.entity.id) return null;
    try {
      const res = await onboardingFetch(
        urlFor(`/api/onboarding/state?entity_id=${encodeURIComponent(state.entity.id)}`),
        { headers: { Authorization: `Bearer ${token}` } },
      );
      // 401 → the token was refused: it ran out, or the Minty sign-in behind it
      // ended (Phase 9). Surface it distinctly so the caller sends the person to
      // sign in again rather than swallowing it as a transient blip.
      if (res.status === 401) return "expired";
      if (!res.ok) return null;
      const payload = await res.json().catch(() => null);
      if (!payload) return null;
      const connected = !!(payload.xero && payload.xero.connected);
      setState((prev) => {
        if (!!prev.xero.connected === connected) {
          // Still matches: only refresh the org label if the backend has one.
          return connected && payload.xero.org && payload.xero.org !== prev.xero.org
            ? { ...prev, xero: { ...prev.xero, org: payload.xero.org } }
            : prev;
        }
        // Connection state changed under us — reconcile to the backend.
        return connected
          ? {
              ...prev,
              xero: { ...prev.xero, connected: true, org: payload.xero.org || prev.xero.org },
            }
          : { ...prev, xero: { ...prev.xero, connected: false, org: "" } };
      });
      return connected;
    } catch {
      return null; // transient failure → keep cached state
    }
  };

  // Step 4 and every step after it depend on a live Xero connection, so each
  // time we land on a step 4+ we re-check the backend (localStorage can be
  // stale — see verifyXeroConnection). This catches a disconnect that happened
  // on a *different* session (e.g. the invitee revoked Xero) whether it landed
  // before this page loaded or while the user is mid-onboarding. If the
  // connection was revoked, the fn flips local state to "Not connected"; when
  // the user is *past* step 4 we also nudge them back via the existing
  // needs-Xero prompt (the same modal cold resume uses, see needsXeroPrompt).
  //
  // Kept cheap so per-landing re-checks don't drag: (1) an in-flight latch so
  // overlapping landings never fire a second concurrent /state fetch; (2) the
  // fetch is background-only — never awaited by render, so it can't block
  // paint; (3) verifyXeroConnection returns the SAME state object when nothing
  // changed, so the common "still connected" case triggers no re-render.
  const verifyingXeroRef = useRef(false);
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (current < 4) return;
    if (!token || !state.entity.id) return;
    if (verifyingXeroRef.current) return; // a check is already running
    verifyingXeroRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const connected = await verifyXeroConnection();
        if (cancelled) return;
        if (connected === "expired") {
          // The sign-in ended under us (Phase 9) - not Xero: relaunch through accounts-api,
          // which asks the person to sign in first when it has to (lib/wizardSession.ts) -
          // unless onboardingFetch already said the session has expired (2026-11-19).
          if (!sessionExpiredShown())
            window.location.href = signInAgainUrl(FLASK_BASE, stateRef.current.entity.id);
          return;
        }
        // A company keeping its books in Minty on its own has no Xero to lose.
        if (current > 4 && !mintyOnItsOwn(stateRef.current) && connected === false) {
          setNeedsXeroPrompt(true);
        }
      } finally {
        verifyingXeroRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, token, state.entity.id]);

  // Snapshot of the entity fields as they were last persisted to the backend,
  // so a revisit can tell whether the user actually changed anything (and skip
  // the network round-trip if not).
  const savedEntityRef = useRef<EntityPayload | null>(null);

  // Create the entity in Module 1 (Step 1), or update it in place when the user
  // goes back and edits an already-created entity. Token-authenticated; no
  // cookies. When launched standalone (no token), it no-ops so the prototype
  // still runs.
  const submitEntity = async (): Promise<EntityResult> => {
    if (!token) return { ok: true }; // standalone / no Module 1 handoff
    const payload = {
      entity_name: state.entity.name,
      country: state.entity.country,
      currency: state.entity.currency,
      // Optional. Always sent, even when empty: the backend reads an empty
      // string as "clear this field", so a user who deletes their phone number
      // on revisit actually gets it removed.
      business_email: (state.entity.email || "").trim(),
      contact_phone: phoneForApi(state.entity.phone || ""),
    };

    // --- Revisit: entity already exists, so this is an EDIT, not a create. ---
    if (state.entity.id) {
      // If nothing changed since the last persist, there's nothing to save —
      // keep the old no-op behaviour and just advance.
      const prev = savedEntityRef.current;
      const unchanged =
        prev &&
        prev.entity_name === payload.entity_name &&
        prev.country === payload.country &&
        prev.currency === payload.currency &&
        prev.business_email === payload.business_email &&
        prev.contact_phone === payload.contact_phone;
      if (unchanged) return { ok: true };

      try {
        // Revisiting Step 1 overwrites the entity in place via
        // PUT /api/onboarding/entity/{entity_id} (same fields as create) — it
        // never creates a new entity. Returns { entity_id, name } on success;
        // names need not be unique (owner, 2026-11-16). Accepts the same
        // field aliases as /create (entity_name|name, country|country_code,
        // currency|currency_code); we send the canonical names.
        const res = await onboardingFetch(
          urlFor(`/api/onboarding/entity/${encodeURIComponent(state.entity.id)}`),
          {
            method: "PUT",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify(payload),
          },
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const backendMsg = friendlyError(data, "I couldn't save that entity. Mind trying again?");
          return { ok: false, error: backendMsg };
        }
        savedEntityRef.current = { ...payload };
        return { ok: true };
      } catch {
        return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
      }
    }

    // --- First time through: create the entity. ---
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/create`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      const data: Partial<CreateEntityResponse> & ApiErrorBody = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Names need not be unique (owner, 2026-11-16), so no refusal here is
        // about the name being used; a 400 (e.g. empty name) passes through.
        const backendMsg = friendlyError(data, "I couldn't create that entity. Mind trying again?");
        return { ok: false, error: backendMsg };
      }
      if (data.entity_id) {
        setState((prev) => ({ ...prev, entity: { ...prev.entity, id: data.entity_id } }));
        // Step 1's draft was kept before the company existed (no company in its key): it is saved.
        const before = draftScopeFromToken(token);
        if (before) removeDraft(draftKey(before, STEP_DRAFT_FORM, "1"));
      }
      savedEntityRef.current = { ...payload };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const submitModule = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const moduleCodes = (state.modules || []).map((id) => MODULE_CODE_BY_ID[id]).filter(Boolean);
    if (moduleCodes.length === 0)
      return {
        ok: false,
        error: "I'll need at least one module to get started — which one sounds right?",
      };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/modules`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, modules: moduleCodes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "Something went wrong on my end. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const submitSalesMethods = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const ticks = salesTicksOf(accountingOf(state));
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/sales-methods`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          entity_id: state.entity.id,
          // Only the lists whose sales account is ticked (owner, 2026-11-17); a retail shop, a
          // service or a general business keeps its one Non-cash list as electronic.
          electronic: ticks.electronic ? state.pettyCash.electronicMethods || [] : [],
          delivery: ticks.delivery ? state.pettyCash.deliveryMethods || [] : [],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save those. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const submitOpeningBalance = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const p = state.pettyCash;
    const empty =
      p.openingBalance === undefined ||
      p.openingBalance === null ||
      String(p.openingBalance).trim() === "";
    if (empty) return { ok: true };
    // In the company currency's places (JPY is whole amounts); the API refuses finer ones.
    const decimals = currencyDecimals(state.entity.currency, await fetchCurrencies());
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/opening-balance`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          entity_id: state.entity.id,
          opening_date: p.openingDate,
          // Beginning petty-cash amount lives in opening_balance now (cash_addition
          // is forced to 0 by the backend); send it here so save and resume agree.
          // Normalized to an exact 2dp decimal string so the payload doesn't depend
          // on whether the user blurred the field before saving.
          opening_balance: toAmountString(p.openingBalance ?? "", decimals),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save that opening balance. Mind trying again?"),
        };
      // A saved balance is no longer skipped (the API clears its mark too).
      if (state.pettyCash.openingSkipped)
        setState((s) => ({ ...s, pettyCash: { ...s.pettyCash, openingSkipped: false } }));
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Step 5's "Skip for now" (owner, 2026-11-26): the balance stays NOT SET (never 0) and the first
  // petty cash report asks for it; the API remembers the skip, so the wizard resumes past step 5.
  const skipOpeningBalance = async (): Promise<Result> => {
    if (!token || !state.entity.id)
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/opening-balance/skip`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't skip that just now. Mind trying again?"),
        };
      // A company that already has a saved balance keeps it (the API answers skipped: false):
      // nothing on screen is cleared and the step is done on that balance.
      if (data?.skipped === false) return { ok: true };
      const prev = stateRef.current;
      const nextState: WizardState = {
        ...prev,
        pettyCash: { ...prev.pettyCash, openingBalance: "", openingDate: "", openingSkipped: true },
      };
      stateRef.current = nextState;
      setState(nextState);
      serverSaved(5, { openingBalance: "", openingDate: "" });
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Read again every time one of its steps opens (the user, 2026-11-26: a once-per-session read went
  // stale after a change on Accounting Setup). The counter drops an answer that a newer read, or
  // leaving the step, has overtaken; the step's draft waits for the fresh read (stepLoads).
  const accountSeq = useRef(0);
  useEffect(() => {
    if (current !== 5 && current !== 6 && current !== 7) return;
    if (!token || !state.entity.id) return;
    // Minty on its own chose its accounts in step 4 and has no Xero contacts: nothing to load (the
    // read is Xero's, and would answer 409).
    if (setupMode === "minty") return;
    const seq = ++accountSeq.current;
    onboardingFetch(
      urlFor(`/api/onboarding/account-codes?entity_id=${encodeURIComponent(state.entity.id)}`),
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    )
      .then((res) => {
        if (!res.ok) throw new Error(`account codes answered ${res.status}`);
        return res.json() as Promise<AccountCodesResponse>;
      })
      .then((data) => {
        if (seq !== accountSeq.current) return; // overtaken by a newer read, or the step was left
        setStepLoads((l) => ({ ...l, accounts: true }));
        if (!data || !data.connected) return;
        const bank = data.bank_accounts || [];
        const cashSale = data.cash_sale_accounts || [];
        const director = data.director_accounts || [];
        const discrepancy = data.discrepancy_accounts || [];
        const expense = data.expense_codes || [];
        const contacts = data.contacts || [];
        // Merged, not replaced. This used to overwrite the whole object, which dropped
        // any bill codes already loaded -- a resume that landed on step 8 and then
        // revisited step 5 lost them.
        setAccountOptions((prev) => ({
          ...prev,
          bank,
          cashSale,
          director,
          discrepancy,
          expense,
          contacts,
        }));

        const md = data.mapping_defaults || {};
        const cd = data.contact_defaults || {};
        const labelFor = (list: { id: string; label: string }[], id: string | undefined) => {
          const found = id ? list.find((o) => o.id === id) : null;
          return found ? found.label : "";
        };
        let expenseCodesVal;
        if (data.default_all) {
          expenseCodesVal = { all: true, selected: {} };
        } else {
          const selMap: Record<string, boolean> = {};
          (data.selected_codes || []).forEach((c) => {
            selMap[c] = true;
          });
          expenseCodesVal = { all: false, selected: selMap };
        }
        // What the server holds for steps 6 and 7, for their drafts.
        serverSaved(6, {
          expenseCodes: expenseCodesVal,
          pcAccount: labelFor(bank, md.pettycash),
          depositAccount: labelFor(bank, md.deposit),
          // none saved yet: cash is added from the deposit bank until chosen (2026-12-21)
          additionAccount: labelFor(bank, md.addition || md.deposit),
          directorCode: labelFor(director, md.director),
          cashSalesCode: labelFor(cashSale, md.cash_sale),
          discrepancyCode: labelFor(discrepancy, md.discrepancy),
        });
        serverSaved(7, {
          directorContact: labelFor(contacts, cd.director),
          cashSaleContact: labelFor(contacts, cd.cash_sale),
          discrepancyContact: labelFor(contacts, cd.discrepancy),
        });
        setState((prev) => ({
          ...prev,
          pettyCash: {
            ...prev.pettyCash,
            expenseCodes: expenseCodesVal,
            pcAccount: prev.pettyCash.pcAccount || labelFor(bank, md.pettycash),
            depositAccount: prev.pettyCash.depositAccount || labelFor(bank, md.deposit),
            additionAccount:
              prev.pettyCash.additionAccount || labelFor(bank, md.addition || md.deposit),
            directorCode: prev.pettyCash.directorCode || labelFor(director, md.director),
            cashSalesCode: prev.pettyCash.cashSalesCode || labelFor(cashSale, md.cash_sale),
            discrepancyCode:
              prev.pettyCash.discrepancyCode || labelFor(discrepancy, md.discrepancy),
            directorContact: prev.pettyCash.directorContact || labelFor(contacts, cd.director),
            cashSaleContact: prev.pettyCash.cashSaleContact || labelFor(contacts, cd.cash_sale),
            discrepancyContact:
              prev.pettyCash.discrepancyContact || labelFor(contacts, cd.discrepancy),
          },
        }));
      })
      .catch((err) => {
        if (seq !== accountSeq.current) return;
        // Loud, and retried on the next visit: an empty step would post no codes at all.
        console.error("[onboarding] the account codes did not load", err);
        toast.error("I couldn't load your account codes. Mind refreshing the page?");
      });
    return () => {
      accountSeq.current++; // leaving the step: an answer still on its way is dropped
      // ...and the next visit starts unread, so its draft waits for the fresh read
      setStepLoads((l) => ({ ...l, accounts: false }));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast is stable; reload on step/entity/mode only
  }, [current, token, state.entity.id, setupMode]);

  const submitAccountCodes = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const p = state.pettyCash;
    const idFor = (list: { id: string; label: string }[], label: string) => {
      const found = label ? (list || []).find((o) => o.label === label) : null;
      return found ? found.id : "";
    };
    const mapping = {
      pettycash: idFor(accountOptions.bank, p.pcAccount),
      deposit: idFor(accountOptions.bank, p.depositAccount),
      // the Cash Addition Bank Account is hidden for now: cash is added from the deposit bank (2026-12-22)
      addition: idFor(accountOptions.bank, p.depositAccount),
      director: idFor(accountOptions.director, p.directorCode),
      cash_sale:
        accountingOf(state).usesSalesCash === false
          ? ""
          : idFor(accountOptions.cashSale, p.cashSalesCode),
      discrepancy: idFor(accountOptions.discrepancy, p.discrepancyCode),
    };
    // The Xero path (owner, 2026-11-11): X3 chose the expense accounts, so step 6 sends the mapping
    // alone and the API leaves the ticks as they are.
    const mappingOnly = accountingOf(state).mode === "xero";
    const allCodes = (accountOptions.expense || []).map((e) => e.code);
    const ec = p.expenseCodes || { all: true, selected: {} };
    const isAll = ec.all !== false;
    const sel = ec.selected || {};
    const selectedCodes = allCodes.filter((c) => (isAll ? sel[c] !== false : sel[c] === true));
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/account-codes`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(
          mappingOnly
            ? { entity_id: state.entity.id, mapping }
            : { entity_id: state.entity.id, expense_codes: selectedCodes, mapping },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save those account codes. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const submitContacts = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const p = state.pettyCash;
    const idFor = (label: string) => {
      const found = label ? (accountOptions.contacts || []).find((o) => o.label === label) : null;
      return found ? found.id : "";
    };
    // A company banking all its sales (step 4) has no cash-sale contact: none is sent.
    const contacts = {
      director: idFor(p.directorContact),
      ...(accountingOf(state).usesSalesCash === false
        ? {}
        : { cash_sale: idFor(p.cashSaleContact) }),
      discrepancy: idFor(p.discrepancyContact),
    };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/contacts`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, contacts }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save those contacts. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Create a brand-new Xero contact inline from the contacts step, so users
  // don't have to leave onboarding to add one. On success the returned
  // {id, label} is appended to accountOptions.contacts (no re-fetch needed) and
  // returned so the caller can select it in the relevant role dropdown.
  const createContact = async (name: string): Promise<ContactResult> => {
    const trimmed = (name || "").trim();
    if (!trimmed) return { ok: false, error: "Who should I put down as the contact?" };
    if (!token || !state.entity.id) {
      // Standalone / no Module 1 handoff: fake an option so the prototype works.
      const option = { id: `local-${trimmed}`, label: trimmed };
      setAccountOptions((prev) => ({ ...prev, contacts: [...(prev.contacts || []), option] }));
      return { ok: true, option };
    }
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/contacts/create`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, name: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 409 means Xero isn't connected yet — surface that so the step can
        // route the user back to the Xero step.
        return {
          ok: false,
          error: friendlyError(data, "I couldn't add those. Mind trying again?"),
          notConnected: res.status === 409 || data.connected === false,
        };
      }
      const option = { id: data.id, label: data.label || trimmed };
      setAccountOptions((prev) => ({ ...prev, contacts: [...(prev.contacts || []), option] }));
      return { ok: true, option };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const lastStepRef = useRef(current);
  // The page the side menu asked for, which wins over the default below.
  const chosenSubRef = useRef<PettySub | null>(null);
  useEffect(() => {
    const from = lastStepRef.current;
    lastStepRef.current = current;
    const chosen = chosenSubRef.current;
    chosenSubRef.current = null;
    if (current === 5 && from !== 5) setPettySub(chosen ?? (from > 5 ? "opening" : "sales"));
  }, [current]);

  // Petty Cash's Account Code for Minty on its own (2026-11-18): step 4's expense accounts, ticked as
  // the sheet set them (onboarding-api's /petty-cash-codes).
  // Read every time step 6 opens (2026-11-26), and again after "+ Add account" with the person's
  // unsaved ticks kept (keepTicks: only the list is refreshed).
  const pettySeq = useRef(0);
  type PettyCodes = { codes: { code: string; name: string }[]; selected_codes: string[] };
  const fetchPettyCodes = async (): Promise<PettyCodes> => {
    const res = await onboardingFetch(
      urlFor(
        `/api/onboarding/petty-cash-codes?entity_id=${encodeURIComponent(state.entity.id ?? "")}`,
      ),
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error(`petty cash codes answered ${res.status}`);
    return (await res.json()) as PettyCodes;
  };
  /** Use a read unless a newer read, or leaving the step, overtook it; keepTicks refreshes the
   * list only. True when it was used. */
  const applyPettyCodes = (seq: number, data: PettyCodes, keepTicks: boolean): boolean => {
    if (seq !== pettySeq.current) return false;
    setAccountOptions((prev) => ({ ...prev, petty: data.codes || [] }));
    if (keepTicks) return true;
    const selected: Record<string, boolean> = {};
    (data.selected_codes || []).forEach((c) => {
      selected[c] = true;
    });
    setStepLoads((l) => ({ ...l, petty: true }));
    serverSaved(6, { pettyCodes: { all: false, selected } });
    setState((prev) => ({
      ...prev,
      pettyCash: { ...prev.pettyCash, pettyCodes: { all: false, selected } },
    }));
    return true;
  };
  const pettyFailed = (seq: number, err: unknown) => {
    if (seq !== pettySeq.current) return;
    console.error("[onboarding] the petty cash account codes did not load", err);
    toast.error("I couldn't load your petty cash account codes. Mind refreshing the page?");
  };
  // After "+ Add account": the list again, the person's unsaved ticks kept.
  const reloadPettyCodes = async (): Promise<boolean> => {
    if (!token || !state.entity.id) return false;
    const seq = ++pettySeq.current;
    try {
      return applyPettyCodes(seq, await fetchPettyCodes(), true);
    } catch (err) {
      pettyFailed(seq, err);
      return false;
    }
  };
  useEffect(() => {
    if (current !== 6 || setupMode !== "minty") return;
    if (!token || !state.entity.id) return;
    const seq = ++pettySeq.current;
    fetchPettyCodes()
      .then((data) => applyPettyCodes(seq, data, false))
      .catch((err) => pettyFailed(seq, err));
    return () => {
      pettySeq.current++; // leaving the step: an answer still on its way is dropped
      // ...and the next visit starts unread, so its draft waits for the fresh read
      setStepLoads((l) => ({ ...l, petty: false }));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast is stable; reload on step/entity only
  }, [current, token, state.entity.id, setupMode]);

  const submitPettyCodes = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const all = (accountOptions.petty || []).map((e) => e.code);
    const pc = state.pettyCash.pettyCodes || { all: false, selected: {} };
    const sel = pc.selected || {};
    const selectedCodes = all.filter((c) =>
      pc.all !== false ? sel[c] !== false : sel[c] === true,
    );
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/petty-cash-codes`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, selected_codes: selectedCodes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save those account codes. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Read every time step 8 opens (2026-11-26), and again after "+ Add account" with the person's
  // unsaved ticks kept (keepTicks: only the list is refreshed).
  const billSeq = useRef(0);
  const fetchBillCodes = async (): Promise<BillCodesResponse> => {
    const res = await onboardingFetch(
      urlFor(`/api/onboarding/bill-codes?entity_id=${encodeURIComponent(state.entity.id ?? "")}`),
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) throw new Error(`bill codes answered ${res.status}`);
    return (await res.json()) as BillCodesResponse;
  };
  /** Use a read unless a newer read, or leaving the step, overtook it; keepTicks refreshes the
   * list only. Step 4's expense accounts (2026-11-11): Minty's own answer is "not connected" and is
   * still the list. True when it was used. */
  const applyBillCodes = (seq: number, data: BillCodesResponse, keepTicks: boolean): boolean => {
    if (seq !== billSeq.current || !data) return false;
    const bill = data.bill_codes || [];
    setAccountOptions((prev) => ({ ...prev, bill }));
    if (keepTicks) return true;
    let billCodesVal;
    if (data.default_all) {
      billCodesVal = { all: true, selected: {} };
    } else {
      const selMap: Record<string, boolean> = {};
      (data.selected_codes || []).forEach((c) => {
        selMap[c] = true;
      });
      billCodesVal = { all: false, selected: selMap };
    }
    setStepLoads((l) => ({ ...l, bills: true }));
    serverSaved(8, { billCodes: billCodesVal });
    setState((prev) => ({
      ...prev,
      bills: { ...prev.bills, billCodes: billCodesVal },
    }));
    return true;
  };
  const billFailed = (seq: number, err: unknown) => {
    if (seq !== billSeq.current) return;
    console.error("[onboarding] the payment account codes did not load", err);
    toast.error("I couldn't load your payment account codes. Mind refreshing the page?");
  };
  // After "+ Add account": the list again, the person's unsaved ticks kept.
  const reloadBillCodes = async (): Promise<boolean> => {
    if (!token || !state.entity.id) return false;
    const seq = ++billSeq.current;
    try {
      return applyBillCodes(seq, await fetchBillCodes(), true);
    } catch (err) {
      billFailed(seq, err);
      return false;
    }
  };
  useEffect(() => {
    if (current !== 8) return;
    if (!token || !state.entity.id) return;
    const seq = ++billSeq.current;
    fetchBillCodes()
      .then((data) => applyBillCodes(seq, data, false))
      .catch((err) => billFailed(seq, err));
    return () => {
      billSeq.current++; // leaving the step: an answer still on its way is dropped
      // ...and the next visit starts unread, so its draft waits for the fresh read
      setStepLoads((l) => ({ ...l, bills: false }));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast is stable; reload on step/entity only
  }, [current, token, state.entity.id]);

  const submitBills = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true };
    const allCodes = (accountOptions.bill || []).map((e) => e.code);
    const bc = state.bills.billCodes || { all: true, selected: {} };
    const isAll = bc.all !== false;
    const sel = bc.selected || {};
    const selectedCodes = allCodes.filter((c) => (isAll ? sel[c] !== false : sel[c] === true));
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/bill-codes`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          entity_id: state.entity.id,
          selected_codes: selectedCodes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't save those account codes. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const submitInvite = async ({
    email,
    role,
    first_name,
    last_name,
  }: InvitePayload): Promise<InviteResult> => {
    // Standalone prototype (no Module 1 handoff): keep the invite local-only.
    if (!token || !state.entity.id)
      return { ok: true, invitation: { email, role, first_name, last_name } };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/invite`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id, email, role, first_name, last_name }),
      });
      const data: Partial<InviteResponse> & ApiErrorBody = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't send that invitation. Mind trying again?"),
        };
      // The invitation row can be created even when the email itself fails to
      // go out (Brevo/SMTP error) — the backend signals that with
      // email_sent: false. Pass it through so the UI can warn instead of
      // showing a false "Invitation sent" success.
      //
      // Backends disagree on where email_sent lives: some put it at the top
      // level ({ email_sent, invitation }), others nest it inside the
      // invitation ({ invitation: { email_sent } }). Check both; only treat it
      // as a failure when an explicit `false` is present in either spot.
      const emailSentFlag = data.email_sent ?? (data.invitation && data.invitation.email_sent);
      return { ok: true, invitation: data.invitation, emailSent: emailSentFlag !== false };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const cancelInvite = async (invitationId: string): Promise<Result> => {
    if (!token || !invitationId) return { ok: true };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/invite/cancel`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ invitation_id: invitationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "I couldn't cancel that. Mind trying again?"),
        };
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  const resendInvite: StepProps["resendInvite"] = async (invitationId) => {
    if (!token || !invitationId) return { ok: true };
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/invite/resend`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ invitation_id: invitationId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = friendlyError(data, "I couldn't resend that. Mind trying again?");
        // The resend cooldown: say when it can go again rather than the API's sentence.
        if (res.status === 429 && typeof data.retry_after === "number")
          return { ok: false, error, retryAfter: data.retry_after };
        return { ok: false, error };
      }
      return {
        ok: true,
        invitation: data.invitation,
        resendCooldown: typeof data.resend_cooldown === "number" ? data.resend_cooldown : undefined,
      };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Step 3's pending invitations, read each time the step opens (StepInvite calls it), so an
  // invitation sent from Settings or in an earlier session shows too. It used to run on step 8 -
  // the old place of the Invite step - and so never ran.
  const loadInvites = async (): Promise<Result> => {
    if (!token || !state.entity.id) return { ok: true }; // the prototype keeps its list local
    try {
      const res = await onboardingFetch(
        urlFor(`/api/onboarding/invite?entity_id=${encodeURIComponent(state.entity.id)}`),
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(data.invitations))
        return {
          ok: false,
          error: friendlyError(data, "I couldn't load the pending invitations. Mind refreshing?"),
        };
      // The API's names win; a name typed this session is the fallback for rows the
      // backend stored without one.
      setState((prev) => ({
        ...prev,
        invites: inviteRows(data.invitations as Invitation[], prev.invites || []),
      }));
      return { ok: true };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  // Commits the deferred opening balance (when petty cash was the
  // selection), finalizes onboarding, then redirects to the entity list.
  // Bill-only users skip the opening-balance commit. Returns { ok, redirect }
  // so All Set can show errors / stay put.
  /* COMMIT ONBOARDING — WITHOUT LEAVING IT.
   *
   * This and `exitToEntityList` below were one `finishOnboarding` that committed and
   * navigated on the same click. They had to come apart: the All Set screen now states
   * the trial's real end date, and a trial that only starts as the payer leaves gives
   * that screen nothing true to print. So the commit runs when All Set is REACHED, and
   * leaving is just leaving.
   *
   * Returns the trial end for the screen to show (null when no module has a trial). A
   * failure — the opening balance, the company going live, or its trial start — resolves
   * `{ok: false}` and the screen offers Try again, which calls this again: every half is
   * idempotent (the opening draft is created or updated, finalize leaves a live company
   * live and skips modules already on a trial).
   */
  const completeOnboarding = async (): Promise<FinalizeResult | Result> => {
    if (!token || !state.entity.id) return { ok: true, trialEnd: null };
    const chosen = state.modules[0]; // 'pettyCash' | 'bills' | undefined
    if (chosen !== "bills") {
      const result = await submitOpeningBalance();
      if (!result?.ok) return result;
    }
    // Clears the mid-onboarding flag so the entity routes to its dashboard on the next
    // entity-list click instead of bouncing back here, and starts the module trials.
    try {
      const res = await onboardingFetch(urlFor(`/api/onboarding/finalize`), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entity_id: state.entity.id }),
      });
      const data = await res.json().catch(() => ({}));
      // Setup not finished for the chosen modules: say what, so All Set can link to it.
      if (res.status === 409 && Array.isArray(data.missing))
        return {
          ok: false,
          error: "A few things still need setting up first.",
          missing: data.missing,
        };
      if (!res.ok)
        return {
          ok: false,
          error: friendlyError(data, "This trial could not be started. Mind trying again?"),
        };
      // Onboarding done — drop this entity's saved session (and any bare draft). Only now:
      // after a failure, a reload must land back here and finish.
      try {
        window.localStorage.removeItem(sessionKey(state.entity.id));
        window.localStorage.removeItem(STORAGE_KEY);
        window.sessionStorage.removeItem(TAB_TOKEN_KEY);
        clearTabEntity();
      } catch {
        /* storage unavailable — nothing saved to drop */
      }
      // And every step's draft for this company (lib/stepDraft.ts).
      if (draftScope)
        for (const n of DRAFT_STEPS) removeDraft(draftKey(draftScope, STEP_DRAFT_FORM, String(n)));
      return { ok: true, trialEnd: data?.trial_end || null };
    } catch {
      return { ok: false, error: "I couldn't reach the server. Mind trying again?" };
    }
  };

  /** Leave the wizard. Commits nothing — `completeOnboarding` already did, on arrival. */
  const exitToEntityList = () => {
    window.location.href = urlFor(`/entity`);
  };

  // Save-and-exit from any step: best-effort save of the current step's data
  // (each submitX no-ops on empty/standalone), then leave to the entity-list
  // dashboard. localStorage already persists current+state, so re-entering
  // onboarding resumes the user where they left off. A failed save does NOT
  // block the exit — we save what's valid and go.
  const saveAndExit = async (submitFn?: SubmitFn) => {
    try {
      if (typeof submitFn === "function") {
        const result = await submitFn();
        // Saved: the step's draft goes. A failed save keeps it - it is all that is left.
        if (result?.ok) stepDraftClear.current?.();
      }
    } catch {
      /* best-effort — never block the exit on a save failure */
    }
    // Record the FE step the user is leaving from so a later resume can land
    // them right back here (see deriveResumeStep). Best-effort: a failure here
    // must never block the exit, and resume falls back to the derived step.
    if (token && state.entity.id) {
      try {
        await onboardingFetch(urlFor(`/api/onboarding/saved-step`), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ entity_id: state.entity.id, saved_step: current }),
        });
      } catch {
        /* best-effort — ignore and exit anyway */
      }
    }
    window.location.href = urlFor(`/entity`);
  };

  // Avatar initials — prefer the connected user, fall back to entity name.
  const profileInitials = (() => {
    if (user.first || user.last) {
      return ((user.first[0] || "") + (user.last[0] || "")).toUpperCase() || "DD";
    }
    const source = user.name || state.entity.name || "";
    const fromWords = source
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase();
    return fromWords || "DD";
  })();

  // The shared sidebar (components/ui/sidebarHost.ts) reads the wizard's token, company and person
  // from here. The company is the menu's only once onboarding is finished ("All Set"), so its
  // modules and Settings wait for step 9; the person is the signed-in user, never the company.
  const viewerName = user.name || `${user.first} ${user.last}`.trim();
  // `can_view_subscriptions` (@minty/shared v0.19): the person walking the wizard is the company's
  // creator, made its admin (onboarding-api's CREATOR_ROLE), so the menu offers Manage
  // subscriptions - admins, accountants and subscribers see it (owner, 2026-11-12).
  const viewer = useMemo(
    () =>
      viewerName
        ? { name: viewerName, initials: profileInitials, can_view_subscriptions: true }
        : null,
    [viewerName, profileInitials],
  );
  const menuModules = useMemo(
    () => ({
      pettyCash: state.modules.includes("pettyCash"),
      billing: state.modules.includes("bills"),
    }),
    [state.modules],
  );
  useEffect(() => {
    setSidebarSession({
      token,
      entityId: state.entity.id || "",
      entityName: state.entity.name || "",
      finished: current === 9,
      viewer,
    });
  }, [token, state.entity.id, state.entity.name, current, viewer]);
  useEffect(() => () => setSidebarSession(null), []);

  // The last content step (immediately before "All Set", step 9) shows a
  // "Complete" button instead of "Save & Next". Which step that is depends on
  // the selected modules: Bills (8) when bills is on, otherwise Others (7).
  const isLastContentStep = current === activeIds[activeIds.length - 2];

  // A save that succeeded is what the server now holds for the step: its draft compares with that
  // (and, clean again, removes itself).
  const savedAs = <R extends { ok: boolean }>(result: R, step: number, part: StepSlice): R => {
    if (result?.ok) serverSaved(step, part);
    return result;
  };
  const balanceTyped = String(state.pettyCash.openingBalance ?? "").trim() !== "";

  // Steps 6-8 read their values when they open; their drafts wait for those reads.
  const stepLoaded =
    current === 6
      ? setupMode === "minty"
        ? stepLoads.petty
        : stepLoads.accounts
      : current === 7
        ? stepLoads.accounts
        : current === 8
          ? stepLoads.bills
          : true;

  const stepProps: StepProps = {
    state,
    set,
    next,
    back,
    submitEntity: async () => savedAs(await submitEntity(), 1, draftSlice(1, state)),
    submitModule: async () => savedAs(await submitModule(), 2, { modules: state.modules }),
    modulePlans,
    token,
    connectXero,
    disconnectXero,
    xeroMismatch,
    clearXeroMismatch: () => setXeroMismatch(""),
    xeroChoose,
    clearXeroChoose: () => setXeroChoose(false),
    xeroConflict,
    clearXeroConflict: () => setXeroConflict(null),
    xeroCurrency,
    clearXeroCurrency: () => setXeroCurrency(null),
    releaseXeroConflict,
    submitSalesMethods: async () =>
      savedAs(await submitSalesMethods(), 5, {
        electronicMethods: state.pettyCash.electronicMethods,
        deliveryMethods: state.pettyCash.deliveryMethods,
      }),
    skipOpeningBalance,
    reloadPettyCodes,
    reloadBillCodes,
    // An empty balance is not sent (submitOpeningBalance), so nothing about it is saved.
    submitOpeningBalance: async () =>
      savedAs(
        await submitOpeningBalance(),
        5,
        balanceTyped
          ? {
              openingBalance: state.pettyCash.openingBalance,
              openingDate: state.pettyCash.openingDate,
            }
          : {},
      ),
    accountOptions,
    submitAccountCodes: async () => savedAs(await submitAccountCodes(), 6, draftSlice(6, state)),
    submitContacts: async () => savedAs(await submitContacts(), 7, draftSlice(7, state)),
    createContact,
    submitBills: async () => savedAs(await submitBills(), 8, draftSlice(8, state)),
    submitPettyCodes: async () =>
      savedAs(await submitPettyCodes(), 6, { pettyCodes: state.pettyCash.pettyCodes }),
    pettySub,
    setPettySub,
    submitInvite,
    cancelInvite,
    resendInvite,
    loadInvites,
    completeOnboarding,
    returnToStep,
    exitToEntityList,
    saveAndExit,
    discardStepDraft: () => stepDraftClear.current?.(),
    isLastContentStep,
  };

  if (launchRefused) {
    // The launch's code was used or ran out: say so, and go back to the company list for a new one.
    return (
      <main className="flex min-h-dvh items-center justify-center px-4">
        <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
          <p role="alert" className="text-sm text-text-primary">
            {launchRefused}
          </p>
          <a
            href={`${FLASK_BASE}/entity`}
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-action-primary px-5 text-sm font-semibold text-action-on-primary no-underline hover:bg-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus active:bg-action-primary-pressed"
          >
            Continue
          </a>
        </div>
      </main>
    );
  }

  return (
    <>
      <div className="topbar" data-screen-label="Top bar">
        <div className="topbar-inner">
          <div className="brand">
            <img className="brand-mark-img" src="/assets/minty-logo.png" alt="Minty" />
            <span>Minty</span>
          </div>
          <h1>Getting Started</h1>
          <div className="right pl-0.5 sm:pl-2">
            {/* The person's initials open My Profile in the sidebar, as the menu's name does. */}
            <ViewerBadge viewer={viewer} />
            {/* The shared sidebar: modules and Settings appear on "All Set" (sidebarHost.ts). */}
            <NavMenu modules={menuModules} viewer={viewer} />
          </div>
        </div>
      </div>

      <Stepper
        current={current}
        onClick={goto}
        maxReached={maxReached}
        displaySteps={displaySteps}
      />

      <main className="page" data-screen-label={`0${current} ${STEPS[current - 1].label}`}>
        {pettySteps.length > 1 && pettySteps.includes(current) && (
          <aside className="pc-side-menu" aria-label="Petty Cash sub-steps">
            <div className="pc-side-title">Petty Cash Settings</div>
            {pettyMenu.map((item, index) => {
              const num = String(index + 1);
              const here = pettyMenu.findIndex(
                (m) => m.id === current && (m.sub === undefined || m.sub === pettySub),
              );
              const active = index === here;
              // ticked: passed, or finished on an earlier visit (before the furthest step reached)
              const done =
                !active && (here >= 0 ? index < here || item.id < maxReached : current > item.id);
              // A sub-step is reachable once the user has been there. Forward
              // jumps to an incomplete step are still blocked inside goto(), so
              // clicking a not-yet-eligible item is a safe no-op; we disable it
              // here too so the cursor/affordance matches.
              // Forward to any step already reached (owner, 2026-11-18); Opening Balance from Sales
              // once the wizard has been past step 5 (Sales' own Save & Next saves the methods).
              const reachable =
                item.id < current ||
                (item.id > current && item.id <= maxReached) ||
                (item.id === current && (item.sub !== "opening" || maxReached > item.id));
              return (
                <button
                  key={item.id + (item.sub || "")}
                  type="button"
                  className={"pc-side-item" + (active ? " active" : "") + (done ? " done" : "")}
                  onClick={() => {
                    if (item.sub) {
                      setPettySub(item.sub);
                      if (item.id !== current) chosenSubRef.current = item.sub;
                    }
                    if (item.id !== current) goto(item.id);
                  }}
                  disabled={!reachable || active}
                  aria-current={active ? "step" : undefined}
                >
                  <span className="substep-circle">{done ? <Icon.CheckSm /> : num}</span>
                  <span className="substep-label">{item.label}</span>
                </button>
              );
            })}
          </aside>
        )}
        {isDraftStep(current) && (
          // One binding per step (keyed): leaving the step keeps what was typed under its own key.
          <StepDraftBinding
            key={current}
            step={current}
            scope={draftScope}
            ready={serverSlices !== null && stepLoaded}
            state={state}
            set={set}
            serverSlice={serverSlices?.[current] ?? null}
            clearRef={stepDraftClear}
          >
            {current === 1 && <StepCreateEntity {...stepProps} />}
            {current === 2 && <StepSelectModule {...stepProps} />}
            {current === 3 && <StepInvite {...stepProps} />}
            {current === 4 && <StepAccountingSetup {...stepProps} />}
            {current === 5 && <StepSalesSetting {...stepProps} />}
            {current === 6 &&
              (setupMode === "minty" ? (
                <StepPettyCodes {...stepProps} />
              ) : (
                <StepAccountCode {...stepProps} />
              ))}
            {current === 7 && <StepOthers {...stepProps} />}
            {current === 8 && <StepBills {...stepProps} />}
          </StepDraftBinding>
        )}
        {current === 9 && <StepAllSet {...stepProps} />}
      </main>

      {/* Not on All Set: finalize's refusal already lists "Connect Xero" there with its own
          way back to step 4, and this dialog over it hid that list (2026-10-13). */}
      {needsXeroPrompt &&
        current !== 9 &&
        mounted &&
        ReactDOM.createPortal(
          <div
            className="skip-modal-overlay"
            role="presentation"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1000,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 20,
              background: "var(--color-overlay-scrim)",
            }}
          >
            <div
              className="skip-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="xero-prompt-title"
              onClick={(e) => e.stopPropagation()}
              style={{
                background: "var(--color-surface-raised)",
                border: "1px solid var(--line)",
                borderRadius: "var(--radius)",
                boxShadow: "var(--shadow-modal)",
                padding: "26px 26px 22px",
                maxWidth: 440,
                width: "100%",
              }}
            >
              <p id="xero-prompt-title" className="skip-modal-lead">
                Connect to your accounting system first.
              </p>
              <p className="skip-modal-body" style={{ marginBottom: 32 }}>
                You’re not connected to Xero yet. Please go back to the “Connect to Accounting
                System” step and connect before continuing your setup.
              </p>
              <div
                className="skip-modal-actions"
                style={{ display: "flex", justifyContent: "center", gap: 10 }}
              >
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setNeedsXeroPrompt(false);
                    setMaxReached((m) => Math.max(m, 4));
                    setCurrent(4);
                  }}
                >
                  Go to Connect step
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
