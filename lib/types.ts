// The wizard's own vocabulary: the state it holds, and the props it hands each step.
//
// Nothing in this repo declared a `type` or `interface` before this file. The shapes
// below were recovered from `initialState()` in lib/wizardSteps, the `stepProps` bag in
// OnboardingApp, and every step's destructuring pattern in OnboardingSteps.
//
// THREE FIELDS ARE PHANTOMS, AND THEY ARE TYPED HONESTLY
//
// `entity.id`, `pettyCash.openingBalance` and `bills.billCodes` are read all over the
// wizard and are ABSENT from `initialState()` -- they are filled in later, by the
// create call, the Sales step and the bill-codes fetch respectively. They are `?` here
// rather than defaulted, because the completion gate for step 5 keys on
// `openingBalance` being unset (lib/__tests__/wizardSteps.test.ts pins that), and
// giving it a default would change which step a fresh wizard can pass. Every `!`
// added at a read site to silence the compiler is a place the code assumes something
// the state does not guarantee -- prefer a guard.

import type {
  AccountOption,
  CodeOption,
  ContactResult,
  EntityResult,
  FinalizeResult,
  Invitation,
  InvitePayload,
  InviteResult,
  ModuleId,
  PlanCatalog,
  Result,
} from "./api";

//  ── Wizard state ────────────────────────────────────────────────────

export type EntityForm = {
  /** Set by the create call. Absent until then -- see the module header. */
  id?: string;
  name: string;
  type: string;
  industry: string;
  /** Display name until the country/currency registries resolve, then an id. */
  country: string;
  currency: string;
  /** True while Xero is linked (GET /state's `entity.currency_locked`, 2026-11-24): Step 1
   * shows the currency as fixed, and the API refuses a change. */
  currencyLocked?: boolean;
  fyStart: string;
  /** `+<code> <national as typed>` ("+852 9123 4567"); see lib/validation's phone rules. */
  phone: string;
  /** The Phone Number picker's country when the user chose it; "" = it follows `country`. */
  phoneCountry: string;
  email: string;
};

/**
 * Which codes are on, as a tri-state pretending to be a map.
 *
 *     { all: true,  selected: {} }            everything
 *     { all: true,  selected: { x: false } }  everything EXCEPT x
 *     { all: false, selected: { x: true } }   only x
 *
 * `selected` means the opposite thing depending on `all`; a code absent from it is ON
 * under all:true and OFF under all:false. components/steps/pettyCashFields owns the
 * reading and writing of this; nothing else should interpret it.
 */
/** Step 5's two pages (owner, 2026-11-18): Sales, then Opening Balance. */
export type PettySub = "sales" | "opening";

export type CodeSelection = {
  all: boolean;
  selected: Record<string, boolean>;
};

export type PettyCashForm = {
  float: number;
  claimLimit: number;
  defaultAccount: string;
  requireReceipt: boolean;
  autoReplenish: boolean;
  notifyCustodian: boolean;
  electronicMethods: string[];
  deliveryMethods: string[];
  expenseCodes: CodeSelection;
  /** Petty Cash Settings' Account Code for Minty on its own (2026-11-18): the ticked codes. */
  pettyCodes?: CodeSelection;
  /** The five account mappings and three contacts hold LABELS, resolved to ids on save. */
  pcAccount: string;
  depositAccount: string;
  /** The bank a company cash addition comes from (2026-12-21): may be the deposit bank. Optional
   * so a draft saved before it reads as empty, then the deposit bank's choice. */
  additionAccount?: string;
  directorCode: string;
  cashSalesCode: string;
  discrepancyCode: string;
  directorContact: string;
  cashSaleContact: string;
  discrepancyContact: string;
  /** `YYYY-MM-DD` in the user's own timezone. */
  openingDate: string;
  /**
   * The starting cash in the drawer, as the user typed it. Absent until the Sales step
   * -- step 5 is incomplete while it is. Kept as a string so the input round-trips;
   * normalised to 2dp only in the request body.
   */
  openingBalance?: string | number;
  /** "Skip for now" was pressed (owner, 2026-11-26): the balance stays not set, step 5 is done. */
  openingSkipped?: boolean;
};

export type BillsForm = {
  terms: string;
  threshold: number;
  flow: string;
  glAccount: string;
  ocr: boolean;
  partial: boolean;
  dedupe: boolean;
  /** Filled by the bill-codes fetch on step 8. Absent before. */
  billCodes?: CodeSelection;
};

export type XeroForm = {
  connected: boolean;
  org: string;
  /** Display date ("12 JUN 2026"), set on connect. Absent until then. */
  lastConnected?: string;
};

/**
 * The company already holding the Xero organisation this company's connect was refused for
 * ("one org = one company"), as the redirect back from Flask reports it. `canMove` is whether
 * this person may free it there - `POST /api/onboarding/xero/release` checks it again.
 *
 * `name` can be 'unknown': Flask names the company when it can, and the copy stays generic
 * when it cannot. `entityId` empty means there is nothing to offer, only a message.
 */
export type XeroConflict = {
  name: string;
  entityId: string;
  canMove: boolean;
};

/** `xero=currency` (2026-11-24): the organisation's currency isn't the company's, so nothing was
 * connected. ISO codes, and the organisation's name ("" when Xero gave none). */
export type XeroCurrency = {
  org: string;
  xeroCurrency: string;
  expected: string;
};

/**
 * An invitation as the wizard's own list holds it -- `first` / `last`, not the API's
 * `first_name` / `last_name`.
 *
 * KNOWN GAP, deliberately not fixed in the typing pass: on a cold resume the raw API
 * rows are written into `invites` unconverted (OnboardingApp `resumeFromServer`), so
 * `first` and `last` are absent and the invite cards show an email with no name until
 * the list is re-fetched. Both name fields are optional here because that is the truth.
 */
export type InviteRow = {
  id?: string;
  email: string;
  role: string;
  first?: string;
  last?: string;
  /** From the API: when the link stops working, and whether it already has. */
  expiresAt?: string | null;
  expired?: boolean;
};

/** Everything the wizard remembers. `initialState()` in lib/wizardSteps builds it. */
/** Step 4's answers (Accounting Setup, Xero optional): how Minty keeps the books, and the two
 * business questions. `null` until answered. */
export type SetupMode = "minty" | "xero";
/** Required, asked before the way of working (2026-12-21); "other" = "None of these" (minty-db v0.37). */
export type BusinessType = "fnb" | "retail" | "service" | "general" | "other";
export type AccountingForm = {
  mode: SetupMode | null;
  /** `null` until chosen; "other" is "None of these". */
  businessType: BusinessType | null;
  usesSalesCash: boolean | null;
  /** The sales accounts screen (owner, 2026-11-17): Sales - Electronic Payment and Sales - Delivery
   * ticked or not; `null` until chosen, when the business type picks (`salesTicksOf`). Sales - Cash
   * is `usesSalesCash`. Absent in a session saved before the screen. */
  sellsElectronic?: boolean | null;
  sellsDelivery?: boolean | null;
};

export type WizardState = {
  entity: EntityForm;
  modules: ModuleId[];
  xero: XeroForm;
  /** Absent in a session saved before Accounting Setup existed; read through `accountingOf`. */
  accounting?: AccountingForm;
  pettyCash: PettyCashForm;
  bills: BillsForm;
  invites: InviteRow[];
};

/** Frontend step ids. 9 is "All Set", which has no gate of its own. */
export type StepId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** One tile in the stepper. A group (Petty Cash = 5,6,7) is one tile with several ids. */
export type DisplayStep = {
  label: string;
  tiny: string;
  ids: number[];
};

/** Where a resume lands, and whether it landed past the Xero gate without Xero. */
export type ResumeDecision = {
  step: number;
  needsXero: boolean;
};

/** The six parallel option lists from /account-codes and /bill-codes. */
export type AccountOptions = {
  bank: AccountOption[];
  cashSale: AccountOption[];
  director: AccountOption[];
  discrepancy: AccountOption[];
  expense: CodeOption[];
  contacts: AccountOption[];
  bill: CodeOption[];
  /** Step 4's expense accounts for Petty Cash's Account Code (Minty on its own, 2026-11-18). */
  petty?: CodeOption[];
};

/** The signed-in user, as the top bar shows it. */
export type WizardUser = {
  first: string;
  last: string;
  name: string;
};

//  ── Step props ──────────────────────────────────────────────────────

/**
 * Merge a patch into the wizard state. The functional form receives the LATEST state,
 * for writers that fire from an effect and must not replay the render they closed over
 * -- the cold resume can land between that render and the effect.
 */
export type SetState = (
  patch: Partial<WizardState> | ((prev: WizardState) => Partial<WizardState>),
) => void;

/** A step's own save, handed to Save & Exit so it can persist before leaving. */
export type SubmitFn = () => Promise<Result | EntityResult | null | undefined>;

/**
 * The bag OnboardingApp builds once and spreads into every step.
 *
 * No step takes more than ten of these. Each step declares `Pick<StepProps, ...>` for
 * the ones it reads, and the spread still type-checks because excess-property checks
 * do not apply to spreads -- which is exactly why the bag can stay one object.
 */
export type StepProps = {
  state: WizardState;
  set: SetState;
  next: () => void;
  back: () => void;
  token: string;
  isLastContentStep: boolean;
  modulePlans: PlanCatalog | null;
  accountOptions: AccountOptions;

  submitEntity: () => Promise<EntityResult>;
  submitModule: () => Promise<Result>;
  submitSalesMethods: () => Promise<Result>;
  submitOpeningBalance: () => Promise<Result>;
  /** Step 5's "Skip for now": the balance stays not set; the first petty cash report asks for it. */
  skipOpeningBalance: () => Promise<Result>;
  submitAccountCodes: () => Promise<Result>;
  submitContacts: () => Promise<Result>;
  createContact: (name: string) => Promise<ContactResult>;
  submitBills: () => Promise<Result>;
  submitPettyCodes: () => Promise<Result>;
  /** Step 5's page (Sales or Opening Balance), held by the wizard for its side menu. */
  pettySub: PettySub;
  setPettySub: (sub: PettySub) => void;
  submitInvite: (invite: InvitePayload) => Promise<InviteResult>;
  cancelInvite: (invitationId: string) => Promise<Result>;
  /** Send a pending invitation again (fresh link and expiry). `retryAfter` (seconds) is set
   * when the resend cooldown refused it; `resendCooldown` is the wait after a resend that went. */
  resendInvite: (
    invitationId: string,
  ) => Promise<
    | Result<{ invitation?: Invitation; resendCooldown?: number }>
    | { ok: false; error: string; retryAfter: number }
  >;
  /** Step 3's pending invitations from the server (GET /invite), read each time the step opens:
   * an invitation sent from Settings or an earlier session shows too. */
  loadInvites: () => Promise<Result>;
  completeOnboarding: () => Promise<FinalizeResult | Result>;
  /** From All Set back to a step finalize said is unfinished (the stepper is locked there). */
  returnToStep: (id: number) => void;

  connectXero: () => void;
  disconnectXero: () => Promise<Result>;
  /** Non-empty when Xero came back connected to a different org than expected. */
  xeroMismatch: string;
  clearXeroMismatch: () => void;
  /** Flask's `xero=choose`: nothing connected, the login sees several unclaimed orgs. */
  xeroChoose: boolean;
  clearXeroChoose: () => void;
  /** Set when the Xero org the person picked is already connected to another entity. */
  xeroConflict: XeroConflict | null;
  clearXeroConflict: () => void;
  /** Set when the Xero organisation's currency isn't the company's (`xero=currency`). */
  xeroCurrency: XeroCurrency | null;
  clearXeroCurrency: () => void;
  /**
   * Free the organisation on the company holding it, then go back through Xero for this one -
   * the move the conflict dialog offers. Resolves only on a failure; on success the browser
   * has already left for Xero.
   */
  releaseXeroConflict: () => Promise<Result>;

  exitToEntityList: () => void;
  saveAndExit: (submitFn?: SubmitFn) => Promise<void>;
  /** Read the step's account-code list again, keeping the person's unsaved ticks (after "+ Add
   * account", 2026-11-26). Resolves false when the read failed (it said so) or was overtaken. */
  reloadPettyCodes: () => Promise<boolean>;
  reloadBillCodes: () => Promise<boolean>;
  /** Drop the open step's auto-saved draft (step 1's "Cancel without saving"). */
  discardStepDraft: () => void;
};
