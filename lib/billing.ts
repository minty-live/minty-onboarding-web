import type { ApiErrorBody } from "./api";
import { urlFor } from "./apiRoutes";
import { errorCopy, HOUSE_FALLBACK } from "./errorCopy";
import { onboardingFetch } from "@/lib/onboardingFetch";

/**
 * The payer's saved cards, and consent to bill an entity — the wire half of the billing sheet.
 *
 * These hit `/api/onboarding/billing/*` on minty-onboarding-api, which proxies them to
 * minty-subscription-api, where they are thin mirrors of the payer portal's
 * `/api/me/billing/payment-methods*`. Same service code underneath; the browser only ever
 * talks to the onboarding API (one base URL), and the subscription API's CORS does not
 * admit this origin. Do not "simplify" this to the /api/me routes.
 *
 * Every call carries the onboarding JWT the wizard already holds. There is no cookie
 * involved, so no `credentials: 'include'`.
 *
 * THREE WRAPPERS WERE REMOVED RATHER THAN LEFT UNUSED, and the routes behind all three are
 * still live if any is wanted back:
 *
 *   - `fetchPaymentMethods` — `/billing/payment-methods`. Superseded by
 *     `fetchBillingAccounts`, which returns the same flat wallet plus the accounts, so the
 *     picker can name the company a card invoices without a second round trip.
 *   - `createBillingAccount` — `POST /billing/accounts`. Opens a second account on a card
 *     the payer already holds. Nothing in onboarding does that: `confirmCardSetup` opens
 *     the account in the same request that saves the card.
 *   - `setDefaultPaymentMethod` — `/billing/payment-methods/default`. Deliberately
 *     unreachable: promoting a card is the payer portal's job, and this sheet names the
 *     card it wants on `authorizeBilling` instead, which moves one company rather than all
 *     of them.
 */

// Routed through `urlFor`, not pinned to Flask: these paths are in the onboarding
// service's table now. It answers them as proxies -- it holds no Stripe credentials
// and forwards the caller's own token -- so the card flow is unchanged, and the
// wizard talks to one base URL instead of two.

//  ── Shapes ──────────────────────────────────────────────────────────

/** A saved card as Minty describes it for display. Fields past `id` are presentational. */
export type PaymentMethod = {
  id: string;
  brand?: string;
  brand_label?: string;
  last4?: string;
  expiry?: string;
  expired?: boolean;
  expires_soon?: boolean;
  wallet_label?: string;
  label?: string;
  /** Card art, when Minty has one for the brand. */
  art?: string;
  png?: string;
};

/**
 * The card the billing sheet opens on: the one this company is billed to, else the account
 * default, else the first - never an expired card (owner, 2026-12-03: it could only decline,
 * and the API refuses it 409). "" when no card can be chosen; Confirm then waits for a new one.
 * A nominated card since detached at Stripe is simply absent from `methods`.
 */
export function firstChoosableCard(
  methods: PaymentMethod[],
  nominatedId: string | null | undefined,
  defaultId: string | null | undefined,
): string {
  const choosable = methods.filter((m) => !m.expired);
  const has = (id: string | null | undefined) => Boolean(id) && choosable.some((m) => m.id === id);
  if (has(nominatedId)) return nominatedId as string;
  if (has(defaultId)) return defaultId as string;
  return choosable[0]?.id ?? "";
}

export type BillingStatus = {
  has_payment_method: boolean;
  has_billing_consent: boolean;
  /** THIS ENTITY'S nominated card, or null -- not the payer's default. */
  card: PaymentMethod | null;
};

export type CardSetup = {
  client_secret: string;
  publishable_key: string;
  setup_intent: string;
  /** The address form's countries (ISO alpha-2): only where Minty is offered, in display order.
   *  Absent from an API older than 2026-12-09, when Stripe's whole list is shown. */
  countries?: string[];
};

export type BillingAccount = {
  id: string;
  billing_email: string | null;
  billing_company: string | null;
  /** The card this account charges. */
  default_id: string | null;
  cards: PaymentMethod[];
};

export type BillingAccountsResponse = {
  accounts: BillingAccount[];
  methods: PaymentMethod[];
  /** The payer's default card across the whole wallet -- a suggestion, not this entity's nomination. */
  default_id?: string | null;
};

/** Which billing account a confirmed card goes on. Every field optional -- see confirmCardSetup. */
export type BillingAccountChoice = {
  billingGroupId?: string | null;
  email?: string | null;
  company?: string | null;
};

/**
 * ONE SUBSCRIBER = ONE BILLING ACCOUNT (owner, 2026-12-12). The API still holds several accounts
 * per payer, kept for later; while this is false the sheet shows the payer's OLDEST account only
 * (`oneAccountOnly` - a payer who opened several before the rule sees the first and its cards),
 * and "Add New Card" puts the card on that account rather than opening another. A payer with
 * none still opens their first. minty-web's `lib/billingAccountRule.ts` and
 * minty-subscription-api's `store.MULTI_BILLING_ACCOUNTS` hold the same rule.
 */
export const MULTI_BILLING_ACCOUNTS = false;

/** The wallet as the sheet may show it: everything, or the oldest account and the cards a
 *  company could be put on without landing on another account (its own, and loose ones). */
export function oneAccountOnly(data: BillingAccountsResponse): BillingAccountsResponse {
  const accounts = data.accounts || [];
  if (MULTI_BILLING_ACCOUNTS || accounts.length <= 1) return data;
  const [oldest, ...others] = accounts; // the API lists them oldest first
  const own = new Set((oldest.cards || []).map((c) => c.id));
  const elsewhere = new Set(others.flatMap((a) => (a.cards || []).map((c) => c.id)));
  return {
    ...data,
    accounts: [oldest],
    methods: (data.methods || []).filter((m) => own.has(m.id) || !elsewhere.has(m.id)),
  };
}

//  ── Calls ───────────────────────────────────────────────────────────

/** An error whose `message` is safe to show the payer as written. */
export class BillingError extends Error {
  /** HTTP status, or 0 when the server was never reached. */
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "BillingError";
    this.status = status;
  }
}

type CallOptions = { method?: string; body?: Record<string, unknown> };

async function call<T>(
  token: string | null | undefined,
  path: string,
  { method = "GET", body }: CallOptions = {},
): Promise<T> {
  if (!token) throw new BillingError("Your session expired. Sign in again to keep going.", 401);

  let res: Response;
  try {
    res = await onboardingFetch(urlFor(path), {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new BillingError("I couldn't reach the server. Mind trying again?", 0);
  }

  const data = (await res.json().catch(() => ({}))) as T & ApiErrorBody;
  if (!res.ok) {
    // The status used to be shown so a CORS/proxy failure could be told apart
    // from a real server reason. That distinction is for the log, not the payer.
    console.warn("billing call failed", path, res.status);
    throw new BillingError(errorCopy(data.error, HOUSE_FALLBACK), res.status);
  }
  return data;
}

/**
 * `{has_payment_method, has_billing_consent, card}` for one entity.
 *
 * The first two are independent and only the second decides anything here: a card belongs
 * to the payer and is shared across every entity they pay for, while consent is per
 * (entity, payer) and is what makes this entity's trial convert instead of lapse.
 *
 * `card` is THIS ENTITY'S nominated card or null — not the payer's default. Anything
 * printing "we will bill you on this" must use it, and must still check
 * `has_billing_consent` before printing anything at all: a nomination without consent is
 * a card the payer has not agreed to be billed on.
 */
export function fetchBillingStatus(
  token: string | null | undefined,
  entityId: string,
): Promise<BillingStatus> {
  return call<BillingStatus>(
    token,
    `/api/onboarding/payment-method?entity_id=${encodeURIComponent(entityId)}`,
  );
}

/**
 * `{client_secret, publishable_key, setup_intent}` for mounting Stripe Elements.
 *
 * Names the company (`entityId`): onboarding-api lets only its subscriber - the person who started
 * the setup - reach Stripe (known gap 2026-12-08: an invitee was walked through the card step).
 */
export function startCardSetup(
  token: string | null | undefined,
  entityId: string,
): Promise<CardSetup> {
  return call<CardSetup>(token, "/api/onboarding/billing/payment-methods/setup-intent", {
    method: "POST",
    body: { entity_id: entityId },
  });
}

/**
 * Tell Minty about the card the browser just confirmed. Returns the fresh list.
 *
 * Not optional and not cosmetic: for a payer's first card this is the call that creates
 * the Stripe customer and attaches the method. Skipped, the card is saved to nothing.
 */
export function confirmCardSetup(
  token: string | null | undefined,
  entityId: string,
  setupIntent: string,
  makeDefault: boolean,
  account?: BillingAccountChoice | null,
): Promise<BillingAccountsResponse> {
  return call<BillingAccountsResponse>(token, "/api/onboarding/billing/payment-methods/confirm", {
    method: "POST",
    body: {
      entity_id: entityId, // only the company's subscriber gets past onboarding-api (see startCardSetup)
      setup_intent: setupIntent,
      make_default: !!makeDefault,
      // The billing account is REQUIRED: a card is only ever saved onto one. `billingGroupId`
      // puts the card on an account the payer already has; an email AND a company without one
      // OPEN an account named that way, which is the "New billing account" form's whole job.
      // Passing neither is refused (422 "Choose a billing account for this card.").
      //
      // PASS THE ID BACK ON A RETRY. Two accounts on one card are legal, so Minty cannot
      // tell a retried request from a deliberate second account — naming the one you got
      // is what makes this call safe to repeat.
      ...(account?.billingGroupId ? { billing_group_id: account.billingGroupId } : {}),
      ...(account?.email != null ? { billing_email: account.email } : {}),
      ...(account?.company != null ? { billing_company: account.company } : {}),
    },
  });
}

/**
 * `{accounts: [{id, billing_email, billing_company, default_id, cards[]}], methods[]}`.
 *
 * A billing account is a name, the cards on it, and the one card it charges. The picker
 * chooses between ACCOUNTS rather than between loose cards: "the payer's cards" and "the
 * cards on this account" are different questions, and the dialog asks both. This replaced
 * the flat `fetchPaymentMethods` wrapper, which is why that one is gone (see the header).
 */
export function fetchBillingAccounts(
  token: string | null | undefined,
): Promise<BillingAccountsResponse> {
  return call<BillingAccountsResponse>(token, "/api/onboarding/billing/accounts").then(
    oneAccountOnly,
  );
}

/**
 * Record consent to bill this entity. Charges nothing, now or at any point in the trial.
 *
 * What it changes is the END of the trial: the trial-end job converts to paid only when
 * the payer has both a card and this consent, and lets the trial lapse otherwise.
 *
 * `paymentMethod` NAMES THE CARD THIS ENTITY GOES ON, and is what lets the sheet stop
 * setting the account default to get the same result. Minty nominates it before recording
 * the consent, so consent is never written against a card the payer was not shown.
 * Omitted, Minty falls back to the payer's default — the old behaviour, kept as a backstop.
 */
export function authorizeBilling(
  token: string | null | undefined,
  entityId: string,
  paymentMethod?: string | null,
): Promise<Record<string, unknown>> {
  return call<Record<string, unknown>>(token, "/api/onboarding/billing/authorize", {
    method: "POST",
    body: paymentMethod
      ? { entity_id: entityId, payment_method: paymentMethod }
      : { entity_id: entityId },
  });
}

/**
 * Step 2's Remove on the card (the user, 2026-12-21): takes this entity off the card, undoing
 * `authorizeBilling` - the trial then lapses at its end instead of continuing. The card and its
 * billing account stay (other entities may be on them). Only the subscriber; idempotent.
 */
export function withdrawBilling(
  token: string | null | undefined,
  entityId: string,
): Promise<Record<string, unknown>> {
  return call<Record<string, unknown>>(token, "/api/onboarding/billing/withdraw", {
    method: "POST",
    body: { entity_id: entityId },
  });
}
