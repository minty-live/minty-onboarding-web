// components/OnboardingSteps StepCreateEntity -- Step 1, Basic Information.
//
// Since 2026-10-19 (owner) a new company starts EMPTY, the way the phone's code picker does:
// no Country, no Currency. Both are required. Save & Next is never disabled for an empty
// required field; pressing it is a refused submit that marks the fields red and says what is
// missing under each field, and focus goes to the first problem's field. No summary at the
// top (owner, 2026-12-04: it repeated the lines under the fields).

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { StepCreateEntity } from "../OnboardingSteps";
import { ToastProvider } from "../Toast";
import { initialState } from "../../lib/wizardSteps";
import type { WizardState } from "../../lib/types";

vi.mock("@/lib/refData", () => ({
  fetchCountries: () =>
    Promise.resolve([
      {
        country_id: "HK",
        country_name_en: "Hong Kong SAR China",
        country_code: "HK",
        phone_code: "+852",
        currency_id: "hkd-id",
        suggested: true,
      },
      {
        country_id: "SG",
        country_name_en: "Singapore",
        country_code: "SG",
        phone_code: "+65",
        currency_id: "sgd-id",
        suggested: false,
      },
    ]),
  // Every country's dial code, those Minty is not offered in (GB) included.
  fetchDialCodes: () =>
    Promise.resolve([
      { country_code: "HK", country_name_en: "Hong Kong SAR China", phone_code: "+852" },
      { country_code: "SG", country_name_en: "Singapore", phone_code: "+65" },
      { country_code: "GB", country_name_en: "United Kingdom", phone_code: "+44" },
    ]),
  fetchCurrencies: () =>
    Promise.resolve([
      {
        currency_id: "hkd-id",
        currency_name: "Hong Kong Dollar",
        iso_code: "HKD",
        decimal_places: 2,
      },
      {
        currency_id: "sgd-id",
        currency_name: "Singapore Dollar",
        iso_code: "SGD",
        decimal_places: 2,
      },
    ]),
}));

const NAME_MSG = "The entity name is still empty. Add the entity name to continue.";
const COUNTRY_MSG = "The country is still empty. Choose the entity's country to continue.";
const CURRENCY_MSG = "The currency is still empty. Choose the entity's currency to continue.";

let latest: WizardState;
const remember = (s: WizardState) => {
  latest = s;
};

function Harness({
  submitEntity,
  next,
  discardStepDraft,
  initial,
}: {
  submitEntity: () => Promise<{ ok: true }>;
  next: () => void;
  discardStepDraft: () => void;
  initial?: WizardState;
}) {
  const [state, setState] = useState<WizardState>(() => initial ?? initialState());
  useEffect(() => remember(state), [state]);
  return (
    <ToastProvider>
      <StepCreateEntity
        state={state}
        set={(patch) =>
          setState((s) => ({ ...s, ...(typeof patch === "function" ? patch(s) : patch) }))
        }
        next={next}
        submitEntity={submitEntity}
        saveAndExit={vi.fn()}
        discardStepDraft={discardStepDraft}
      />
    </ToastProvider>
  );
}

function renderStep(initial?: WizardState) {
  const submitEntity = vi.fn(() => Promise.resolve({ ok: true as const }));
  const next = vi.fn();
  const discardStepDraft = vi.fn();
  const view = render(
    <Harness
      submitEntity={submitEntity}
      next={next}
      discardStepDraft={discardStepDraft}
      initial={initial}
    />,
  );
  const byId = (id: string) => view.container.querySelector<HTMLElement>(`#${id}`)!;
  return { ...view, submitEntity, next, discardStepDraft, byId };
}

const saveNext = () => screen.getByRole("button", { name: "Save & Next" });

async function chooseCountry(byId: (id: string) => HTMLElement, name: string) {
  await userEvent.click(byId("entity-country"));
  await userEvent.click(await screen.findByRole("option", { name }));
}

describe("StepCreateEntity -- the Country list (the user, 2026-12-11)", () => {
  it("draws a line under the last suggested country", async () => {
    const { byId, container } = renderStep();
    await userEvent.click(byId("entity-country"));
    await screen.findByRole("option", { name: "Singapore" });
    const line = container.querySelector(".mselect-divider");
    expect(line?.previousElementSibling).toHaveTextContent("Hong Kong SAR China");
    expect(line?.nextElementSibling).toHaveTextContent("Singapore");
  });
});

describe("StepCreateEntity -- empty on load", () => {
  it("shows Country and Currency empty, with their placeholders", async () => {
    const { byId } = renderStep();
    // Wait for the registries, so the empty value is not just "still loading".
    await screen.findByText("Phone Number", { exact: false });
    await waitFor(() => expect(latest.entity.country).toBe(""));
    expect(byId("entity-country")).toHaveValue("");
    expect(byId("entity-country")).toHaveAttribute("placeholder", "Select a country");
    expect(byId("entity-currency")).toHaveValue("");
    expect(byId("entity-currency")).toHaveAttribute("placeholder", "Select a currency");
    expect(screen.getByLabelText("Country code")).toHaveValue("");
  });

  it("marks the three required fields, but nothing is red before a submit", () => {
    const { byId, container } = renderStep();
    for (const id of ["entity-name", "entity-country", "entity-currency"]) {
      expect(byId(id)).toHaveAttribute("aria-required", "true");
      expect(byId(id)).not.toHaveAttribute("aria-invalid", "true");
      const label = container.querySelector(`label[for="${id}"]`)!;
      expect(label.querySelector(".req")).toHaveTextContent("*");
      expect(label.querySelector(".sr-only")).toHaveTextContent("(required)");
    }
    expect(container.querySelector(".field-error")).toBeNull();
    expect(container.querySelector(".error-summary")).toBeNull();
    expect(saveNext()).toBeEnabled();
  });

  it("keeps Save & Exit available with everything empty", () => {
    renderStep();
    expect(screen.getByRole("button", { name: "Save & Exit" })).toBeEnabled();
  });
});

describe("StepCreateEntity -- a refused Save & Next", () => {
  it("with only a name: both messages, red selects, no summary, focus on the first", async () => {
    const { byId, container, submitEntity, next } = renderStep();
    await userEvent.type(byId("entity-name"), "Acme Ltd");
    await userEvent.click(saveNext());

    expect(submitEntity).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(container.querySelector(".error-summary")).toBeNull();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    await waitFor(() => expect(byId("entity-country")).toHaveFocus());
    // Focused but closed: an open list would cover the currency's message below it.
    expect(byId("entity-country")).toHaveAttribute("aria-expanded", "false");
    expect(byId("entity-country-error")).toHaveTextContent(COUNTRY_MSG);
    expect(byId("entity-currency-error")).toHaveTextContent(CURRENCY_MSG);
    expect(byId("entity-country")).toHaveAttribute("aria-invalid", "true");
    expect(byId("entity-name")).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(NAME_MSG)).not.toBeInTheDocument();
  });

  it("with one field missing: no summary, and focus goes to that field", async () => {
    const { byId, container, submitEntity } = renderStep();
    await chooseCountry(byId, "Hong Kong SAR China");
    await userEvent.click(saveNext());

    expect(submitEntity).not.toHaveBeenCalled();
    expect(container.querySelector(".error-summary")).toBeNull();
    await waitFor(() => expect(byId("entity-name")).toHaveFocus());
    expect(byId("entity-name-error")).toHaveTextContent(NAME_MSG);
    expect(byId("entity-name")).toHaveAttribute("aria-describedby", "entity-name-error");
  });

  it("clears each message as soon as its field has a value", async () => {
    const { byId, container } = renderStep();
    await userEvent.click(saveNext());
    expect(container.querySelectorAll(".field-required")).toHaveLength(3);

    await userEvent.type(byId("entity-name"), "A");
    expect(screen.queryByText(NAME_MSG, { selector: ".field-required" })).not.toBeInTheDocument();
    expect(container.querySelectorAll(".field-required")).toHaveLength(2);

    await chooseCountry(byId, "Singapore");
    expect(container.querySelector(".field-error")).toBeNull();
    expect(container.querySelector(".error-summary")).toBeNull();
  });
});

describe("StepCreateEntity -- choosing a country", () => {
  it("fills the currency and the phone code, and then saves", async () => {
    const { byId, submitEntity, next } = renderStep();
    await userEvent.type(byId("entity-name"), "Acme Ltd");
    await chooseCountry(byId, "Hong Kong SAR China");

    expect(latest.entity.country).toBe("HK");
    expect(latest.entity.currency).toBe("hkd-id");
    expect(byId("entity-currency")).toHaveValue("Hong Kong Dollar");
    expect(screen.getByLabelText("Country code")).toHaveValue("HK +852");

    await userEvent.click(saveNext());
    expect(submitEntity).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(next).toHaveBeenCalledTimes(1));
  });
});

describe("StepCreateEntity -- countries Minty is not offered in (the user, 2026-12-09)", () => {
  it("leaves them out of Country but keeps their dial codes", async () => {
    const { byId } = renderStep();
    await userEvent.click(byId("entity-country"));
    await screen.findByRole("option", { name: "Singapore" });
    expect(screen.queryByRole("option", { name: "United Kingdom" })).toBeNull();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByLabelText("Country code"));
    expect(await screen.findByRole("option", { name: "United Kingdom +44" })).toBeInTheDocument();
  });
});

const FIXED_NOTE = "You cannot change currency after set up is complete.";

describe("StepCreateEntity -- the currency can't change after setup (owner, 2026-12-09)", () => {
  it("says so in red beside the Currency label, with no box (the user, 2026-12-11)", async () => {
    const { byId, container } = renderStep();
    const note = byId("entity-currency-note");
    expect(note).toHaveTextContent(FIXED_NOTE);
    expect(note).toHaveClass("field-label-note");
    expect(note.closest(".field-label-row")?.querySelector("label")).toHaveTextContent("Currency");
    expect(container.querySelector(".info-box")).toBeNull();
    expect(byId("entity-currency")).toHaveAttribute("aria-describedby", "entity-currency-note");
  });

  it("keeps the note when the missing-currency message shows, which then describes the field", async () => {
    const { byId } = renderStep();
    await userEvent.type(byId("entity-name"), "Acme Ltd");
    await userEvent.click(saveNext());
    expect(byId("entity-currency-error")).toHaveTextContent(CURRENCY_MSG);
    expect(screen.getByText(FIXED_NOTE)).toBeInTheDocument();
    expect(byId("entity-currency")).toHaveAttribute("aria-describedby", "entity-currency-error");
  });
});

const LOCKED_MSG =
  "Xero is connected, so the currency stays the same as Xero's. To change it, disconnect Xero first.";

describe("StepCreateEntity -- the currency while Xero is linked (2026-11-24)", () => {
  const linked = (currencyLocked: boolean): WizardState => ({
    ...initialState(),
    entity: {
      ...initialState().entity,
      id: "e1",
      name: "Acme Ltd",
      country: "HK",
      currency: "hkd-id",
      currencyLocked,
    },
  });

  it("holds the currency and says why", async () => {
    const { byId } = renderStep(linked(true));
    await waitFor(() => expect(byId("entity-currency")).toHaveValue("Hong Kong Dollar"));
    expect(byId("entity-currency")).toBeDisabled();
    expect(screen.getByText(LOCKED_MSG)).toBeInTheDocument();
    expect(byId("entity-currency")).toHaveAttribute("aria-describedby", "entity-currency-locked");
    expect(screen.queryByText(FIXED_NOTE)).not.toBeInTheDocument();
  });

  it("keeps the currency when another country is chosen", async () => {
    const { byId } = renderStep(linked(true));
    await chooseCountry(byId, "Singapore");
    expect(latest.entity.country).toBe("SG");
    expect(latest.entity.currency).toBe("hkd-id");
  });

  it("leaves the currency open without Xero", async () => {
    const { byId } = renderStep(linked(false));
    await waitFor(() => expect(byId("entity-currency")).toHaveValue("Hong Kong Dollar"));
    expect(byId("entity-currency")).toBeEnabled();
    expect(screen.queryByText(LOCKED_MSG)).not.toBeInTheDocument();
    expect(screen.getByText(FIXED_NOTE)).toBeInTheDocument();
  });
});

const EMAIL_MSG = "That email address doesn't look right.";
const NAME_LONG_MSG = "Keep the entity name to 100 characters or fewer.";
/** The note beside Save & Next saying why it is held - not the screen's ⓘ box (also a note). */
const holdNote = () =>
  screen.queryAllByRole("note").find((n) => !n.classList.contains("info-box")) ?? null;
const emailInput = () => screen.getByPlaceholderText("Please enter your business email");

describe("StepCreateEntity -- a badly shaped business email", () => {
  it("never holds Save & Next while it is typed, and says nothing until it is left", async () => {
    const { container } = renderStep();
    await userEvent.type(emailInput(), "bob@acme");
    // Not finished yet: nothing said, nothing red, and the button stays available.
    expect(screen.queryByText(EMAIL_MSG)).not.toBeInTheDocument();
    expect(container.querySelector(".field-error")).toBeNull();
    expect(holdNote()).toBeNull();
    expect(saveNext()).toBeEnabled();

    await userEvent.tab();
    expect(screen.getByText(EMAIL_MSG)).toBeInTheDocument();
    expect(emailInput()).toHaveAttribute("aria-invalid", "true");
    expect(saveNext()).toBeEnabled();
    expect(holdNote()).toHaveTextContent("Check the business email to continue.");
  });

  it("pressing Save & Next with it half-typed says so, focuses it and does not save", async () => {
    const { byId, container, submitEntity, next } = renderStep();
    await userEvent.type(byId("entity-name"), "Acme Ltd");
    await chooseCountry(byId, "Hong Kong SAR China");
    await userEvent.type(emailInput(), "bob@acme");
    expect(saveNext()).toBeEnabled();

    await userEvent.click(saveNext());
    expect(submitEntity).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(byId("entity-email-error")).toHaveTextContent(EMAIL_MSG);
    expect(emailInput()).toHaveAttribute("aria-invalid", "true");
    expect(emailInput()).toHaveAttribute("aria-describedby", "entity-email-error");
    expect(container.querySelector(".error-summary")).toBeNull();
    await waitFor(() => expect(emailInput()).toHaveFocus());
    expect(holdNote()).toHaveTextContent("Check the business email to continue.");

    // Fixing it clears everything, and the next press saves.
    await userEvent.type(emailInput(), ".com");
    expect(screen.queryByText(EMAIL_MSG)).not.toBeInTheDocument();
    expect(holdNote()).toBeNull();
    await userEvent.click(saveNext());
    expect(submitEntity).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(next).toHaveBeenCalledTimes(1));
  });

  it("a press keeps focus in the field, so the blur message cannot move the button away", async () => {
    // In a browser, blurring on mousedown drew the message, pushed Save & Next down under the
    // pointer, and the click never landed. jsdom has no layout, so pin the cause instead.
    renderStep();
    await userEvent.type(emailInput(), "bob@acme");
    expect(fireEvent.mouseDown(saveNext())).toBe(false); // default prevented
  });

  it("shows with the other missing fields, focus on the first problem", async () => {
    const { byId, container } = renderStep();
    await userEvent.type(byId("entity-name"), "Acme Ltd");
    await userEvent.type(emailInput(), "bob@acme");
    await userEvent.click(saveNext());

    expect(container.querySelector(".error-summary")).toBeNull();
    await waitFor(() => expect(byId("entity-country")).toHaveFocus());
    expect(byId("entity-country-error")).toHaveTextContent(COUNTRY_MSG);
    expect(byId("entity-currency-error")).toHaveTextContent(CURRENCY_MSG);
    expect(byId("entity-email-error")).toHaveTextContent(EMAIL_MSG);
  });

  it("clears as soon as a valid address is typed", async () => {
    renderStep();
    await userEvent.type(emailInput(), "bob@acme");
    await userEvent.tab();
    expect(screen.getByText(EMAIL_MSG)).toBeInTheDocument();

    await userEvent.type(emailInput(), ".com");
    expect(screen.queryByText(EMAIL_MSG)).not.toBeInTheDocument();
    expect(emailInput()).not.toHaveAttribute("aria-invalid", "true");
    expect(holdNote()).toBeNull();
    expect(saveNext()).toBeEnabled();
  });

  it("says nothing about an empty, optional email that was only visited", async () => {
    renderStep();
    await userEvent.click(emailInput());
    await userEvent.tab();
    expect(screen.queryByText(EMAIL_MSG)).not.toBeInTheDocument();
    expect(saveNext()).toBeEnabled();
  });
});

describe("StepCreateEntity -- the company name's length", () => {
  it("says so as it is typed past 100, holds Save & Next, and clears at 100", async () => {
    const { byId } = renderStep();
    await userEvent.click(byId("entity-name"));
    await userEvent.paste("a".repeat(100));
    expect(screen.queryByText(NAME_LONG_MSG)).not.toBeInTheDocument();
    expect(saveNext()).toBeEnabled();

    await userEvent.type(byId("entity-name"), "b");
    expect(byId("entity-name-error")).toHaveTextContent(NAME_LONG_MSG);
    expect(byId("entity-name")).toHaveAttribute("aria-invalid", "true");
    expect(byId("entity-name")).toHaveAttribute("aria-describedby", "entity-name-error");
    expect(saveNext()).toBeDisabled();
    expect(holdNote()).toHaveTextContent("Shorten the entity name to continue.");

    await userEvent.type(byId("entity-name"), "{Backspace}");
    expect(screen.queryByText(NAME_LONG_MSG)).not.toBeInTheDocument();
    expect(holdNote()).toBeNull();
    expect(saveNext()).toBeEnabled();
  });
});

describe("StepCreateEntity -- the footer", () => {
  it("keeps three actions and cancels without saving: the draft goes, then the company list", async () => {
    const original = window.location;
    const fake = { ...original, href: original.href };
    Object.defineProperty(window, "location", { configurable: true, value: fake });
    try {
      const { submitEntity, next, discardStepDraft } = renderStep();
      expect(screen.getByRole("button", { name: "Save & Next" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save & Exit" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Back to Entity List" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Cancel without saving" }));
      expect(discardStepDraft).toHaveBeenCalledTimes(1);
      expect(fake.href).toMatch(/\/entity$/);
      expect(submitEntity).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });
});
