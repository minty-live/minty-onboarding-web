// The billing sheet's card choice (Figma 01-L). Owner, 2026-12-03: an expired card cannot be
// chosen - it could only decline, and minty-subscription-api refuses it 409 as well.

import { describe, expect, it } from "vitest";

import { firstChoosableCard, type PaymentMethod } from "@/lib/billing";

const good: PaymentMethod = { id: "pm_good", expired: false };
const other: PaymentMethod = { id: "pm_other", expired: false };
const stale: PaymentMethod = { id: "pm_stale", expired: true };

describe("which card the sheet opens on", () => {
  it("the card this company is billed to, else the account default, else the first", () => {
    expect(firstChoosableCard([good, other], "pm_other", "pm_good")).toBe("pm_other");
    expect(firstChoosableCard([good, other], null, "pm_other")).toBe("pm_other");
    expect(firstChoosableCard([good, other], null, null)).toBe("pm_good");
    // A nominated card since detached at Stripe is not in the list: the default instead.
    expect(firstChoosableCard([good, other], "pm_gone", "pm_other")).toBe("pm_other");
  });

  it("never an expired card - not even the one the company is billed to today", () => {
    expect(firstChoosableCard([stale, good], "pm_stale", "pm_stale")).toBe("pm_good");
    expect(firstChoosableCard([stale, other], null, null)).toBe("pm_other");
    // Nothing choosable: nothing preselected, and Confirm waits for a new card.
    expect(firstChoosableCard([stale], "pm_stale", "pm_stale")).toBe("");
    expect(firstChoosableCard([], null, null)).toBe("");
  });
});
