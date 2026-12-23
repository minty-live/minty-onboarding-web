// ONE SUBSCRIBER = ONE BILLING ACCOUNT (owner, 2026-12-12), `MULTI_BILLING_ACCOUNTS` off: the
// sheet shows the payer's oldest account only, AND ONE DEFAULT CARD: the card it charges, READ
// ONLY ("Charged to", "Visa 1111") - cards are managed on minty-web's Billing page, so there is no
// "Change card" here (the user, 2026-12-14). A payer with none still opens their first ("Add
// card"), which becomes the default.

import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import BillingSheet from "@/components/BillingSheet";
import {
  MULTI_BILLING_ACCOUNTS,
  oneAccountOnly,
  type BillingAccount,
  type BillingAccountsResponse,
  type PaymentMethod,
} from "@/lib/billing";

const card = (id: string, last4: string): PaymentMethod => ({
  id,
  brand: "visa",
  brand_label: "Visa",
  last4,
  expiry: "04/2029",
  expired: false,
});
const A1 = card("pm_a1", "1111");
const B1 = card("pm_b1", "2222");
const LOOSE = card("pm_loose", "3333");
const OLDEST: BillingAccount = {
  id: "acc-a",
  billing_email: "ap@acme.test",
  billing_company: "Acme Ltd",
  default_id: A1.id,
  cards: [A1],
};
const NEWER: BillingAccount = {
  id: "acc-b",
  billing_email: null,
  billing_company: "Other Ltd",
  default_id: B1.id,
  cards: [B1],
};

describe("oneAccountOnly", () => {
  it("ships off", () => {
    expect(MULTI_BILLING_ACCOUNTS).toBe(false);
  });

  it("keeps the oldest account, its cards and loose ones - never another account's", () => {
    const data: BillingAccountsResponse = {
      accounts: [OLDEST, NEWER],
      methods: [A1, B1, LOOSE],
    };
    const shown = oneAccountOnly(data);
    expect(shown.accounts.map((a) => a.id)).toEqual(["acc-a"]);
    expect(shown.methods.map((m) => m.id)).toEqual(["pm_a1", "pm_loose"]);
  });

  it("leaves one account, or none, as it is", () => {
    const one = { accounts: [OLDEST], methods: [A1, LOOSE] };
    expect(oneAccountOnly(one)).toBe(one);
  });
});

describe("the sheet's Add New Card", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => vi.stubGlobal("fetch", fetchMock));
  afterEach(() => vi.unstubAllGlobals());

  function wallet(data: BillingAccountsResponse) {
    fetchMock.mockImplementation(async (input) => {
      if (String(input).includes("/billing/accounts")) {
        return new Response(JSON.stringify(data), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // The setup intent: held, so the form stays on "Opening the card form…".
      return new Promise<Response>(() => {});
    });
  }

  it("with an account: its card, read only, Charged to - and no Change card", async () => {
    wallet({ accounts: [OLDEST, NEWER], methods: [A1, B1] });
    render(
      <BillingSheet
        token="t"
        entityId="e1"
        moduleLabel="Petty Cash"
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    const sheet = await screen.findByRole("dialog", { name: "Payment method" });
    expect(await screen.findByText(`${A1.brand_label} 1111`)).toBeInTheDocument();
    expect(screen.getByText("Charged to")).toBeInTheDocument();
    // The card only - not the account's name.
    expect(screen.queryByText("Acme Ltd")).toBeNull();
    // Nothing to choose: no other card, no radio.
    expect(screen.queryByText(/2222/)).toBeNull();
    expect(sheet.querySelector('input[type="radio"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();

    // Display only: no Change card, no Add card while a card exists.
    expect(screen.queryByRole("button", { name: /Change card|Add card|Add New Card/ })).toBeNull();
  });

  it("with an account whose card expired: Confirm shut, and no Change card here", async () => {
    const expired = { ...A1, expired: true };
    wallet({ accounts: [OLDEST], methods: [expired] });
    render(
      <BillingSheet
        token="t"
        entityId="e1"
        moduleLabel="Petty Cash"
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    expect(await screen.findByText("Expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Change card|Add card/ })).toBeNull();
  });

  it("with none: Add card opens the first billing account", async () => {
    wallet({ accounts: [], methods: [] });
    render(
      <BillingSheet
        token="t"
        entityId="e1"
        moduleLabel="Petty Cash"
        onClose={vi.fn()}
        onDone={vi.fn()}
      />,
    );

    expect(await screen.findByRole("dialog", { name: "Add card" })).toBeInTheDocument();
  });
});
