// components/steps/modulePricing::ModuleSubscriptionSummary -- the card on file under
// "Payment method".
//
// Every saved card wears its network's mark in the same white chip (`.pm-brand`) as the
// Payment Methods sheet's rows (the user, 2026-11-25), and "ending in 4444" is one unit, so a
// phone breaks the line after the brand name, never before the last four digits.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PlanCatalog } from "../../lib/api";
import { ModuleSubscriptionSummary } from "../steps/modulePricing";

const plan = (code: "PETTY_CASH" | "PAYMENT_REQUEST") => ({
  code,
  name: code,
  amount: 280,
  formatted_amount: "280.00",
  currency_code: "HKD",
  currency_symbol: "HKD",
  billing_interval: "month",
});

const CATALOG: PlanCatalog = {
  plans: [plan("PETTY_CASH"), plan("PAYMENT_REQUEST")],
  bundle_amount: 400,
  bundle_codes: ["PAYMENT_REQUEST", "PETTY_CASH"],
  bundle_currency: "HKD",
  trial_period_days: 30,
};

function renderWith(
  card: Parameters<typeof ModuleSubscriptionSummary>[0]["card"],
  { onRemoveCard = vi.fn(), cardLoading = false } = {},
) {
  return render(
    <ModuleSubscriptionSummary
      catalog={CATALOG}
      selected={["pettyCash", "bills"]}
      card={card}
      cardLoading={cardLoading}
      onOpenBilling={vi.fn()}
      onRemoveCard={onRemoveCard}
    />,
  );
}

describe("ModuleSubscriptionSummary after trial", () => {
  // The step's only "nothing is charged today" (the ⓘ box went, the user, 2026-12-09): one
  // line under the "After trial" price, whatever the card state.
  it.each([
    ["no card", null],
    ["a card", { id: "pm_1", brand: "visa", brand_label: "Visa", last4: "4242" }],
  ])("says no payment is required today under the price, with %s", (_, card) => {
    const { container } = renderWith(card);
    const note = container.querySelector(".sub-tile + .sub-tile-note");
    expect(note).toHaveTextContent(/^No payment required today\.$/);
  });
});

describe("ModuleSubscriptionSummary payment method", () => {
  it("draws the card's mark in the sheet's chip, not bare", () => {
    const { container } = renderWith({
      id: "pm_1",
      brand: "mastercard",
      brand_label: "Mastercard",
      last4: "4444",
    });
    const chip = container.querySelector(".sub-pay-card .pm-brand");
    expect(chip).not.toBeNull();
    // The chip's card-shaped field, as in the sheet - not the cropped summary mark.
    expect(chip!.querySelector("svg")).toHaveAttribute("viewBox", "0 0 46 30");
    expect(chip!.querySelectorAll("circle")).toHaveLength(2);
  });

  // One default card per subscriber (`MULTI_BILLING_ACCOUNTS` off, the user 2026-12-14): the
  // card every entity is charged to, read only - "Mastercard 4444", and no Change card.
  it("shows the default card as brand and last four, with no Change card", () => {
    const { container } = renderWith({
      id: "pm_1",
      brand: "mastercard",
      brand_label: "Mastercard",
      last4: "4444",
    });
    const name = container.querySelector(".sub-pay-name")!;
    expect(name).toHaveTextContent(/^Mastercard 4444$/);
    expect(container.querySelector(".sub-pay-change")).toBeNull();
  });
});

// Remove on the card (the user, 2026-12-21): takes this entity off the card, so the trial lapses
// at its end instead of continuing. The step asks first (ConfirmDialog); this only reports the
// press.
describe("ModuleSubscriptionSummary remove card", () => {
  const VISA = { id: "pm_1", brand: "visa", brand_label: "Visa", last4: "4242" };

  it("offers Remove card beside a card, and reports the press", () => {
    const onRemoveCard = vi.fn();
    renderWith(VISA, { onRemoveCard });
    fireEvent.click(screen.getByRole("button", { name: "Remove card" }));
    expect(onRemoveCard).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["there is no card", null, false],
    ["the card is still loading", VISA, true],
  ])("offers no Remove card while %s", (_, card, cardLoading) => {
    renderWith(card, { cardLoading });
    expect(screen.queryByRole("button", { name: "Remove card" })).toBeNull();
  });
});
