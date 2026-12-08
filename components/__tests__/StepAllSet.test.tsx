// Step 9, All Set (components/OnboardingSteps.tsx): once onboarding is finished, the button that
// leaves for the entity list says "Done" (user, 2026-12-08), and still leaves.

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/billing", () => ({
  fetchBillingStatus: vi.fn(async () => ({ has_billing_consent: true })),
}));

import { StepAllSet } from "../OnboardingSteps";
import { ToastProvider } from "../Toast";
import type { StepProps } from "../../lib/types";

describe("All Set's exit", () => {
  it('says "Done" once onboarding is finished, and leaves for the entity list', async () => {
    const exitToEntityList = vi.fn();
    render(
      <ToastProvider>
        <StepAllSet
          state={
            {
              entity: { id: "e1", name: "Shop" },
              modules: ["petty_cash"],
            } as unknown as StepProps["state"]
          }
          token="t"
          modulePlans={null as unknown as StepProps["modulePlans"]}
          completeOnboarding={vi.fn(async () => ({ ok: true as const, trialEnd: "2027-01-07" }))}
          exitToEntityList={exitToEntityList}
          returnToStep={vi.fn()}
        />
      </ToastProvider>,
    );
    const done = await screen.findByRole("button", { name: "Done" });
    expect(screen.queryByRole("button", { name: /Go to entity list/ })).not.toBeInTheDocument();
    await userEvent.click(done);
    expect(exitToEntityList).toHaveBeenCalledOnce();
  });
});
