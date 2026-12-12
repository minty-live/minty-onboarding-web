// ONE SUBSCRIBER = ONE BILLING ACCOUNT (owner, 2026-12-12), `MULTI_BILLING_ACCOUNTS` off: the
// sheet shows the payer's oldest account and its cards only, and "Add New Card" adds a card TO
// that account - it never opens a second. A payer with none still opens their first.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  it("with an account, adds a card to it", async () => {
    const user = userEvent.setup();
    wallet({ accounts: [OLDEST, NEWER], methods: [A1, B1] });
    render(<BillingSheet token="t" entityId="e1" onClose={vi.fn()} onDone={vi.fn()} />);

    // Only the oldest account's card is listed.
    expect(await screen.findByText("ending in 1111")).toBeInTheDocument();
    expect(screen.queryByText("ending in 2222")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add New Card" }));

    expect(screen.getByRole("dialog", { name: "Add a card to Acme Ltd" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "New billing account" })).toBeNull();
  });

  it("with none, opens the first billing account", async () => {
    wallet({ accounts: [], methods: [] });
    render(<BillingSheet token="t" entityId="e1" onClose={vi.fn()} onDone={vi.fn()} />);

    expect(await screen.findByRole("dialog", { name: "New billing account" })).toBeInTheDocument();
  });
});
