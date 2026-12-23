// The wizard's step model: the step table, which steps the chosen modules make active, how
// far the saved data justifies resuming, and the empty state a new wizard starts from.
// Extracted verbatim from OnboardingApp -- no behaviour changed.
//
// THIS ORDERING IS THE FRONTEND'S, AND IT IS NOT THE BACKEND'S. `deriveResumeStep` exists
// precisely because the two differ: the backend derives `current_step` from
// modules -> Xero -> petty-cash -> bills/invite, while the flow here is
// 1 Basic, 2 Module, 3 Invite, 4 Accounting. Trusting the backend's index directly once sent
// users straight to "Connect to Accounting" past an incomplete step, so `current_step` and
// `max_reached` are used only to raise the ceiling on steps already unlocked.

import type { ModuleId } from "./api";
import type { AccountingForm, DisplayStep, ResumeDecision, SetupMode, WizardState } from "./types";
import { isEmail, phoneOk } from "./validation";

// Derive the frontend step id to land on from a backend /state payload. The
// backend's own `current_step` is derived from a different ordering (modules →
// Xero → petty-cash → bills/invite) than the FE flow (1 Basic, 2 Module,
// 3 Invite, 4 Accounting/Xero, …), so we recompute against the FE order here
// instead of trusting it as a raw index. We resume the user on the LAST step
// they saved — the page they were on when they clicked "Save and Next" / "Save
// and Exit" — rather than the step after it.
//
// Backend contract: resume on the persisted `savedStep` (the FE step id the
// user was on when they hit Save and Next / Save and Exit).
//
// If savedStep > 4 but the DB says Xero isn't connected, we still LAND the user
// on their saved step but flag `needsXero` — the caller shows a pop-up nudging
// them back to step 4 "Connect to Accounting", since that connection gates every
// later step. (We used to silently force step 4; now the user keeps their place
// and is told why they must reconnect first.)
//
// `savedStep` may be null (never persisted — e.g. a session that predates this
// field, or that never reached a Save). In that case we have no recorded
// position, so we fall back to deriving one from the payload's own data
// (entity / modules / invites / xero.connected), which only judges steps 1–4.
//
// Returns { step, needsXero }.
export function deriveResumeStep(s: WizardState, savedStep: unknown): ResumeDecision {
  // A company keeping its books in Minty on its own needs no Xero past step 4.
  const xeroConnected = !!(s.xero && s.xero.connected) || mintyOnItsOwn(s);
  const saved = Number(savedStep);

  // Honour the backend's recorded step when present and in range.
  if (Number.isFinite(saved) && saved >= 1 && saved <= 9) {
    // Deeper than the accounting step requires a live Xero connection. Without
    // it, keep the user on their saved step but flag that Xero is needed so the
    // caller can prompt them back to step 4.
    if (saved > 4 && !xeroConnected) return { step: saved, needsXero: true };
    return { step: saved, needsXero: false };
  }

  // No persisted step → derive from the data we do have (steps 1–4 only).
  // "Saved" per step. Invite (3) is optional, so isStepComplete always passes
  // it — but for resume we only count it as saved when invites were actually
  // added, otherwise saving at Module Selection would skip the user onto Invite.
  const isSaved = (id: number): boolean => {
    if (id === 3) return Array.isArray(s.invites) && s.invites.length > 0;
    return isStepComplete(id, s);
  };
  let lastSaved = 1; // Basic Info is always the entry point.
  for (const id of [1, 2, 3, 4]) {
    if (isSaved(id)) {
      lastSaved = id;
    } else if (id === 3) {
      // Invite is optional and skippable: an empty Invite doesn't end the flow,
      // so keep scanning — a later saved step (e.g. connected Xero) still wins.
      continue;
    } else {
      break; // a required step isn't saved → land on the last saved one.
    }
  }
  // The derived fallback only judges steps 1–4, so it can never land past the
  // Xero gate — no need to flag needsXero here.
  return { step: lastSaved, needsXero: false };
}

/** Step 4's answers, with an empty default for a session saved before they existed. */
export function accountingOf(s: Pick<WizardState, "accounting">): AccountingForm {
  return s.accounting || { mode: null, businessType: null, usesSalesCash: null };
}

/** The company keeps its books in Minty with no Xero (step 4.1, Xero optional): it skips the
 * Xero-only steps (account codes, contacts) and needs no connection past step 4. */
export function mintyOnItsOwn(s: Pick<WizardState, "accounting" | "xero">): boolean {
  return accountingOf(s).mode === "minty" && !(s.xero && s.xero.connected);
}

export const STEPS: ReadonlyArray<{ id: number; label: string }> = [
  { id: 1, label: "Basic Information" },
  { id: 2, label: "Select Module" },
  { id: 3, label: "User Invite" },
  { id: 4, label: "Accounting Setup" },
  { id: 5, label: "Sales Setting" },
  { id: 6, label: "Account Code Setting" },
  { id: 7, label: "Contact Setup" },
  { id: 8, label: "Payment Request Settings" },
  { id: 9, label: "All Set" },
];

// Petty Cash Settings' steps by how Minty keeps the books (owner, 2026-11-11). Minty on its own: step 5
// alone - the business type brought the daily-closing accounts, and there are no Xero contacts. Xero:
// Sales (5), Account Code (6: the five daily-closing accounts from Xero - step 4 has no daily-closing
// screen) and Contact Setup (7), as before step 4 asked how Minty works.
/** Step 5's lists and Petty Cash's (owner, 2026-11-11): one Non-cash list for a retail shop, a
 * service or a general business; Electronic and Delivery for Restaurant & Food and a company from
 * before the question. */
export function isNonCash(businessType: string | null | undefined): boolean {
  return businessType === "retail" || businessType === "service" || businessType === "general";
}

/** The sales accounts screen's three ticks (owner, 2026-11-17; Figma 464:73 row 1). Cash is the cash
 * answer. Unchosen, the business type picks: Restaurant & Food and no type take Electronic and
 * Delivery; a retail shop, a service or a general business Electronic (its Non-cash list) only. */
export function salesTicksOf(a: AccountingForm): {
  cash: boolean;
  electronic: boolean;
  delivery: boolean;
  chosen: boolean;
} {
  const electronic = a.sellsElectronic ?? null;
  const delivery = a.sellsDelivery ?? null;
  // "None of these" ("other"; null before minty-db v0.37), the question answered: only Sales - Cash
  // until chosen (owner, 2026-11-18). A company from before the questions (no answer) keeps both.
  const noneOfThese =
    (a.businessType === "other" || a.businessType === null) && a.usesSalesCash !== null;
  return {
    cash: a.usesSalesCash !== false,
    electronic: electronic ?? !noneOfThese,
    delivery: delivery ?? (!isNonCash(a.businessType) && !noneOfThese),
    chosen: electronic !== null && delivery !== null,
  };
}

export function pettyIds(mode: SetupMode | null): number[] {
  // Minty on its own: Sales and Opening Balance (5), then its Petty Cash codes (6, Account Code -
  // owner, 2026-11-18); a Xero company chose them in X3.
  if (mode === "minty") return [5, 6];
  return [5, 6, 7];
}

// Display-only structure: collapses Sales (5) + Account Code (6) + Others (7)
// into a single "Petty Cash Settings" segment with sub-items. Petty Cash and
// Bill segments only appear when their respective modules are selected on step 2.
// A company keeping its books in Minty on its own chose its accounts in step 4, and has no Xero
// contacts, so its Petty Cash Settings is step 5 alone.
export function getDisplaySteps(
  modules: readonly ModuleId[],
  mode: SetupMode | null = null,
): DisplayStep[] {
  const hasPetty = modules.includes("pettyCash");
  const hasBills = modules.includes("bills");
  const out: DisplayStep[] = [
    { label: "Basic Information", tiny: "Basic", ids: [1] },
    { label: "Select Module", tiny: "Module", ids: [2] },
    { label: "User Invite", tiny: "Invite", ids: [3] },
    { label: "Accounting Setup", tiny: "Accounting", ids: [4] },
  ];
  if (hasPetty) {
    out.push({
      label: "Petty Cash Settings",
      tiny: "Petty Cash",
      ids: pettyIds(mode),
    });
  }
  if (hasBills) {
    out.push({ label: "Payment Request Settings", tiny: "Payment", ids: [8] });
  }
  out.push({ label: "All Set", tiny: "All Set", ids: [9] });
  return out;
}

// Flat list of step ids that are part of the active flow given the selected modules.
export function getActiveStepIds(
  modules: readonly ModuleId[],
  mode: SetupMode | null = null,
): number[] {
  const hasPetty = modules.includes("pettyCash");
  const hasBills = modules.includes("bills");
  const ids = [1, 2, 3, 4];
  if (hasPetty) ids.push(...pettyIds(mode));
  if (hasBills) ids.push(8);
  ids.push(9);
  return ids;
}

export const initialState = (): WizardState => ({
  entity: {
    name: "",
    type: "Private Limited",
    industry: "Retail & E-commerce",
    // Empty, like the phone's code: the person chooses both (owner, 2026-10-19). Both are
    // required -- step 1 refuses Save & Next without them, and so does the API.
    country: "",
    currency: "",
    fyStart: "Jan",
    phone: "",
    phoneCountry: "",
    email: "",
  },
  modules: [],
  xero: { connected: false, org: "" },
  accounting: { mode: null, businessType: null, usesSalesCash: null },
  pettyCash: {
    float: 2000,
    claimLimit: 200,
    defaultAccount: "6420 · Office Supplies",
    requireReceipt: true,
    autoReplenish: false,
    notifyCustodian: true,
    electronicMethods: [],
    deliveryMethods: [],
    expenseCodes: { all: true, selected: {} },
    pcAccount: "",
    depositAccount: "",
    additionAccount: "",
    directorCode: "",
    cashSalesCode: "",
    discrepancyCode: "",
    directorContact: "",
    cashSaleContact: "",
    discrepancyContact: "",
    // Empty until step 5 fills it from the server's Hong Kong "today" -- the same day that
    // caps it -- never the browser's clock (StepSalesSetting).
    openingDate: "",
  },
  bills: {
    terms: "Net 30",
    threshold: 5000,
    flow: "Two-step",
    glAccount: "2100 · Accounts Payable",
    ocr: true,
    partial: true,
    dedupe: true,
  },
  invites: [],
});

// Validation rules for completion gate
/** A ticked Electronic / Delivery account needs at least one method (the user, 2026-12-11, as
 * Petty Cash Settings): said under its list after a refused Save & Next. The API's sentences
 * (minty-onboarding-api `NO_METHODS`, finishing's step 5 gaps). */
export const NO_METHODS = {
  electronic: "Add at least one payment method, or untick Sales - Electronic Payment.",
  delivery: "Add at least one delivery method, or untick Sales - Delivery.",
} as const;

/** The ticked Electronic / Delivery accounts whose list is still empty. */
export function missingSalesMethods(
  state: Pick<WizardState, "accounting" | "pettyCash">,
): ("electronic" | "delivery")[] {
  const ticks = salesTicksOf(accountingOf(state));
  const p = state.pettyCash;
  const out: ("electronic" | "delivery")[] = [];
  if (ticks.electronic && !(p?.electronicMethods || []).length) out.push("electronic");
  if (ticks.delivery && !(p?.deliveryMethods || []).length) out.push("delivery");
  return out;
}

export function isStepComplete(id: number, state: WizardState): boolean {
  switch (id) {
    case 1: {
      const e = state.entity;
      // Phone and email are optional — judged only when non-empty.
      const emailOk = e.email.trim() === "" || isEmail(e.email);
      // Country and currency are required (2026-10-19): a resume never counts a company
      // without them as past step 1. Any non-empty name, as the page and the API take it
      // (the owner, 2026-10-19 - a two-character rule here made "A" save and then stall).
      return e.name.trim().length > 0 && !!e.country && !!e.currency && phoneOk(e.phone) && emailOk;
    }
    case 2:
      return state.modules.length > 0;
    case 3:
      return true; // Invite is optional
    case 4:
      // Xero connected, or (Xero optional) Minty on its own with the business questions answered;
      // its accounts are chosen inside the step, and a missing one only warns.
      return (
        !!(state.xero && state.xero.connected) ||
        (mintyOnItsOwn(state) && accountingOf(state).usesSalesCash !== null)
      );
    case 5: {
      // Each ticked Electronic / Delivery account has a method (the user, 2026-12-11).
      if (missingSalesMethods(state).length) return false;
      // A balance typed, or "Skip for now" (owner, 2026-11-26: it stays not set, and the first
      // petty cash report asks for it).
      if (state.pettyCash?.openingSkipped) return true;
      const b = state.pettyCash && state.pettyCash.openingBalance;
      return b !== undefined && b !== null && String(b).trim() !== "";
    }
    case 6:
      return true;
    case 7:
      return true;
    case 8:
      return true;
    default:
      return false;
  }
}
