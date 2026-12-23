// 01-J says the MODULE IS ACTIVATED (the user, 2026-12-22): saving a card here also authorises
// billing, which makes the picked module continue after its free trial. The dialog is titled
// "<Module> Activated", and the existing-card route (Charged to + Confirm) shows it too, where it
// used to close with nothing said.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import BillingSheet, { ModuleActivated } from "@/components/BillingSheet";
import type { BillingAccount, BillingAccountsResponse, PaymentMethod } from "@/lib/billing";

const VISA: PaymentMethod = {
  id: "pm_a1",
  brand: "visa",
  brand_label: "Visa",
  last4: "4242",
  expiry: "04/2029",
  expired: false,
};
const ACCOUNT: BillingAccount = {
  id: "acc-a",
  billing_email: "ap@acme.test",
  billing_company: "Acme Ltd",
  default_id: VISA.id,
  cards: [VISA],
};

describe("ModuleActivated", () => {
  it("names the module as activated, the default card, and that nothing is charged today", () => {
    const onDone = vi.fn();
    render(<ModuleActivated card={VISA} isDefault moduleLabel="SuperMinty" onDone={onDone} />);

    const title = screen.getByText("SuperMinty", { selector: ".billing-done-title" });
    expect(title).toHaveTextContent(/^SuperMinty\s*Activated$/);
    expect(screen.getByText(/is your default payment method\.$/)).toHaveTextContent(
      "Visa 4242 is your default payment method.",
    );
    expect(
      screen.getByText("SuperMinty continues after your free trial; nothing is charged today."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/New Card added/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("says nothing about the default when the card is not the default", () => {
    render(
      <ModuleActivated card={VISA} isDefault={false} moduleLabel="Petty Cash" onDone={vi.fn()} />,
    );
    expect(screen.queryByText(/default payment method/)).toBeNull();
    expect(
      screen.getByText("Petty Cash continues after your free trial; nothing is charged today."),
    ).toBeInTheDocument();
  });
});

describe("the sheet's Confirm on a card already on file", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const authorized: string[] = [];

  beforeEach(() => {
    authorized.length = 0;
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  function stack(data: BillingAccountsResponse) {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/billing/authorize")) {
        authorized.push(String(init?.body));
        return json({ has_billing_consent: true });
      }
      if (url.includes("/billing/accounts")) return json(data);
      return new Promise<Response>(() => {});
    });
  }

  it("shows the Activated dialog, and leaves only on Done", async () => {
    stack({ accounts: [ACCOUNT], methods: [VISA] });
    const onDone = vi.fn();
    render(
      <BillingSheet
        token="t"
        entityId="e1"
        moduleLabel="SuperMinty"
        onClose={vi.fn()}
        onDone={onDone}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

    const title = await screen.findByText(
      (_, el) => !!el?.classList.contains("billing-done-title"),
    );
    expect(title).toHaveTextContent(/^SuperMinty\s*Activated$/);
    expect(authorized).toHaveLength(1);
    expect(JSON.parse(authorized[0])).toEqual({ entity_id: "e1", payment_method: VISA.id });
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });
});
