"use client";

// Step content components. Each receives { state, set, next, back }.
import { useState, useRef, useEffect, useCallback, type CSSProperties } from "react";
import { useAmountInput } from "@minty/shared/amountInput";
import { useContactTip } from "@minty/shared/contact";
import { DatePicker } from "@minty/shared/ui";
import AutofillButton from "./AutofillButton";
import Icon from "./Icon";
import MintySelect, { focusField } from "./MintySelect";
import PhoneField, { phoneFieldError } from "./PhoneField";
import Confetti, { type BurstOrigin } from "./Confetti";
import BillingSheet from "./BillingSheet";
import { ConfirmDialog } from "./ConfirmDialog";
import { ModalFrame } from "./ModalFrame";
import { useToast } from "./Toast";
import { fetchCountries, fetchCurrencies, fetchDialCodes } from "@/lib/refData";
import { currencyForCountry } from "@/lib/countryCurrency";
import { formatAmount } from "@/lib/amount";
import { formatDate } from "@/lib/date";
import { BillingError, fetchBillingStatus, withdrawBilling } from "@/lib/billing";
import { urlFor } from "../lib/apiRoutes";
import {
  EMAIL_ASCII_HINT,
  composeWizardPhone,
  isEmail,
  parseWizardPhone,
  splitStoredPhone,
  type DialCountry,
} from "../lib/validation";
import { useEmailInput } from "../lib/emailInput";
import { loadMyEmail } from "../lib/profileApi";
import { inviteExpiryLabel } from "../lib/invites";
import { useStepDraftField } from "../lib/stepDraft";
import { toIsoDate } from "../lib/date";
import { SaveExitLink, StepNav } from "./steps/StepChrome";
import InfoBox from "./steps/InfoBox";
import AddAccountDialog from "./steps/AddAccountDialog";
import { OpeningVideoLink } from "./steps/OpeningVideo";
import {
  MODULES,
  ModuleSubscriptionSummary,
  moduleLabelFor,
  priceSelection,
  pricedRows,
} from "./steps/modulePricing";
import {
  AccountCodesCard,
  MethodList,
  PCSection,
  currencyCode,
  currencyDecimals,
} from "./steps/pettyCashFields";
import type { BillsForm, EntityForm, PettyCashForm, PettySub, StepProps } from "../lib/types";
import type { CountryRow, CurrencyRow } from "../lib/refData";
import type { PaymentMethod } from "../lib/billing";
import type { ModuleId, Result, SetupGap } from "../lib/api";
import {
  NO_METHODS,
  STEPS,
  accountingOf,
  isNonCash,
  missingSalesMethods,
  salesTicksOf,
} from "../lib/wizardSteps";

// entities.name's length, as the API's NAME_MAX (onboarding/api_entity.py).
const NAME_MAX = 100;

export function StepCreateEntity({
  state,
  set,
  next,
  submitEntity,
  saveAndExit,
  discardStepDraft,
}: Pick<
  StepProps,
  "state" | "set" | "next" | "submitEntity" | "saveAndExit" | "discardStepDraft"
>) {
  const s = state.entity;
  const upd = <K extends keyof EntityForm>(k: K, v: EntityForm[K]) =>
    set({ entity: { ...s, [k]: v } });
  const businessEmail = useEmailInput((v) => upd("email", v));
  // Phone and email are optional — but if the user does type something, it must
  // still be valid (the phone's length for its dial code; standard email shape).
  const emailOk = s.email.trim() === "" || isEmail(s.email);
  // A half-typed address only means "not finished yet", so its message waits for the first
  // blur (like the phone's) or a press of Save & Next; from then on it follows the typing.
  const [emailTouched, setEmailTouched] = useState(false);
  const emailShown = emailTouched && !emailOk;
  // entities.name holds 100; the API refuses more (NAME_MAX). Said as it is typed.
  const nameTooLong = s.name.trim().length > NAME_MAX;
  const [dial, setDial] = useState<DialCountry[]>([]);
  const phoneOk = phoneFieldError(s.phone, dial) === "";
  // Name, Country and Currency never disable Save & Next when EMPTY: pressing it with one empty
  // is a refused submit, which says what is missing (CLAUDE.md, "Validation while typing"). Nor
  // does a malformed email (owner, 2026-10-26): pressing it then is a refused submit too. The
  // phone and a too-long name gate it as they are typed.
  const canNext = phoneOk && !nameTooLong;
  // A gated button shows its reason beside it (CLAUDE.md).
  const gateReason = nameTooLong
    ? "Shorten the entity name to continue."
    : emailShown
      ? "Check the business email to continue."
      : "";
  const [saving, setSaving] = useState(false);
  // Set by a refused Save & Next; the fields turn red and say so only from then on, and each
  // message clears the moment its field has a value. No summary at the top (owner, 2026-12-04):
  // the lines under the fields say it, and focus goes to the first one.
  const [showErrors, setShowErrors] = useState(false);
  const missing: { fieldId: string; message: string }[] = [
    {
      empty: s.name.trim() === "",
      fieldId: "entity-name",
      message: "The entity name is still empty. Add the entity name to continue.",
    },
    {
      empty: !s.country,
      fieldId: "entity-country",
      message: "The country is still empty. Choose the entity's country to continue.",
    },
    {
      empty: !s.currency,
      fieldId: "entity-currency",
      message: "The currency is still empty. Choose the entity's currency to continue.",
    },
  ]
    .filter((f) => f.empty)
    .map(({ fieldId, message }) => ({ fieldId, message }));
  const shownMissing = showErrors ? missing : [];
  const messageFor = (fieldId: string) => shownMissing.find((f) => f.fieldId === fieldId);
  const toast = useToast();
  // Country / currency options come from the backend registries
  // (country_info / currency_info): the dropdown shows the name but its
  // value — what gets stored and submitted — is the registry uuid, so the
  // created entity's country_id / currency_id FKs receive uuids.
  const [countryOptions, setCountryOptions] = useState<{ value: string; label: string }[]>([]);
  const [currencyOptions, setCurrencyOptions] = useState<{ value: string; label: string }[]>([]);
  // Each country's own currency, for preselecting it when the country is picked.
  const [countryRows, setCountryRows] = useState<CountryRow[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetchCountries().then((list) => {
      if (!cancelled) {
        setCountryRows(list);
        setCountryOptions(list.map((c) => ({ value: c.country_id, label: c.country_name_en })));
      }
    });
    // Every country's dial code, those Minty is not offered in included (the user, 2026-12-09).
    fetchDialCodes().then((list) => {
      if (!cancelled) {
        setDial(
          list
            .filter((c) => c.phone_code)
            .map((c) => ({
              iso: c.country_code,
              name: c.country_name_en,
              code: c.phone_code.replace(/^\+/, ""),
            })),
        );
      }
    });
    fetchCurrencies().then((list) => {
      if (!cancelled) {
        setCurrencyOptions(list.map((c) => ({ value: c.currency_id, label: c.currency_name })));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // Migrate legacy name values (the old defaults 'Hong Kong' / 'Hong Kong Dollar', which a
  // session saved before 2026-10-19 may still carry -- a new company starts empty now) to
  // their registry uuids once the options are in, so submits always carry uuids.
  //
  // Read the entity from the LATEST state, not from `s`. This step is mounted while
  // a cold resume is still in flight, and the registries and GET /state answer at
  // about the same time: when the resume landed between this effect's render and
  // the effect itself, writing `...s` back replayed the pre-resume entity over the
  // resumed one -- id and name gone, modules kept -- and the wizard carried on as
  // the standalone prototype, faking the Xero connection and saving nothing.
  useEffect(() => {
    if (countryOptions.length === 0 && currencyOptions.length === 0) return;
    // An exact name, else a UNIQUE name prefix: the registry holds the long official names
    // ("Hong Kong SAR China"), so the default 'Hong Kong' never matched exactly and a new
    // company kept the bare label -- no country id, and no dial code for the phone picker.
    // Prefix-unique is the API's own fallback (resolve.country_code).
    const byLabel = (opts: { value: string; label: string }[], v: string) => {
      if (!v || opts.some((o) => o.value === v)) return null;
      const exact = opts.find((o) => o.label === v);
      if (exact) return exact;
      const prefixed = opts.filter((o) => o.label.startsWith(v));
      return prefixed.length === 1 ? prefixed[0] : null;
    };
    set((prev) => {
      const country = byLabel(countryOptions, prev.entity.country);
      const currency = byLabel(currencyOptions, prev.entity.currency);
      if (!country && !currency) return {};
      return {
        entity: {
          ...prev.entity,
          ...(country ? { country: country.value } : {}),
          ...(currency ? { currency: currency.value } : {}),
        },
      };
    });
  }, [countryOptions, currencyOptions]); // eslint-disable-line react-hooks/exhaustive-deps

  // A stored phone arrives as "+85291234567", or digits-only from before the picker; split it
  // into the field's "+852 91234567" once the dial codes are in. Keyed on the phone too: a cold
  // resume can land after the list (the race above, so it reads the LATEST state the same way).
  useEffect(() => {
    if (dial.length === 0) return;
    set((prev) => {
      const e = prev.entity;
      const split = splitStoredPhone(e.phone, dial, e.phoneCountry || e.country);
      if (!split) return {};
      return {
        entity: {
          ...e,
          phone: split.phone,
          phoneCountry: split.iso === e.country ? "" : split.iso,
        },
      };
    });
  }, [dial, s.phone]); // eslint-disable-line react-hooks/exhaustive-deps

  // The phone's code follows the Country until the user picks one; a Country with no dial
  // code pins the picker where it was instead.
  // While Xero is linked the currency is Xero's and stays (2026-11-24): the picker is held, a
  // country never brings its own, and the API refuses a change (api_entity.CURRENCY_LOCKED).
  const currencyLocked = s.currencyLocked === true;
  const changeCountry = (country: string) => {
    // The country's own currency fills an empty Currency; a chosen one is never replaced.
    const currency = currencyLocked
      ? s.currency
      : currencyForCountry(countryRows, country, s.currency);
    const p = parseWizardPhone(s.phone);
    if (s.phoneCountry || !p) return set({ entity: { ...s, country, currency } });
    const to = dial.find((d) => d.iso === country);
    set({
      entity: {
        ...s,
        country,
        currency,
        ...(to ? { phone: composeWizardPhone(to.code, p.national) } : { phoneCountry: s.country }),
      },
    });
  };

  const handleNext = async () => {
    if (!canNext || saving) return;
    const problems = [...missing.map((f) => f.fieldId), ...(emailOk ? [] : ["entity-email"])];
    if (problems.length > 0) {
      setShowErrors(true);
      if (!emailOk) setEmailTouched(true);
      // Focus goes to the first problem's field; its message is read through aria-describedby.
      const fieldId = problems[0];
      requestAnimationFrame(() => focusField(fieldId));
      return;
    }
    setShowErrors(false);
    if (typeof submitEntity === "function") {
      setSaving(true);
      const result = await submitEntity();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };

  // Nothing typed here is kept: the step's auto-saved draft goes too, or it would come back.
  const cancelWithoutSaving = () => {
    discardStepDraft();
    window.location.href = urlFor(`/entity`);
  };
  return (
    <>
      <div className="page-head">
        <img src="/assets/basic-info-cat.png" alt="" className="basic-info-cat" />
        <h2>Basic Information</h2>
        <p>Let&apos;s start by creating your first entity.</p>
      </div>
      {/* While Xero is linked the currency is already held, and the screen's one box says so. */}
      {currencyLocked && (
        <InfoBox id="entity-currency-locked">
          Xero is connected, so the currency stays the same as Xero&apos;s. To change it, disconnect
          Xero first.
        </InfoBox>
      )}
      <div className="form-stack">
        <div className={"field" + (nameTooLong || messageFor("entity-name") ? " field-error" : "")}>
          <label htmlFor="entity-name">
            Entity Name
            <span className="req" aria-hidden>
              *
            </span>
            <span className="sr-only"> (required)</span>
          </label>
          <input
            id="entity-name"
            type="text"
            name="organization"
            autoComplete="organization"
            placeholder="Please enter your entity name"
            value={s.name}
            aria-required
            aria-invalid={nameTooLong || !!messageFor("entity-name")}
            aria-describedby={
              nameTooLong || messageFor("entity-name") ? "entity-name-error" : undefined
            }
            onChange={(e) => upd("name", e.target.value)}
          />
          {nameTooLong && (
            <div className="field-required" id="entity-name-error">
              Keep the entity name to 100 characters or fewer.
            </div>
          )}
          {!nameTooLong && messageFor("entity-name") && (
            <div className="field-required" id="entity-name-error">
              {messageFor("entity-name")?.message}
            </div>
          )}
        </div>
        <div className={"field" + (messageFor("entity-country") ? " field-error" : "")}>
          <label htmlFor="entity-country">
            Country
            <span className="req" aria-hidden>
              *
            </span>
            <span className="sr-only"> (required)</span>
          </label>
          <MintySelect
            id="entity-country"
            value={s.country}
            onChange={changeCountry}
            options={countryOptions}
            dividerAfter={countryRows.findLast((c) => c.suggested)?.country_id}
            placeholder="Select a country"
            required
            invalid={!!messageFor("entity-country")}
            ariaDescribedBy={messageFor("entity-country") ? "entity-country-error" : undefined}
            searchable
          />
          {messageFor("entity-country") && (
            <div className="field-required" id="entity-country-error">
              {messageFor("entity-country")?.message}
            </div>
          )}
        </div>
        <div className={"field" + (messageFor("entity-currency") ? " field-error" : "")}>
          <div className="field-label-row">
            <label htmlFor="entity-currency">
              Currency
              <span className="req" aria-hidden>
                *
              </span>
              <span className="sr-only"> (required)</span>
            </label>
            {/* The currency is fixed once onboarding ends (owner, 2026-12-09; both APIs refuse a
                change): said in red beside the label, not in a box (the user, 2026-12-11). */}
            {!currencyLocked && (
              <span className="field-label-note" id="entity-currency-note">
                You cannot change currency after set up is complete.
              </span>
            )}
          </div>
          <MintySelect
            id="entity-currency"
            value={s.currency}
            onChange={(v) => upd("currency", v)}
            options={currencyOptions}
            placeholder="Select a currency"
            required
            invalid={!!messageFor("entity-currency")}
            ariaDescribedBy={
              messageFor("entity-currency")
                ? "entity-currency-error"
                : currencyLocked
                  ? "entity-currency-locked"
                  : "entity-currency-note"
            }
            searchable
            disabled={currencyLocked}
          />
          {messageFor("entity-currency") && (
            <div className="field-required" id="entity-currency-error">
              {messageFor("entity-currency")?.message}
            </div>
          )}
        </div>
        <PhoneField
          id="entity-phone"
          phone={s.phone}
          phoneCountry={s.phoneCountry}
          country={s.country}
          dial={dial}
          onChange={(v) => set({ entity: { ...s, ...v } })}
        />
        <div className={"field" + (emailShown ? " field-error" : "")}>
          <label htmlFor="entity-email">
            Business Email <span className="field-optional">(optional)</span>
          </label>
          <input
            {...businessEmail.props}
            id="entity-email"
            name="email"
            placeholder="Please enter your business email"
            value={s.email}
            aria-invalid={emailShown || undefined}
            aria-describedby={emailShown ? "entity-email-error" : undefined}
            onBlur={() => setEmailTouched(true)}
          />
          {businessEmail.rejected && (
            <div className="field-required" role="status">
              {EMAIL_ASCII_HINT}
            </div>
          )}
          {emailShown && (
            <div className="field-required" id="entity-email-error">
              That email address doesn&apos;t look right.
            </div>
          )}
        </div>
      </div>
      <div className="cta-stack">
        <button
          className="btn btn-primary btn-block btn-jelly"
          disabled={!canNext || saving}
          // A press leaves focus where it is. Blurring the email on mousedown drew its message,
          // pushed this button down under the pointer, and the click never landed; handleNext
          // says what is wrong and moves focus itself.
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleNext}
        >
          {saving ? "Saving…" : "Save & Next"}
        </button>
        {gateReason ? (
          <div className="step-reminder" role="note">
            <Icon.Info />
            {gateReason}
          </div>
        ) : null}
        <SaveExitLink saveAndExit={saveAndExit} submitFn={submitEntity} disabled={saving} />
        <button className="btn-link-center" onClick={cancelWithoutSaving}>
          Cancel without saving
        </button>
      </div>
    </>
  );
}

export function StepSelectModule({
  state,
  set,
  next,
  back,
  submitModule,
  modulePlans,
  token,
  saveAndExit,
}: Pick<
  StepProps,
  "state" | "set" | "next" | "back" | "submitModule" | "modulePlans" | "token" | "saveAndExit"
>) {
  const sel = state.modules.filter((id) => MODULES.some((m) => m.id === id));
  // No per-card price lookup any more: the cards carry a trial status, not a figure,
  // and the ONE price on this step is the summary's "After trial" tile. It reads the
  // live catalog through priceSelection(), so there is nothing left here to drift.
  // Multi-select toggle: clicking a card adds or removes it from the
  // selection. Continue is gated on sel.length > 0 so users must pick at
  // least one — both can be picked together for a full setup.
  // The celebration is a MOMENT fired by the click that completes the pair: confetti
  // bursts out from behind the pair's two top corners (where 01-B draws its two bursts)
  // and is gone. `n` keys the pieces, so every completion remounts them for a fresh
  // burst; re-entering the step with both already picked shows nothing. The corners are
  // read off the CARDS at that click — not the grid, which is wider than the pair.
  const gridRef = useRef<HTMLDivElement>(null);
  const [burst, setBurst] = useState<{ n: number; origins: BurstOrigin[] } | null>(null);
  const pick = (id: ModuleId) => {
    const next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    set({ modules: next });
    const cardEls = gridRef.current?.querySelectorAll(".mp-card");
    if (next.length === MODULES.length && cardEls && cardEls.length >= 2) {
      const left = cardEls[0].getBoundingClientRect();
      const right = cardEls[cardEls.length - 1].getBoundingClientRect();
      const inset = 10;
      // Angles in screen degrees (0 = right, 90 = down). Side by side, each corner fans
      // outward and up. Stacked (mobile) there is no room outside the cards, so each
      // fans inward across its own card instead, and only as far as the screen allows.
      const stacked = right.top >= left.bottom;
      const reach = stacked ? Math.min(440, window.innerWidth * 0.85) : undefined;
      const origins: BurstOrigin[] = stacked
        ? [
            { x: left.left + inset, y: left.top + inset, from: 280, to: 380, reach },
            { x: right.right - inset, y: right.top + inset, from: 160, to: 260, reach },
          ]
        : [
            { x: left.left + inset, y: left.top + inset, from: 165, to: 290 },
            { x: right.right - inset, y: right.top + inset, from: 250, to: 375 },
          ];
      setBurst((b) => ({ n: (b?.n ?? 0) + 1, origins }));
    }
  };
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const [billingOpen, setBillingOpen] = useState(false);
  // Remove on the card (the user, 2026-12-21): asks first, then takes this entity off the card.
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const busy = saving;

  // What the billing sheet will quote. Computed from the same helper as the summary beside
  // it, so the dialog can't name a figure the page has already contradicted.
  const priced = pricedRows(modulePlans, sel);
  const pricing = priced.length > 0 ? priceSelection(modulePlans, priced) : null;

  // "30 days", from the SERVER's trial_period_days rather than the words. The card, the
  // intro and the footnote all print it, and three hardcoded thirties are three places
  // that keep saying thirty after billing_policy is tuned to something else.
  // DAYS, not trialPeriodLabel(). That helper turns 30 into "1 month" — right for the
  // billing sheet, where the term is being quoted as the interval it will bill in, and
  // wrong here: this step's copy is written in days throughout ("30-day free trial",
  // "30 days free trial"), and a card reading "1 month free trial" beside a footnote
  // promising 30 days invites the reader to work out whether they are the same offer.
  // Still the SERVER's number, so tuning billing_policy moves all three strings.
  const trialDays = Number(modulePlans?.trial_period_days || 30);
  const trialDaysLabel = trialDays + " days"; // "30 days free trial"  (the card)

  /* THE CARD THIS ENTITY IS CONFIRMED ON — not "a card the payer owns".
   *
   * This row used to read the payer's wallet and print their ACCOUNT DEFAULT, which made
   * a card appear here the moment the payer had one anywhere, for any company, agreed to
   * or not. Two things were wrong with that, and they compound:
   *
   *   - It printed BEFORE consent. Saving a card is not agreeing to be billed on it, and
   *     the row reads as a statement that this entity is set up when it is not.
   *   - It printed the WRONG CARD. Nomination is per entity; the account default is a
   *     different card as soon as the payer has two, so the row could name a card this
   *     company was never going to be charged on.
   *
   * Both are answered by the same source: `/onboarding/payment-method` returns the
   * nominated card and the consent flag together, and the row shows a card only when it
   * has both. No consent, or nothing nominated, and it offers "Add card" — which is the
   * truth in either case.
   *
   * Re-read after the billing dialog reports a confirmation, which is the only thing on
   * this step that can change the answer. */
  const [savedCard, setSavedCard] = useState<PaymentMethod | null>(null);
  // Bumped after a card is saved so the wallet is re-read.
  const [cardEpoch, setCardEpoch] = useState(0);
  // Loading is DERIVED, not stored: there is something to wait for exactly when there
  // is an entity to ask about and the answer has not come back yet. That gives the
  // first paint the placeholder rather than "Add card" (see the note on the row), and
  // a step with no entity is never left waiting -- without a state flag set from inside
  // the effect. A re-read resets `cardAnswered` in the same click that bumps the epoch,
  // so the row does not flicker through the old answer on the way to the new one.
  const canAskAboutCard = !!token && !!state?.entity?.id;
  const [cardAnswered, setCardAnswered] = useState(false);
  const cardLoading = canAskAboutCard && !cardAnswered;
  useEffect(() => {
    if (!token || !state?.entity?.id) return;
    let live = true;
    fetchBillingStatus(token, state.entity.id)
      .then((res) => {
        if (!live) return;
        setSavedCard(res?.has_billing_consent ? res.card || null : null);
      })
      // Silent: a payer with no Stripe customer yet is the ordinary case on this step,
      // not an error, and the row simply offers "Add card" instead.
      .catch(() => {})
      .finally(() => {
        if (live) setCardAnswered(true);
      });
    return () => {
      live = false;
    };
  }, [token, state?.entity?.id, cardEpoch]);

  /* REMOVING THE CARD UNDOES THE CONFIRMATION (the user, 2026-12-21). Adding a card here records
   * consent, and that is what makes the trial continue after it ends; Remove takes this entity
   * off the card again (`/billing/withdraw`), so the trial lapses at its end like a skipped
   * sheet. The card stays on the billing account - other entities may be on it. The row is
   * re-read rather than cleared by hand, so it shows "Add card" because the server says so. */
  const removeCard = async () => {
    if (removing || !state?.entity?.id) return;
    setRemoving(true);
    try {
      await withdrawBilling(token, state.entity.id);
      setRemoveOpen(false);
      setCardAnswered(false);
      setCardEpoch((n) => n + 1);
      toast.success("Card removed. Your free trial will end when it runs out.");
    } catch (err) {
      toast.error(
        err instanceof BillingError ? err.message : "Couldn't remove the card. Please try again.",
      );
    } finally {
      setRemoving(false);
    }
  };

  /**
   * Save & Next — the only way forward, and the only route to billing.
   *
   * Card and consent are asked for ON THE WAY OUT of this step rather than from a button
   * of their own: the subscription card beside the modules has already stated the term,
   * the amount and the date, so the dialog is the signature at the bottom of a page the
   * payer has just read.
   *
   * ORDER MATTERS. The module selection is saved FIRST, before the dialog opens. The
   * dialog quotes a price for the modules picked, and consent recorded against a
   * selection that was never persisted would be consent to something the entity does
   * not have.
   *
   * CONSENT REMAINS OPTIONAL. It decides how the trial ENDS — converts to paid, or
   * lapses — not whether it can start, so dismissing the dialog still advances the step.
   * A payer who skips it finishes onboarding and gets the full trial; it just runs out
   * at the end of the term instead of continuing. That is why the dismissal path calls
   * next() rather than stranding them here: the modules are already saved, and a second
   * press of Save & Next would only reopen a dialog they just declined.
   */
  /* SAVE & NEXT DOES NOT ASK ABOUT BILLING. It saves the modules and moves on, whether or
   * not there is a card on file, because the card is optional at this step.
   *
   * This used to open the billing sheet whenever consent was missing, which made a card the
   * price of reaching step 3. The sheet is now reached deliberately, from "Add card" in the
   * summary beside these cards, or later from the All Set step. Anyone restoring the prompt
   * here should know they are also restoring the need for an escape out of it. */
  const handleNext = async () => {
    if (sel.length === 0 || busy) return;
    if (typeof submitModule === "function") {
      setSaving(true);
      const result = await submitModule();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };

  // The step is one column, and the column has two widths: the two cards on their own,
  // or the cards plus the summary panel. Everything on the step tracks it, so the
  // heading and the footnote widen with the row instead of keeping an edge the cards
  // no longer have.
  const wide = sel.length > 0 ? " is-wide" : "";

  return (
    <>
      <div className={"page-head module-head" + wide}>
        <h2>Which free trial would you like to start today?</h2>
        <p>Pick the modules to try for free.</p>
      </div>
      {/* NO ⓘ BOX ON THIS STEP (the user, 2026-12-09). "Nothing is charged today" lives under the
          summary's "After trial" price (ModuleSubscriptionSummary's `.sub-tile-note`). */}
      {burst && <Confetti key={burst.n} count={80} origins={burst.origins} />}
      <div className={"module-layout" + wide}>
        <div className="module-grid module-grid-2" ref={gridRef}>
          {MODULES.map((m) => {
            const I = m.icon ? Icon[m.icon] : null;
            const on = sel.includes(m.id);
            return (
              <div
                key={m.id}
                role="radio"
                aria-checked={on}
                tabIndex={0}
                className={"module-pick" + (on ? " selected" : "")}
                onClick={() => pick(m.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    pick(m.id);
                  }
                }}
              >
                {/* The frame is the card's border: grey, or the teal gradient when picked. */}
                <div className="mp-frame">
                  <div className="mp-card" style={{ "--art-accent": m.accent } as CSSProperties}>
                    <div className="mp-art">
                      {m.img ? (
                        <img src={m.img} alt="" className="mp-img" />
                      ) : I ? (
                        <I width={72} height={72} />
                      ) : null}
                    </div>
                    <div className="mp-name">{m.title}</div>
                    {/* The card's whole status line. "Available" and "Selected" are the two
                    states this screen actually has — the price is deliberately not here
                    any more, because nothing on this step is being charged and a figure
                    beside a trial reads as one that is. It is in the summary, under
                    "After trial", where it is true. */}
                    <div className="mp-trial">
                      <span className="mp-trial-term">{trialDaysLabel} free trial</span>
                      <span className="mp-trial-state">{on ? "Selected" : "Available"}</span>
                    </div>
                    {/* What the module does, over the whole card on hover or keyboard focus.
                    Inert, so a click still lands on the card and toggles it. */}
                    <div className="mp-hover">
                      <div className="mp-title">{m.title}</div>
                      <div className="mp-desc">{m.desc}</div>
                    </div>
                  </div>
                </div>
                <div className="mp-circle" aria-hidden>
                  {on && <Icon.CheckSm />}
                </div>
              </div>
            );
          })}
        </div>
        <ModuleSubscriptionSummary
          catalog={modulePlans}
          selected={sel}
          card={savedCard}
          cardLoading={cardLoading}
          onOpenBilling={() => setBillingOpen(true)}
          onRemoveCard={() => setRemoveOpen(true)}
        />
      </div>
      <div className={"step-nav module-nav" + wide}>
        <button className="btn btn-ghost" onClick={back}>
          <Icon.ArrowLeft /> Back
        </button>
        <div className="step-actions">
          <SaveExitLink saveAndExit={saveAndExit} submitFn={submitModule} disabled={busy} />
          <button
            className="btn btn-primary"
            disabled={sel.length === 0 || busy}
            onClick={handleNext}
          >
            {saving ? (
              "Saving…"
            ) : (
              <>
                Save &amp; Next <Icon.Arrow />
              </>
            )}
          </button>
          {sel.length === 0 ? (
            <div className="step-reminder" role="note">
              <Icon.Info />
              Pick a module to continue with your registration.
            </div>
          ) : null}
        </div>
      </div>
      {billingOpen && pricing ? (
        <BillingSheet
          token={token}
          // Absent only in the standalone prototype (no token), where the sheet's first
          // call fails on the missing token before the id is ever read.
          entityId={state.entity.id ?? ""}
          moduleLabel={moduleLabelFor(sel)}
          /* WHICH CARD IS CURRENTLY BILLING THIS ENTITY, so the picker opens on it rather
             than on the payer's account default. Those are the same card until somebody
             changes one — which is exactly what the Change button above is for. */
          nominatedId={savedCard?.id}
          country={state.entity.country}
          // Closing costs nothing: the payer opened this from "Add card" and is put back
          // where they were, with the modules untouched.
          onClose={() => setBillingOpen(false)}
          /* NEITHER EXIT NAVIGATES, and `next()` here would be a bug rather than a
             convenience. This sheet is now only ever opened from "Add card", a path that
             has NOT run submitModule() — advancing from it would land on step 3 with the
             module selection unsaved. Save & Next is the only thing that moves the wizard,
             because it is the only thing that saves first. */
          onDone={() => {
            setBillingOpen(false);
            // Re-read the wallet: the card the payer just saved is what the summary's
            // Payment method row should now name.
            setCardAnswered(false);
            setCardEpoch((n) => n + 1);
            // No toast: the sheet's "<Module> Activated" has just said it (the user, 2026-12-22).
          }}
        />
      ) : null}
      {removeOpen ? (
        <ConfirmDialog
          title="Remove this card?"
          confirmLabel="Remove"
          confirmTone="red"
          busy={removing}
          onConfirm={() => void removeCard()}
          onBack={() => setRemoveOpen(false)}
        >
          <p className="mw-dialog-body">
            Your free trial will end when it runs out instead of continuing on this card. The card
            stays on your billing account.
          </p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

// --- Step 3: Connect to Xero ---
export function StepConnectXero({
  state,
  next,
  back,
  connectXero,
  disconnectXero,
  xeroMismatch,
  clearXeroMismatch,
  xeroChoose,
  clearXeroChoose,
  xeroConflict,
  clearXeroConflict,
  xeroCurrency,
  clearXeroCurrency,
  releaseXeroConflict,
  saveAndExit,
}: {
  /** Accounting Setup's "Accounting setup · N of M" line: X1 is one of step 4's screens. */
} & Pick<
  StepProps,
  | "state"
  | "next"
  | "back"
  | "connectXero"
  | "disconnectXero"
  | "xeroMismatch"
  | "clearXeroMismatch"
  | "xeroChoose"
  | "clearXeroChoose"
  | "xeroConflict"
  | "clearXeroConflict"
  | "xeroCurrency"
  | "clearXeroCurrency"
  | "releaseXeroConflict"
  | "saveAndExit"
>) {
  const connected = state.xero.connected;
  const lastConnected = state.xero.lastConnected || "07 May 2026";
  const xeroEntity = state.xero.org || state.entity.name || "Your entity";
  const [disconnecting, setDisconnecting] = useState(false);
  const toast = useToast();

  // Wrong-account block from the OAuth round-trip: `xeroMismatch` holds the
  // email the user must log in with. This arrives via redirect (query param)
  // rather than a submit, so raise it from an effect — the toast is fire-and-
  // forget, so consume the mismatch immediately to stop it re-firing on every
  // re-render. This is the direct analogue of the Flask partial draining
  // get_flashed_messages() on page load.
  useEffect(() => {
    if (!xeroMismatch) return;
    toast.error(
      xeroMismatch === "unknown"
        ? "That's a different Xero account. Sign in with your onboarding email?"
        : `Hmm, that's a different Xero account. Sign in with ${xeroMismatch}?`,
    );
    if (typeof clearXeroMismatch === "function") clearXeroMismatch();
  }, [xeroMismatch, clearXeroMismatch, toast]);

  // Several unclaimed organisations: nothing was connected and nothing guessed. Same
  // fire-and-forget toast as the mismatch above; Flask's SEVERAL_UNCLAIMED_ORGS wording.
  useEffect(() => {
    if (!xeroChoose) return;
    toast.error(
      "Xero didn't say which organisation you picked, and this Xero login has more than one " +
        "linked to Minty. In Xero, disconnect Minty from the organisations this entity won't " +
        "use, then connect again.",
    );
    if (typeof clearXeroChoose === "function") clearXeroChoose();
  }, [xeroChoose, clearXeroChoose, toast]);

  // The organisation keeps its books in another currency (2026-11-24): accounts-api connected
  // nothing. Xero can't change an organisation's currency, so the modal below says what to change
  // here (step 1's currency) or which organisation to pick. A modal, not a toast (the user,
  // 2026-11-24): the sentence is long and has to be acted on; Close clears the flag.
  const currencyTitleId = "xero-currency-title";
  const closeCurrency = () => {
    if (typeof clearXeroCurrency === "function") clearXeroCurrency();
  };

  // One-org-one-company block. NOT a toast like the mismatch above: the way on is to free
  // the organisation on the company holding it, which is a real disconnect, so it is asked
  // for in a dialog and nothing happens until the person asks. A toast said the same thing
  // and could do nothing about it - and before 2026-10-09 this case did not even refuse:
  // it connected and silently unlinked the other company.
  //
  // `name` is 'unknown' when Flask could not name the company; the copy then stays generic.
  // `canMove` false (no permission there, no id came back, or not development - Flask offers
  // the move only there; owner, 2026-11-03) leaves only "disconnect it there first".
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState("");
  const conflictTitleId = "xero-conflict-title";

  const handleMove = async () => {
    if (moving || typeof releaseXeroConflict !== "function") return;
    setMoving(true);
    setMoveError("");
    const result = await releaseXeroConflict();
    // Only a failure comes back: on success the browser is already on its way to Xero.
    setMoving(false);
    if (!result?.ok) setMoveError(result?.error || "I couldn't disconnect that entity from Xero.");
  };

  const closeConflict = () => {
    if (moving) return;
    setMoveError("");
    if (typeof clearXeroConflict === "function") clearXeroConflict();
  };

  const handleDisconnect = async () => {
    if (disconnecting || typeof disconnectXero !== "function") return;
    setDisconnecting(true);
    const result = await disconnectXero();
    setDisconnecting(false);
    if (!result?.ok) {
      toast.error(result.error);
    }
  };
  return (
    <>
      <div className="page-head">
        <h2
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            justifyContent: "center",
          }}
        >
          <img
            src="/xero-logo.webp"
            alt="Xero"
            style={{
              width: 28,
              height: 28,
              borderRadius: "50%",
              objectFit: "cover",
              display: "block",
            }}
          />
          Xero Integration
        </h2>
        <p>Connect the Xero organisation this entity uses.</p>
      </div>

      <div
        className={"card status-card" + (connected ? " status-connected" : "")}
        style={{ marginTop: 16 }}
      >
        <div className="status-head">
          <div>
            <div className="card-title">Connection Status</div>
            {connected ? (
              <div className="status-meta">
                <div>
                  Last connected: <b>{lastConnected}</b>
                </div>
                <div>
                  Xero Entity: <b>{xeroEntity}</b>
                </div>
              </div>
            ) : (
              <div className="status-meta">
                <div>Not connected to Xero yet.</div>
              </div>
            )}
          </div>
          <span className={"pill-status " + (connected ? "ok" : "off")}>
            {connected ? "Connected" : "Not connected"}
          </span>
        </div>
        {connected ? (
          <div
            className="btn btn-block"
            style={{
              marginTop: 16,
              background: "var(--accent-soft)",
              color: "var(--accent-ink)",
              border: "1px solid var(--accent)",
              cursor: "default",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
            }}
            aria-disabled="true"
          >
            <Icon.Check /> Xero Connected
          </div>
        ) : null}
        {connected && (
          <>
            <button
              className="btn btn-ghost btn-block"
              style={{ marginTop: 10 }}
              onClick={handleDisconnect}
              disabled={disconnecting}
            >
              {disconnecting ? (
                "Disconnecting…"
              ) : (
                <>
                  <Icon.Link /> Disconnect from Xero
                </>
              )}
            </button>
          </>
        )}
        {!connected && (
          <button
            className="btn btn-primary btn-block"
            style={{ marginTop: 16 }}
            onClick={connectXero}
          >
            <Icon.Link /> Connect to Xero
          </button>
        )}
      </div>

      <div className="step-nav">
        <button className="btn btn-ghost" onClick={back}>
          <Icon.ArrowLeft /> Back
        </button>
        <div className="step-actions">
          <SaveExitLink saveAndExit={saveAndExit} />
          <button className="btn btn-primary" onClick={next} disabled={!connected}>
            Save &amp; Next <Icon.Arrow />
          </button>
          {!connected && (
            <div className="step-reminder" role="note">
              <Icon.Info />
              Connect to Xero to continue.
            </div>
          )}
        </div>
      </div>

      {/* The organisation picked on Xero is in use by another company. Escape
          closes it: nothing has changed yet, and the step still offers Connect. */}
      {xeroCurrency && (
        <ModalFrame labelledBy={currencyTitleId} onDismiss={closeCurrency} className="mw-dialog">
          {/* minty-web's NoticeDialog: ConfirmDialog with one button, as the conflict's Close. */}
          <div className="mw-dialog-head">
            <div className="mw-dialog-head-text">
              <h2 id={currencyTitleId} className="mw-dialog-title">
                Xero wasn&apos;t connected
              </h2>
              {state.entity.name && (
                <p className="mw-dialog-entity">
                  Entity
                  <b>{state.entity.name}</b>
                </p>
              )}
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/minty-dont.png" alt="" className="mw-dialog-figure" />
          </div>
          <p className="mw-dialog-body">
            {`${xeroCurrency.org || "That Xero organisation"} uses ${xeroCurrency.xeroCurrency} in Xero, but you chose ${xeroCurrency.expected} for this entity, so it wasn't connected. Change the currency to ${xeroCurrency.xeroCurrency} in step 1, or connect a Xero organisation that uses ${xeroCurrency.expected}.`}
          </p>
          <div className="mw-dialog-actions is-single">
            <button type="button" className="mw-dialog-btn is-teal" onClick={closeCurrency}>
              Close
            </button>
          </div>
        </ModalFrame>
      )}

      {xeroConflict && (
        <ModalFrame
          labelledBy={conflictTitleId}
          busy={moving}
          onDismiss={closeConflict}
          className="mw-dialog"
        >
          {/* Title and company in their own column, Minty beside them - minty-web's
              ConfirmDialog, which this dialog follows. */}
          <div className="mw-dialog-head">
            <div className="mw-dialog-head-text">
              <h2 id={conflictTitleId} className="mw-dialog-title">
                That Xero organisation is taken
              </h2>
              {xeroConflict.name !== "unknown" && (
                <p className="mw-dialog-entity">
                  Entity
                  <b>{xeroConflict.name}</b>
                </p>
              )}
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/assets/minty-dont.png" alt="" className="mw-dialog-figure" />
          </div>
          <p className="mw-dialog-body">
            {xeroConflict.name === "unknown"
              ? "That Xero organisation is already connected to another entity, and a Xero organisation can only be linked to one entity at a time."
              : `That Xero organisation is already connected to ${xeroConflict.name}, and a Xero organisation can only be linked to one entity at a time.`}
          </p>
          <p className="mw-dialog-body">
            {xeroConflict.canMove
              ? `I can disconnect it from ${xeroConflict.name === "unknown" ? "that entity" : xeroConflict.name} and take you back to Xero to connect it to ${state.entity.name || "this company"} instead.`
              : `Disconnect it from ${xeroConflict.name === "unknown" ? "that entity" : xeroConflict.name} first (an accountant or admin there can do that in its settings), then connect ${state.entity.name || "this company"} again.`}
          </p>
          {moveError && (
            <p className="mw-dialog-error" role="alert">
              {moveError}
            </p>
          )}
          <div className={"mw-dialog-actions" + (xeroConflict.canMove ? "" : " is-single")}>
            {xeroConflict.canMove && (
              <button
                type="button"
                className="mw-dialog-btn is-grey"
                onClick={closeConflict}
                disabled={moving}
              >
                Go back
              </button>
            )}
            <button
              type="button"
              className={"mw-dialog-btn " + (xeroConflict.canMove ? "is-orange" : "is-teal")}
              onClick={xeroConflict.canMove ? handleMove : closeConflict}
              disabled={moving}
              aria-busy={moving || undefined}
            >
              {xeroConflict.canMove ? (moving ? "Moving…" : "Move it here") : "Close"}
            </button>
          </div>
        </ModalFrame>
      )}
    </>
  );
}

/**
 * What to count, said by Minty beside the cat (user, 2026-12-21): the Opening Balance step's info
 * box moved into the cat's speech bubble (`useContactTip`), open on arrival. Module-level, so the
 * cat is handed the same node every render.
 */
const OPENING_TIP = (
  <>
    Count the cash in your petty cash box at the start of that day and enter it here. Minty tracks
    every expense and top-up from this amount.
    <OpeningVideoLink />
  </>
);

export function StepSalesSetting({
  state,
  set,
  next,
  back,
  submitSalesMethods,
  submitOpeningBalance,
  skipOpeningBalance,
  saveAndExit,
  pettySub,
  setPettySub,
}: Pick<
  StepProps,
  "state" | "set" | "next" | "back" | "submitSalesMethods" | "submitOpeningBalance" | "saveAndExit"
> &
  Partial<Pick<StepProps, "pettySub" | "setPettySub" | "skipOpeningBalance">>) {
  // Two sub-steps (owner, 2026-11-18): Sales, then Opening Balance - each its own page. The wizard
  // holds which one shows (its side menu lists both); on its own the step starts on Sales.
  const [ownSub, setOwnSub] = useState<PettySub>("sales");
  const sub = pettySub ?? ownSub;
  const setSub = (to: PettySub) => {
    (setPettySub ?? setOwnSub)(to);
    if (typeof window !== "undefined") window.scrollTo?.({ top: 0 });
  };
  // The lists follow the business type (owner, 2026-11-11): Restaurant & Food keeps Electronic and
  // Delivery; a retail shop, a service or a general business has one Non-cash list (sent as
  // electronic). A company from before the question (no type) keeps both. Owner, 2026-11-17 (Figma
  // 464:73 row 2): only the lists whose sales account is ticked show, and Cash is a card.
  const nonCash = isNonCash(accountingOf(state).businessType);
  const ticks = salesTicksOf(accountingOf(state));
  // A ticked Electronic / Delivery account with no method (the user, 2026-12-11): nothing red on
  // open; a refused Save & Next (or a blocked jump ahead) says it under the list, and the line goes
  // as soon as one is added. Save & Exit still saves an empty list.
  const missingMethods = missingSalesMethods(state);
  const [showMethodErrors, setShowMethodErrors] = useState(false);
  const methodError = (kind: "electronic" | "delivery") =>
    showMethodErrors && missingMethods.includes(kind) ? NO_METHODS[kind] : undefined;
  const refuseMissingMethods = () => {
    setShowMethodErrors(true);
    const title = missingMethods[0] === "delivery" ? "Delivery" : "Electronic";
    requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(`[data-method-list="${title}"]`);
      card?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      card?.querySelector("input")?.focus({ preventScroll: true });
    });
  };
  // Save everything on this step: sales methods AND the opening balance/date.
  // submitOpeningBalance no-ops when the balance is empty, so a blank balance
  // never blocks Save & Next / Save & Exit — we persist whatever's filled in.
  // completeOnboarding re-submits the opening balance later; that's idempotent.
  const stepSubmit = async (): Promise<Result> => {
    const methodsResult = await submitSalesMethods();
    if (!methodsResult?.ok) return methodsResult;
    if (typeof submitOpeningBalance === "function") {
      const balanceResult = await submitOpeningBalance();
      if (!balanceResult?.ok) return balanceResult;
    }
    return { ok: true };
  };
  const p = state.pettyCash;
  const upd = <K extends keyof PettyCashForm>(k: K, v: PettyCashForm[K]) =>
    set({ pettyCash: { ...p, [k]: v } });
  const balanceRef = useRef<HTMLDivElement>(null);
  // Currency registry for the amount prefix — entity.currency is a uuid.
  const [currencyRegistry, setCurrencyRegistry] = useState<CurrencyRow[]>([]);
  // The opening balance is typed in the company currency's places (JPY takes whole amounts).
  const balanceDecimals = currencyDecimals(state.entity.currency, currencyRegistry);
  useEffect(() => {
    let cancelled = false;
    fetchCurrencies().then((list) => {
      if (!cancelled) setCurrencyRegistry(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const [showBalanceError, setShowBalanceError] = useState(false);
  // Commas as it is typed, the currency's places padded on blur
  // (@minty/shared/amountInput); a number rehydrated from the backend shows padded.
  const balanceInput = useAmountInput({
    value:
      typeof p.openingBalance === "number"
        ? formatAmount(p.openingBalance, balanceDecimals)
        : (p.openingBalance ?? ""),
    decimals: balanceDecimals,
    onValue: (v) => {
      upd("openingBalance", v);
      if (v !== "") setShowBalanceError(false);
    },
  });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const balanceEmpty =
    p.openingBalance === undefined ||
    p.openingBalance === null ||
    String(p.openingBalance).trim() === "";

  // Server-authoritative "today" in Hong Kong time: the opening date's default. A later day may be
  // chosen (the user, 2026-12-12: the first report then opens on it). Falls back to an HK date
  // derived in the browser if the server call fails (the raw browser timezone isn't trusted).
  const [serverToday, setServerToday] = useState("");
  const [serverTimeSettled, setServerTimeSettled] = useState(false);
  const hkTodayFallback = (() => {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date());
    } catch {
      // Intl without the HK zone: fall back to the browser's own local date.
      return toIsoDate(new Date());
    }
  })();
  const openingToday = serverToday || hkTodayFallback;
  useEffect(() => {
    let cancelled = false;
    fetch(urlFor(`/api/onboarding/server-time`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d && d.today) setServerToday(d.today);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setServerTimeSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // The default opening date is the SERVER's today (the same day that caps it), never the
  // browser's: it is filled once the server has answered (or failed, then Hong Kong's date
  // from the browser), and only when no date is there yet -- one the user picked or a saved
  // draft brought back is kept. Reads the latest state, so a resume that lands first wins.
  useEffect(() => {
    if (!serverTimeSettled) return;
    set((prev) =>
      prev.pettyCash.openingDate
        ? {}
        : { pettyCash: { ...prev.pettyCash, openingDate: openingToday } },
    );
  }, [serverTimeSettled]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onBlocked = () => {
      // the wizard refused to go past step 5: a ticked list with no method first (its page), else
      // the balance (the page that asks it)
      if (missingMethods.length) {
        (setPettySub ?? setOwnSub)("sales");
        refuseMissingMethods();
        return;
      }
      (setPettySub ?? setOwnSub)("opening");
      setShowBalanceError(true);
      requestAnimationFrame(() => {
        if (balanceRef.current) {
          balanceRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
          const input = balanceRef.current.querySelector("input");
          if (input) input.focus({ preventScroll: true });
        }
      });
    };
    window.addEventListener("onb-validation-blocked", onBlocked);
    return () => window.removeEventListener("onb-validation-blocked", onBlocked);
    // again when the empty lists change (the setters are stable)
  }, [missingMethods.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sales' Save & Next: the methods saved, then the Opening Balance page.
  const salesNext = async () => {
    if (saving) return;
    if (missingMethods.length) {
      refuseMissingMethods();
      return;
    }
    setSaving(true);
    const result = await submitSalesMethods();
    setSaving(false);
    if (!result?.ok) {
      toast.error(result.error);
      return;
    }
    setSub("opening");
  };

  // "Skip for now" (owner, 2026-11-26): the balance stays not set - the first petty cash report
  // asks for it - and the wizard moves on. A refusal says why and stays.
  const [skipping, setSkipping] = useState(false);
  const skipOpening = async () => {
    if (!skipOpeningBalance || skipping || saving) return;
    setSkipping(true);
    const result = await skipOpeningBalance();
    setSkipping(false);
    if (!result?.ok) {
      toast.error(result.error);
      return;
    }
    next();
  };

  const tryNext = async () => {
    if (balanceEmpty) {
      setShowBalanceError(true);
      requestAnimationFrame(() => {
        if (balanceRef.current) {
          balanceRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
          const input = balanceRef.current.querySelector("input");
          if (input) input.focus({ preventScroll: true });
        }
      });
      return;
    }
    setShowBalanceError(false);
    if (saving) return;
    // Save everything on this step (sales methods + opening balance/date).
    if (typeof submitSalesMethods === "function") {
      setSaving(true);
      const result = await stepSubmit();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };
  const DEFAULT_ELECTRONIC = [
    "Visa",
    "Alipay",
    "WeChat Pay",
    "Mastercard",
    "UnionPay",
    "Amex",
    "Octopus",
    "PayMe",
    "JCB",
  ];
  // Flask's own default set and catalogue names, so Auto Fill links the existing catalogue
  // rows instead of minting near-duplicates. Nothing is pre-seeded: both lists start empty
  // on a new company and only this button fills them.
  const DEFAULT_DELIVERY = ["Foodpanda", "Keeta", "OpenRice"];
  // A retail shop, a service or a general business: the cards and wallets it takes (owner, 2026-11-11),
  // bank transfers first (owner, 2026-11-17).
  const DEFAULT_NON_CASH = [
    "Bank Transfer",
    "Visa",
    "Mastercard",
    "UnionPay",
    "Amex",
    "Alipay",
    "WeChat Pay",
    "Octopus",
    "PayMe",
    "JCB",
  ];
  // Auto Fill fills only the lists shown (the ticked sales accounts).
  const defaults = {
    electronic: ticks.electronic ? (nonCash ? DEFAULT_NON_CASH : DEFAULT_ELECTRONIC) : [],
    delivery: ticks.delivery ? DEFAULT_DELIVERY : [],
  };
  const anyList = ticks.electronic || ticks.delivery;
  const todayIso = toIsoDate(new Date());
  const sameList = (a: string[], b: string[]) =>
    a.length === b.length && a.every((x, i) => x === b[i]);
  const isAutofilled =
    anyList &&
    (!ticks.electronic || sameList(p.electronicMethods || [], defaults.electronic)) &&
    (!ticks.delivery || sameList(p.deliveryMethods || [], defaults.delivery));

  // Auto Fill's nudge (owner, 2026-11-26): with nothing added and Auto Fill not pressed for 5 s, a
  // shimmer runs across the button every few seconds. A click on it or the first method added stops
  // it for good on this visit; a page that opens with methods never starts it.
  const listsEmpty =
    anyList &&
    (!ticks.electronic || (p.electronicMethods || []).length === 0) &&
    (!ticks.delivery || (p.deliveryMethods || []).length === 0);
  const [nudgeOff, setNudgeOff] = useState(false);
  const [nudgeDue, setNudgeDue] = useState(false);
  const nudgeWaits = sub === "sales" && listsEmpty && !nudgeOff;
  useContactTip(sub === "opening" ? OPENING_TIP : null);
  useEffect(() => {
    if (!nudgeWaits) return;
    const t = setTimeout(() => setNudgeDue(true), 5000);
    return () => clearTimeout(t);
  }, [nudgeWaits]);
  const shimmer = nudgeDue && nudgeWaits;

  const resetDefaults = () => {
    setNudgeOff(true);
    if (isAutofilled) {
      set({
        pettyCash: {
          ...p,
          electronicMethods: [],
          deliveryMethods: [],
        },
      });
      return;
    }
    set({
      pettyCash: {
        ...p,
        electronicMethods: [...defaults.electronic],
        deliveryMethods: [...defaults.delivery],
        openingDate: openingToday || todayIso,
      },
    });
  };
  // One sentence, and one box for the rest (owner, 2026-11-26).
  const subtitle = "Add the payment and delivery channels you accept.";
  const note = anyList
    ? "Only the sales accounts you ticked in Accounting Setup are listed here. These become the fields on your daily report."
    : "Only Sales - Cash is ticked in Accounting Setup, so there is nothing to add here. Tick Sales - Electronic Payment or Sales - Delivery there to add methods.";
  const openingPage = (
    <>
      <div className="page-head">
        <h2>Petty Cash Opening Balance</h2>
        <p>Tell Minty how much cash you&apos;re starting with.</p>
      </div>
      <div className="pc-stack">
        <div
          className={"pc-card" + (showBalanceError && balanceEmpty ? " is-error" : "")}
          ref={balanceRef}
        >
          <div className="pc-field">
            <div className="pc-sub" id="opening-date-label">
              Start date
            </div>
            <DatePicker
              id="opening-date"
              aria-labelledby="opening-date-label opening-date"
              todayTag={false}
              value={p.openingDate || ""}
              onChange={(v) => upd("openingDate", v)}
              placeholder="Select a date"
            />
          </div>
          <div className={"pc-field" + (showBalanceError && balanceEmpty ? " field-error" : "")}>
            <label className="pc-sub" htmlFor="opening-balance-amount">
              Cash in your petty cash box on that day
              <span className="req" aria-hidden>
                *
              </span>
              <span className="sr-only"> (required)</span>
            </label>
            <div className="field">
              <div className="input-prefix">
                <div className="prefix">
                  {currencyCode(state.entity.currency, currencyRegistry)}
                </div>
                <input
                  id="opening-balance-amount"
                  placeholder={balanceDecimals > 0 ? `0.${"0".repeat(balanceDecimals)}` : "0"}
                  aria-required="true"
                  {...balanceInput}
                />
              </div>
            </div>
            {showBalanceError && balanceEmpty && (
              <div className="field-required">I&apos;ll need a starting balance here.</div>
            )}
          </div>
        </div>
      </div>

      <StepNav
        back={() => setSub("sales")}
        saveAndExit={saveAndExit}
        stepSubmit={stepSubmit}
        tryNext={tryNext}
        saving={saving || skipping}
        skip={skipOpeningBalance ? { onSkip: () => void skipOpening(), busy: skipping } : undefined}
      />
    </>
  );
  const salesPage = (
    <>
      <div className="page-head">
        <h2>Type of sales method of your entity</h2>
        <p>{subtitle}</p>
      </div>
      {anyList && (
        <div className="autofill-row pc-autofill-row">
          <AutofillButton
            active={isAutofilled}
            shimmer={shimmer}
            onClick={resetDefaults}
            label={isAutofilled ? "Clear auto-filled methods" : "Auto fill default settings"}
          />
        </div>
      )}

      <div className="pc-stack">
        <InfoBox>{note}</InfoBox>
        {ticks.electronic && (
          <MethodList
            // named after its sales account (owner, 2026-11-17): Electronic for every business
            title="Electronic"
            account="Sales - Electronic Payment"
            placeholder="Enter payment method name"
            methods={p.electronicMethods || []}
            error={methodError("electronic")}
            autoFilled={isAutofilled}
            onAdd={(name) => {
              setNudgeOff(true);
              upd("electronicMethods", [...(p.electronicMethods || []), name]);
            }}
            onChange={(list) => upd("electronicMethods", list)}
          />
        )}

        {ticks.delivery && (
          <MethodList
            title="Delivery"
            account="Sales - Delivery"
            glyph="delivery"
            placeholder="Enter delivery method name"
            methods={p.deliveryMethods || []}
            error={methodError("delivery")}
            autoFilled={isAutofilled}
            onAdd={(name) => {
              setNudgeOff(true);
              upd("deliveryMethods", [...(p.deliveryMethods || []), name]);
            }}
            onChange={(list) => upd("deliveryMethods", list)}
          />
        )}

        {ticks.cash && (
          <div className="pc-cash-card">
            <span className="pc-method-badge is-cash" aria-hidden>
              <Icon.Payments />
            </span>
            <span className="pc-method-heading">
              <span className="method-title">Cash</span>
              <span className="pc-method-sub">
                For your Sales - Cash account · Nothing to add: your daily report asks for one cash
                total.
              </span>
            </span>
          </div>
        )}
      </div>

      <StepNav
        back={back}
        saveAndExit={saveAndExit}
        stepSubmit={submitSalesMethods}
        tryNext={salesNext}
        saving={saving}
      />
    </>
  );
  if (sub === "opening") return openingPage;
  return salesPage;
}

// --- The account-code lists' info box (owner, 2026-11-26) ---
// Above Petty Cash's and Payment Request's account-code lists: where the list comes from, and - when
// both modules are chosen - that the other module keeps a list of its own.
function codesNoteText(module: "pettyCash" | "bills", modules: ModuleId[]): string {
  const both = modules.includes("pettyCash") && modules.includes("bills");
  return module === "pettyCash"
    ? "These come from your Accounting Setup list. Tick the ones staff can choose when they add a petty cash expense." +
        (both ? " Payment Request has its own list, so you can pick differently there." : "")
    : "These come from your Accounting Setup list. Tick the ones staff can choose when they add a payment request." +
        (both ? " Petty Cash has its own list." : "");
}
function CodesNote({ module, modules }: { module: "pettyCash" | "bills"; modules: ModuleId[] }) {
  return <InfoBox>{codesNoteText(module, modules)}</InfoBox>;
}

// --- Step 6 for Minty on its own: Petty Cash's account codes (owner, 2026-11-18) ---
// Which of step 4's expense accounts appear when someone adds a petty cash expense - the list
// Payment Request Settings has for payment requests (StepBills). Ticked as the sheet set them; at
// least one stays ticked (the API refuses none too).
export function StepPettyCodes({
  state,
  set,
  next,
  back,
  accountOptions,
  submitPettyCodes,
  saveAndExit,
  returnToStep,
  reloadPettyCodes,
  token,
}: Pick<
  StepProps,
  | "state"
  | "set"
  | "next"
  | "back"
  | "accountOptions"
  | "submitPettyCodes"
  | "saveAndExit"
  | "returnToStep"
  | "reloadPettyCodes"
  | "token"
>) {
  const p = state.pettyCash;
  const [adding, setAdding] = useState(false);
  // The account just added in the pop-up: the list is read again (the ticks kept), then it is ticked.
  const added = async (code: string) => {
    setAdding(false);
    await reloadPettyCodes();
    set((prev) => {
      const pc = prev.pettyCash.pettyCodes || { all: false, selected: {} };
      return {
        pettyCash: {
          ...prev.pettyCash,
          pettyCodes: { ...pc, selected: { ...(pc.selected || {}), [code]: true } },
        },
      };
    });
  };
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const toast = useToast();
  const listRef = useRef<HTMLDivElement>(null);
  const codes = ((accountOptions || {}).petty || []).map((e) => e.code);
  const labels = Object.fromEntries(
    ((accountOptions || {}).petty || []).map((e) => [
      e.code,
      e.name ? `${e.code} · ${e.name}` : e.code,
    ]),
  );
  const pc = p.pettyCodes || { all: false, selected: {} };
  const codeOn = (c: string) =>
    pc.all !== false ? (pc.selected || {})[c] !== false : (pc.selected || {})[c] === true;
  const noneTicked = codes.length > 0 && !codes.some(codeOn);

  const tryNext = async () => {
    if (saving) return;
    if (noneTicked) {
      setShowErrors(true);
      requestAnimationFrame(() =>
        listRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }),
      );
      return;
    }
    setShowErrors(false);
    setSaving(true);
    const result = await submitPettyCodes();
    setSaving(false);
    if (!result?.ok) {
      toast.error(result.error);
      return;
    }
    next();
  };

  return (
    <>
      <div className="pc-stack" ref={listRef}>
        <CodesNote module="pettyCash" modules={state.modules} />
        <AccountCodesCard
          codes={codes}
          labels={labels}
          value={pc}
          onChange={(v) => set({ pettyCash: { ...p, pettyCodes: v } })}
          searchLabels={false}
          labelAria={false}
          bodyStyle={{ display: "block" }}
          empty="No expense accounts yet. Add one with + Add account below."
          header={
            <div
              className="method-head method-head-static"
              style={{ flexDirection: "column", alignItems: "center", textAlign: "center", gap: 6 }}
            >
              <div className="method-title">
                Petty Cash Account Code
                <span className="req" aria-hidden>
                  *
                </span>
              </div>
            </div>
          }
        />
        {showErrors && noneTicked && (
          <div className="field-required" role="alert">
            Pick at least one account code.
          </div>
        )}
        {adding ? (
          <AddAccountDialog
            token={token}
            entityId={state.entity.id || ""}
            onClose={() => setAdding(false)}
            onAdded={(code) => void added(code)}
          />
        ) : null}
        <div className="acc-add-row">
          <button
            type="button"
            className="btn btn-ghost acc-add-btn"
            onClick={() => setAdding(true)}
          >
            + Add account
          </button>
          <button type="button" className="acc-settings-link" onClick={() => returnToStep(4)}>
            Go to Account Settings
          </button>
        </div>
      </div>

      <StepNav
        back={back}
        saveAndExit={saveAndExit}
        stepSubmit={submitPettyCodes}
        tryNext={tryNext}
        saving={saving}
      />
    </>
  );
}

export function StepAccountCode({
  state,
  set,
  next,
  back,
  accountOptions,
  submitAccountCodes,
  saveAndExit,
}: Pick<
  StepProps,
  "state" | "set" | "next" | "back" | "accountOptions" | "submitAccountCodes" | "saveAndExit"
>) {
  const stepSubmit = submitAccountCodes;
  const p = state.pettyCash;
  // On the Xero path (owner, 2026-11-11) step 4 chose the expense accounts (X3): this step maps only
  // the daily-closing accounts, and Cash Sales only for a company with cash sales.
  const mappingOnly = accountingOf(state).mode === "xero";
  const cashSales = accountingOf(state).usesSalesCash !== false;
  const upd = <K extends keyof PettyCashForm>(k: K, v: PettyCashForm[K]) =>
    set({ pettyCash: { ...p, [k]: v } });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const [showErrors, setShowErrors] = useState(false);

  const expenseCodesRef = useRef<HTMLDivElement>(null);
  const pcAccountRef = useRef<HTMLDivElement>(null);
  const depositAccountRef = useRef<HTMLDivElement>(null);
  const directorCodeRef = useRef<HTMLDivElement>(null);
  const cashSalesCodeRef = useRef<HTMLDivElement>(null);
  const discrepancyCodeRef = useRef<HTMLDivElement>(null);

  const opts = accountOptions || {};
  const labelsOf = (list: { label: string }[] | undefined) => (list || []).map((o) => o.label);
  const bankLabels = labelsOf(opts.bank);
  // Hide each chosen bank from the other dropdown — they can't be the same. No Cash Addition Bank
  // Account here: hidden for now, cash is added from the deposit bank (the user, 2026-12-22;
  // submitAccountCodes sends it).
  const pcBankOptions = bankLabels.filter((l) => l !== p.depositAccount);
  const depositBankOptions = bankLabels.filter((l) => l !== p.pcAccount);
  const directorLabels = labelsOf(opts.director);
  const cashSaleLabels = labelsOf(opts.cashSale);
  const discrepancyLabels = labelsOf(opts.discrepancy);
  const expenseCodes = (opts.expense || []).map((e) => e.code);
  const expenseLabels = Object.fromEntries(
    (opts.expense || []).map((e) => [e.code, e.name ? `${e.code} · ${e.name}` : e.code]),
  );

  // At least one code stays ticked (Petty Cash Settings' rule; the API refuses none with 400):
  // a petty cash expense can only use the ticked codes. No codes listed = nothing to tick.
  const ec = p.expenseCodes || { all: true, selected: {} };
  const codeOn = (c: string) =>
    ec.all !== false ? (ec.selected || {})[c] !== false : (ec.selected || {})[c] === true;
  const noCodeTicked = expenseCodes.length > 0 && !expenseCodes.some(codeOn);

  const missingFields = [
    { key: "expenseCodes", empty: !mappingOnly && noCodeTicked, ref: expenseCodesRef },
    { key: "pcAccount", empty: !p.pcAccount, ref: pcAccountRef },
    { key: "depositAccount", empty: !p.depositAccount, ref: depositAccountRef },
    { key: "directorCode", empty: !p.directorCode, ref: directorCodeRef },
    { key: "cashSalesCode", empty: cashSales && !p.cashSalesCode, ref: cashSalesCodeRef },
    { key: "discrepancyCode", empty: !p.discrepancyCode, ref: discrepancyCodeRef },
  ];

  const tryNext = async () => {
    if (saving) return;
    const firstMissing = missingFields.find((f) => f.empty);
    if (firstMissing) {
      setShowErrors(true);
      requestAnimationFrame(() => {
        const node = firstMissing.ref.current;
        if (node) node.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setShowErrors(false);
    if (typeof submitAccountCodes === "function") {
      setSaving(true);
      const result = await submitAccountCodes();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };

  return (
    <>
      <div className="page-head">
        <h2>Account Code Setting</h2>
        <p>
          {mappingOnly
            ? "The Xero accounts Petty Cash posts to."
            : "Map each cash flow to an account in your ledger."}
        </p>
      </div>

      <div className="pc-stack">
        <InfoBox>
          {(mappingOnly ? "" : codesNoteText("pettyCash", state.modules) + " ") +
            "Petty Cash Account is the Xero bank account that records petty cash; add one in Xero first if you need to. Cash Discrepancy records extra or missing cash found at the count — tips or lost receipts, for example."}
        </InfoBox>
        {!mappingOnly && (
          <>
            <div className="pc-section-head" style={{ marginTop: 0, paddingTop: 0, border: 0 }}>
              <div className="pc-section-title">
                Petty Cash Account Codes
                <span className="req" aria-hidden>
                  *
                </span>
              </div>
            </div>
            <div ref={expenseCodesRef}>
              <AccountCodesCard
                codes={expenseCodes}
                labels={expenseLabels}
                value={ec}
                onChange={(v) => upd("expenseCodes", v)}
              />
              {showErrors && noCodeTicked && (
                <div className="field-required" role="alert">
                  Pick at least one account code.
                </div>
              )}
            </div>
          </>
        )}

        <PCSection
          title="Petty Cash Account"
          cardRef={pcAccountRef}
          fields={[
            {
              label: "Select the Xero bank account that records petty cash movement",
              value: p.pcAccount || "",
              onChange: (v) => upd("pcAccount", v),
              options: pcBankOptions,
              error: showErrors && !p.pcAccount,
            },
          ]}
        />

        <PCSection
          title="Deposit Bank Account"
          cardRef={depositAccountRef}
          fields={[
            {
              label:
                "Select bank account in Xero for actual bank that your entity uses to deposit cash.",
              value: p.depositAccount || "",
              onChange: (v) => upd("depositAccount", v),
              options: depositBankOptions,
              error: showErrors && !p.depositAccount,
            },
          ]}
        />

        <PCSection
          title="Director Personal Account"
          cardRef={directorCodeRef}
          fields={[
            {
              label: "Select account code for the Advance Payment from director",
              value: p.directorCode || "",
              onChange: (v) => upd("directorCode", v),
              options: directorLabels,
              error: showErrors && !p.directorCode,
            },
          ]}
        />

        {cashSales && (
          <PCSection
            title="Cash Sales"
            cardRef={cashSalesCodeRef}
            fields={[
              {
                label: "Select account code for cash sales",
                value: p.cashSalesCode || "",
                onChange: (v) => upd("cashSalesCode", v),
                options: cashSaleLabels,
                error: showErrors && !p.cashSalesCode,
              },
            ]}
          />
        )}

        <div className="pc-section-head">
          <div className="pc-section-title">Cash Discrepancy — Other Expense</div>
        </div>
        <PCSection
          title="Discrepancy — Other Expense"
          cardRef={discrepancyCodeRef}
          fields={[
            {
              label: "Select account code to record Cash Discrepancy",
              value: p.discrepancyCode || "",
              onChange: (v) => upd("discrepancyCode", v),
              options: discrepancyLabels,
              error: showErrors && !p.discrepancyCode,
            },
          ]}
        />
      </div>

      <StepNav
        back={back}
        saveAndExit={saveAndExit}
        stepSubmit={stepSubmit}
        tryNext={tryNext}
        saving={saving}
      />
    </>
  );
}

export function StepOthers({
  state,
  set,
  next,
  back,
  accountOptions,
  submitContacts,
  createContact,
  saveAndExit,
  isLastContentStep,
}: Pick<
  StepProps,
  | "state"
  | "set"
  | "next"
  | "back"
  | "accountOptions"
  | "submitContacts"
  | "createContact"
  | "saveAndExit"
  | "isLastContentStep"
>) {
  const stepSubmit = submitContacts;
  const p = state.pettyCash;
  const upd = <K extends keyof PettyCashForm>(k: K, v: PettyCashForm[K]) =>
    set({ pettyCash: { ...p, [k]: v } });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const [showErrors, setShowErrors] = useState(false);

  const directorContactRef = useRef<HTMLDivElement>(null);
  const cashSaleContactRef = useRef<HTMLDivElement>(null);
  const discrepancyContactRef = useRef<HTMLDivElement>(null);

  const contactLabels = ((accountOptions || {}).contacts || []).map((c) => c.label);
  // A company that banks all its sales (4.2) records no cash sales: no cash-sale contact.
  const cashSales = accountingOf(state).usesSalesCash !== false;

  const missingFields = [
    { key: "directorContact", empty: !p.directorContact, ref: directorContactRef },
    ...(cashSales
      ? [{ key: "cashSaleContact", empty: !p.cashSaleContact, ref: cashSaleContactRef }]
      : []),
    { key: "discrepancyContact", empty: !p.discrepancyContact, ref: discrepancyContactRef },
  ];

  const tryNext = async () => {
    if (saving) return;
    const firstMissing = missingFields.find((f) => f.empty);
    if (firstMissing) {
      setShowErrors(true);
      requestAnimationFrame(() => {
        const node = firstMissing.ref.current;
        if (node) node.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setShowErrors(false);
    if (typeof submitContacts === "function") {
      setSaving(true);
      const result = await submitContacts();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };

  return (
    <>
      <div className="page-head">
        <h2>Contact Setup</h2>
        <p>Choose the Xero contacts Petty Cash uses.</p>
      </div>

      <div className="pc-stack">
        <InfoBox>
          {cashSales
            ? "Petty Cash records the director's account, cash sales and cash discrepancies against these contacts."
            : "Petty Cash records the director's account and cash discrepancies against these contacts."}
        </InfoBox>
        <PCSection
          title="Director's Contact"
          cardRef={directorContactRef}
          fields={[
            {
              label: "Select Director or Responsible person",
              value: p.directorContact || "",
              onChange: (v) => upd("directorContact", v),
              options: contactLabels,
              error: showErrors && !p.directorContact,
              onAddNew: createContact,
            },
          ]}
        />

        {cashSales && (
          <PCSection
            title="Cash Sales Contact"
            cardRef={cashSaleContactRef}
            fields={[
              {
                label: "Select the Customer contact for cash sales",
                value: p.cashSaleContact || "",
                onChange: (v) => upd("cashSaleContact", v),
                options: contactLabels,
                error: showErrors && !p.cashSaleContact,
                onAddNew: createContact,
              },
            ]}
          />
        )}

        <PCSection
          title="Discrepancy Contact"
          cardRef={discrepancyContactRef}
          fields={[
            {
              label: "Select the contact used to record cash discrepancies",
              value: p.discrepancyContact || "",
              onChange: (v) => upd("discrepancyContact", v),
              options: contactLabels,
              error: showErrors && !p.discrepancyContact,
              onAddNew: createContact,
            },
          ]}
        />
      </div>

      <StepNav
        back={back}
        saveAndExit={saveAndExit}
        stepSubmit={stepSubmit}
        tryNext={tryNext}
        saving={saving}
        isLastContentStep={isLastContentStep}
      />
    </>
  );
}

// --- Step 7: Bill Settings ---

export function StepBills({
  state,
  set,
  next,
  back,
  accountOptions,
  submitBills,
  saveAndExit,
  isLastContentStep,
  returnToStep,
  reloadBillCodes,
  token,
}: Pick<
  StepProps,
  | "state"
  | "set"
  | "next"
  | "back"
  | "accountOptions"
  | "submitBills"
  | "saveAndExit"
  | "isLastContentStep"
  | "returnToStep"
  | "reloadBillCodes"
  | "token"
>) {
  const stepSubmit = submitBills;
  const b = state.bills;
  // Minty keeps the books: accounts may be added here (with Xero they are added in Xero).
  const mintyBooks = accountingOf(state).mode === "minty";
  const [adding, setAdding] = useState(false);
  const added = async (code: string) => {
    setAdding(false);
    await reloadBillCodes();
    set((prev) => {
      const bc = prev.bills.billCodes || { all: true, selected: {} };
      const selected = { ...(bc.selected || {}) };
      // "All" ticks a code unless it is unticked; otherwise it must be ticked by name.
      if (bc.all !== false) delete selected[code];
      else selected[code] = true;
      return { bills: { ...prev.bills, billCodes: { ...bc, selected } } };
    });
  };
  const upd = <K extends keyof BillsForm>(k: K, v: BillsForm[K]) =>
    set({ bills: { ...b, [k]: v } });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const [showErrors, setShowErrors] = useState(false);
  const billCodesRef = useRef<HTMLDivElement>(null);

  const billCodes = ((accountOptions || {}).bill || []).map((e) => e.code);
  const billLabels = Object.fromEntries(
    ((accountOptions || {}).bill || []).map((e) => [
      e.code,
      e.name ? `${e.code} · ${e.name}` : e.code,
    ]),
  );

  // At least one code stays ticked (Payment Settings' rule; the API refuses none with 400).
  // No codes listed = nothing to tick.
  const bc = b.billCodes || { all: true, selected: {} };
  const codeOn = (c: string) =>
    bc.all !== false ? (bc.selected || {})[c] !== false : (bc.selected || {})[c] === true;
  const noCodeTicked = billCodes.length > 0 && !billCodes.some(codeOn);

  const tryNext = async () => {
    if (saving) return;
    if (noCodeTicked) {
      setShowErrors(true);
      requestAnimationFrame(() => {
        billCodesRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    setShowErrors(false);
    if (typeof submitBills === "function") {
      setSaving(true);
      const result = await submitBills();
      setSaving(false);
      if (!result?.ok) {
        toast.error(result.error);
        return;
      }
    }
    next();
  };

  return (
    <>
      <div className="pc-stack" ref={billCodesRef}>
        <CodesNote module="bills" modules={state.modules} />
        <AccountCodesCard
          codes={billCodes}
          labels={billLabels}
          value={bc}
          onChange={(v) => upd("billCodes", v)}
          // Bill searches the raw code and labels its checkboxes with the bare
          // code, unlike the Account Code step which uses the full label.
          searchLabels={false}
          labelAria={false}
          bodyStyle={{ display: "block" }}
          empty={
            mintyBooks ? (
              "No expense accounts yet. Add one with + Add account below."
            ) : (
              <>
                Add an expense account in Accounting Setup first.{" "}
                <button type="button" className="acc-empty-link" onClick={() => returnToStep(4)}>
                  Go to Accounting Setup
                </button>
              </>
            )
          }
          header={
            <div
              className="method-head method-head-static"
              style={{ flexDirection: "column", alignItems: "center", textAlign: "center", gap: 6 }}
            >
              <div className="method-title">
                Payment Account Code
                <span className="req" aria-hidden>
                  *
                </span>
              </div>
            </div>
          }
        />
        {showErrors && noCodeTicked && (
          <div className="field-required" role="alert">
            Pick at least one account code.
          </div>
        )}
        {mintyBooks ? (
          <>
            {adding ? (
              <AddAccountDialog
                token={token}
                entityId={state.entity.id || ""}
                onClose={() => setAdding(false)}
                onAdded={(code) => void added(code)}
              />
            ) : null}
            <div className="acc-add-row">
              <button
                type="button"
                className="btn btn-ghost acc-add-btn"
                onClick={() => setAdding(true)}
              >
                + Add account
              </button>
              <button type="button" className="acc-settings-link" onClick={() => returnToStep(4)}>
                Go to Account Settings
              </button>
            </div>
          </>
        ) : null}
      </div>

      <StepNav
        back={back}
        saveAndExit={saveAndExit}
        stepSubmit={stepSubmit}
        tryNext={tryNext}
        saving={saving}
        isLastContentStep={isLastContentStep}
      />
    </>
  );
}

// --- Step 3: User Invite ---
const ROLES = ["Admin", "Accountant", "Shop Manager", "Cashier"];

// Display label ↔ backend role value (matches Settings' _normalize_role_name).
const roleToValue = (label: string | null | undefined): string =>
  (label || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
const roleLabel = (value: string | null | undefined): string =>
  (value || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function StepInvite({
  state,
  set,
  next,
  back,
  submitInvite,
  cancelInvite,
  resendInvite,
  loadInvites,
  saveAndExit,
}: Pick<
  StepProps,
  | "state"
  | "set"
  | "next"
  | "back"
  | "submitInvite"
  | "cancelInvite"
  | "resendInvite"
  | "loadInvites"
  | "saveAndExit"
>) {
  const list = state.invites.filter((x) => x.email && x.email.includes("@"));
  const [form, setForm] = useState({ first: "", last: "", email: "", role: "" });
  // Kept in the step's auto-saved draft until it is sent (lib/stepDraft.ts).
  useStepDraftField("invite", form, setForm);
  const notify = useToast();
  // Rows whose long name/email is expanded (wrapped) instead of truncated.
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const toggleExpanded = (key: string) =>
    setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }));
  // The prompt nudging the user to invite an accountant: the later steps need expertise.
  // Shown automatically on arrival at the Invite step (owner, 2026-11-26): "Go to invite" closes
  // it and the user stays here (so does Escape); "Skip for now" moves straight on,
  // as the foot of the page's "Add later" does.
  const [accountantPrompt, setAccountantPrompt] = useState(true);
  // The signed-in person's own email, so inviting yourself is refused as it is typed (owner,
  // 2026-11-26). The API refuses it too (409), so a failed read only loses the early message.
  const [myEmail, setMyEmail] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadMyEmail()
      .then((email) => {
        if (live) setMyEmail(email);
      })
      .catch((err) => {
        console.error("[onboarding] the signed-in email did not load", err);
      });
    return () => {
      live = false;
    };
  }, []);
  // The pending list from the server each time the step opens (Settings → Users reads it on
  // every visit too). A failed read is said, never left as a silently short list.
  useEffect(() => {
    let live = true;
    loadInvites().then((result) => {
      if (!live || result.ok) return;
      console.error("[onboarding] the pending invitations did not load", result.error);
      notify.error(result.error);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival on the step
  }, []);
  const [sending, setSending] = useState(false);
  const setF = (k: keyof typeof form, v: string) => setForm({ ...form, [k]: v });
  const inviteEmail = useEmailInput((v) => setF("email", v));
  // Show the "invalid email" hint only once the user has interacted with the
  // field, so a pristine empty form doesn't start out shouting an error.
  const [emailTouched, setEmailTouched] = useState(false);

  const emailOk = isEmail(form.email);
  const emailInvalid = emailTouched && form.email.trim() !== "" && !emailOk;
  const isSelf =
    myEmail !== null && form.email.trim().toLowerCase() === myEmail.trim().toLowerCase();
  // Don't gate the button on email format — let the user click Send and get an
  // explicit toast explaining why, instead of a silently-disabled button. Your own
  // email is said under the field at once, and Send waits for another one.
  const canSend =
    form.first.trim() && form.last.trim() && form.email.trim() && form.role && !sending && !isSelf;

  const send = async () => {
    if (!canSend) return;
    if (!emailOk) {
      setEmailTouched(true);
      notify.error("That doesn't look like an email. Try user@domain.com?");
      return;
    }
    setSending(true);
    const sentEmail = form.email.trim();
    const result = await submitInvite({
      email: sentEmail,
      role: roleToValue(form.role),
      first_name: form.first.trim(),
      last_name: form.last.trim(),
    });
    setSending(false);
    if (!result.ok) {
      notify.error(result.error);
      return;
    }
    // If the backend couldn't actually send the email (Brevo/SMTP failure →
    // email_sent: false), treat the invite as failed: surface an error and do
    // NOT add it to the pending list — the invitee received nothing. The form
    // is left filled so the user can retry without re-typing.
    if (result.emailSent === false) {
      notify.error(`That invite didn't reach ${sentEmail}! Want to try again?`);
      return;
    }
    const inv: Partial<{ id: string; email: string; role: string }> = result.invitation || {};
    const nextList = [
      ...list,
      {
        id: inv.id,
        first: form.first.trim(),
        last: form.last.trim(),
        email: inv.email || sentEmail,
        role: inv.role || roleToValue(form.role),
      },
    ];
    set({ invites: nextList });
    setForm({ first: "", last: "", email: "", role: "" });
    setEmailTouched(false);
    notify.success(`Invitation sent to ${sentEmail}.`);
  };

  const clear = () => {
    setForm({ first: "", last: "", email: "", role: "" });
    setEmailTouched(false);
  };
  // A sent invitation is cancelled only once the person says so (plan item 6, 2026-11-20): its X
  // asks "Cancel the invitation to <email>?" first. A row never sent goes at once.
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const removeRow = async (i: number) => {
    const target = list[i];
    if (target?.id) {
      setCancelBusy(true);
      const result = await cancelInvite(target.id);
      setCancelBusy(false);
      setCancelling(null);
      if (!result.ok) {
        notify.error(result.error);
        return;
      }
    }
    set({ invites: list.filter((_, idx) => idx !== i) });
  };
  const askRemoveRow = (i: number) => {
    if (list[i]?.id) setCancelling(i);
    else void removeRow(i);
  };
  // A row being resent, so its button shows the wait and cannot be pressed twice.
  const [resending, setResending] = useState<string | null>(null);
  // Seconds until each invitation may be resent, counted down on its button (as Settings does).
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({});
  const counting = Object.values(cooldowns).some((n) => n > 0);
  useEffect(() => {
    if (!counting) return;
    const id = window.setInterval(
      () =>
        setCooldowns((c) =>
          Object.fromEntries(Object.entries(c).map(([k, n]) => [k, Math.max(0, n - 1)])),
        ),
      1000,
    );
    return () => window.clearInterval(id);
  }, [counting]);
  const startCooldown = (id: string, seconds: number | undefined) => {
    if (seconds && seconds > 0) setCooldowns((c) => ({ ...c, [id]: Math.ceil(seconds) }));
  };
  const resendRow = async (i: number) => {
    const target = list[i];
    if (!target?.id || resending) return;
    setResending(target.id);
    const result = await resendInvite(target.id);
    setResending(null);
    if (!result.ok) {
      if ("retryAfter" in result) startCooldown(target.id, result.retryAfter);
      notify.error(
        "retryAfter" in result
          ? `I sent that one moments ago. You can resend it in ${result.retryAfter}s.`
          : result.error,
      );
      return;
    }
    startCooldown(target.id, result.resendCooldown);
    const sent = result.invitation;
    set({
      invites: list.map((row, idx) =>
        idx === i && sent
          ? { ...row, expiresAt: sent.expires_at ?? null, expired: !!sent.expired }
          : row,
      ),
    });
    notify.success(`Invitation sent again to ${target.email}.`);
  };

  return (
    <>
      <div className="page-head">
        <h2>User Invite</h2>
        <p>Invite the people who will help you set up Minty.</p>
      </div>
      <InfoBox>
        You can add or remove users any time in <b>Settings → Users</b>.
      </InfoBox>

      <div className="invite-grid">
        <div className="invite-card">
          <div className="invite-card-head">
            <div className="invite-card-title">Invite User</div>
          </div>

          <div className="invite-field">
            <label>
              First Name
              <span className="req" aria-hidden>
                *
              </span>
            </label>
            <div className="field">
              <input
                type="text"
                placeholder="Enter first name"
                aria-required="true"
                value={form.first}
                onChange={(e) => setF("first", e.target.value)}
              />
            </div>
          </div>
          <div className="invite-field">
            <label>
              Last Name
              <span className="req" aria-hidden>
                *
              </span>
            </label>
            <div className="field">
              <input
                type="text"
                placeholder="Enter last name"
                aria-required="true"
                value={form.last}
                onChange={(e) => setF("last", e.target.value)}
              />
            </div>
          </div>
          <div className="invite-field">
            <label>
              Email Address
              <span className="req" aria-hidden>
                *
              </span>
            </label>
            <div className={"field" + (emailInvalid || isSelf ? " field-error" : "")}>
              <input
                {...inviteEmail.props}
                placeholder="Enter email address"
                value={form.email}
                onBlur={() => setEmailTouched(true)}
                aria-invalid={emailInvalid || isSelf}
                aria-describedby={isSelf ? "invite-email-self" : undefined}
                aria-required="true"
              />
            </div>
            {isSelf && (
              <div className="field-required" id="invite-email-self">
                That&apos;s you — you&apos;re already in this entity. No need to invite yourself.
              </div>
            )}
            {inviteEmail.rejected && (
              <div className="field-required" role="status">
                {EMAIL_ASCII_HINT}
              </div>
            )}
          </div>
          <div className="invite-field">
            <label>
              Role
              <span className="req" aria-hidden>
                *
              </span>
            </label>
            <MintySelect
              value={form.role}
              onChange={(v) => setF("role", v)}
              options={ROLES}
              placeholder="Select a role"
              required
            />
          </div>

          <div className="invite-actions">
            <button type="button" className="btn btn-ghost btn-cancel" onClick={clear}>
              Clear
            </button>
            <button type="button" className="btn btn-primary" disabled={!canSend} onClick={send}>
              {sending ? "Sending…" : "Send Invitation"}
            </button>
          </div>
        </div>

        {/* The pending list, drawn as Settings → Users draws its Invitations (owner, 2026-12-09):
            always here, each row the email, "name · role" (and when it lapses), Resend and Cancel. */}
        <section className="invite-list" aria-labelledby="invite-list-title">
          <div className="invite-list-head">
            <div className="invite-list-title" id="invite-list-title">
              Pending invitations · {list.length}
            </div>
          </div>
          {list.length === 0 ? (
            <p className="invite-list-empty">No invitations waiting.</p>
          ) : (
            <ul className="invite-rows" aria-label="Pending invitations">
              {list.map((u, i) => {
                const name = `${u.first || ""} ${u.last || ""}`.trim();
                const rowKey = u.id || u.email || String(i);
                const expanded = !!expandedRows[rowKey];
                const wait = (u.id && cooldowns[u.id]) || 0;
                const expiry = inviteExpiryLabel(u);
                return (
                  <li className="invite-row" key={rowKey}>
                    <button
                      type="button"
                      className={"invite-meta" + (expanded ? " is-expanded" : "")}
                      onClick={() => toggleExpanded(rowKey)}
                      title={expanded ? "Click to collapse" : "Click to show full address"}
                    >
                      <div className="invite-email">{u.email}</div>
                      <div className="invite-sub">
                        {[name, roleLabel(u.role)].filter(Boolean).join(" · ")}
                      </div>
                      {expiry && (
                        <div className={"invite-expiry" + (u.expired ? " is-expired" : "")}>
                          {expiry}
                        </div>
                      )}
                    </button>
                    <div className="invite-row-actions">
                      {u.id && (
                        <button
                          type="button"
                          className="invite-btn"
                          onClick={() => resendRow(i)}
                          disabled={resending === u.id || wait > 0}
                          aria-label={`Resend the invitation to ${u.email}`}
                        >
                          {resending === u.id
                            ? "Sending…"
                            : wait > 0
                              ? `Resend in ${wait}s`
                              : "Resend"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="invite-btn is-danger"
                        onClick={() => askRemoveRow(i)}
                        disabled={resending === u.id}
                        aria-label={`Cancel the invitation to ${u.email}`}
                      >
                        Cancel
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <div className="step-nav">
        <button className="btn btn-ghost" onClick={back}>
          <Icon.ArrowLeft /> Back
        </button>
        <div className="step-actions">
          <SaveExitLink saveAndExit={saveAndExit} />
          <button
            className="btn btn-primary"
            onClick={() => {
              // Both "Continue" (invites added) and "Add later" (no invites)
              // just advance — "Add later" means "keep going", so resume never
              // pins the user back to Invite.
              next();
            }}
          >
            {list.length > 0 ? "Continue" : "Add later"} <Icon.Arrow />
          </button>
        </div>
      </div>

      {cancelling !== null && list[cancelling] && (
        <ConfirmDialog
          title={`Cancel the invitation to ${list[cancelling].email}?`}
          confirmLabel="Cancel invitation"
          confirmTone="red"
          busy={cancelBusy}
          onConfirm={() => void removeRow(cancelling)}
          onBack={() => setCancelling(null)}
        >
          <p className="mw-dialog-body">
            The link in their email stops working. You can invite them again later.
          </p>
        </ConfirmDialog>
      )}

      {accountantPrompt && (
        <ModalFrame
          labelledBy="accountant-prompt-title"
          onDismiss={() => setAccountantPrompt(false)}
          className="mw-dialog"
        >
          <h2 id="accountant-prompt-title" className="mw-dialog-title">
            The following setup steps require accounting expertise.
          </h2>
          <img src="/assets/minty-ollie.webp" alt="" className="mw-dialog-art" />
          <p className="mw-dialog-body">
            We recommend inviting your accountant or bookkeeper to help with these steps.
          </p>
          <div className="mw-dialog-actions">
            <button
              type="button"
              className="mw-dialog-btn is-grey"
              onClick={() => {
                setAccountantPrompt(false);
                next();
              }}
            >
              Skip for now
            </button>
            <button
              type="button"
              className="mw-dialog-btn is-teal"
              onClick={() => setAccountantPrompt(false)}
            >
              Go to invite
            </button>
          </div>
        </ModalFrame>
      )}
    </>
  );
}

// --- Step 9: All Set ---
/**
 * Step 9 — All Set. Figma 01-E (`1705:1355`).
 *
 * THIS SCREEN COMMITS ONBOARDING, which is new and is the whole reason it can say what it
 * says. The frame states the trial HAS STARTED and names the day it ends; that was
 * unprintable while the trials only began as the payer left, so `completeOnboarding()`
 * now runs on arrival and hands back the committed `trial_end`. "Done" (it was "Go to
 * entity list" until the user, 2026-12-08) is afterwards only a redirect to the entity list.
 *
 * Nothing here predicts. If the date does not come back the row is dropped rather than
 * filled with today + 30 — a wrong date about billing is worse than a missing one.
 */
export function StepAllSet({
  state,
  token,
  modulePlans,
  completeOnboarding,
  exitToEntityList,
  returnToStep,
}: Pick<
  StepProps,
  "state" | "token" | "modulePlans" | "completeOnboarding" | "exitToEntityList" | "returnToStep"
>) {
  const [trialEnd, setTrialEnd] = useState<string | null>(null);
  const [committing, setCommitting] = useState(true);
  // The sentence from a failed commit, shown inline with Try again; null once it succeeds.
  const [failure, setFailure] = useState<string | null>(null);
  // What finalize found unfinished, each with the step that fixes it.
  const [gaps, setGaps] = useState<SetupGap[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [billingOpen, setBillingOpen] = useState(false);
  // `null` while unknown, so the nudge renders in NEITHER state until the answer is in.
  // Showing "add a payment method" and then retracting it is the flicker the subscription
  // summary was just fixed for.
  const [hasConsent, setHasConsent] = useState<boolean | null>(null);

  /* COMMITTED ONCE ON ARRIVAL, AND THE HANDLE IS KEPT. This ref does two jobs.
   *
   * It is the run-once guard: StrictMode invokes effects twice in development and this one
   * POSTs. Both halves are idempotent — finalize leaves a live company live and skips
   * modules already on a trial, and the opening balance is re-submittable — so a double
   * call is survivable rather than fine, which is not a reason to make one. Try again is
   * the one deliberate second call, and it replaces this handle with its own.
   *
   * AND IT IS THE PROMISE ANYTHING THAT NAVIGATES MUST WAIT ON, which is the half that
   * matters. Committing is two round trips, and the billing dialog on this screen now
   * LEAVES THE PAGE when it finishes. A payer quick enough to confirm a card before
   * finalize returns would unload the tab out from under that request: consent recorded,
   * the entity still `onboarding`, and no trial ever started — silently, and precisely the
   * state this screen tells them is impossible. The exit button is already held by
   * `committing`; the dialog's exit is held by awaiting this.
   *
   * It never rejects. `completeOnboarding` reports failure by resolving `{ok: false}`, and
   * anything thrown is caught below — so a failed commit still lets the payer leave rather
   * than trapping them on a screen whose buttons no longer work.
   */
  const commit = useRef<Promise<void> | null>(null);
  const runCommit = useCallback(() => {
    commit.current = (async () => {
      try {
        const result = await completeOnboarding();
        if (result?.ok) {
          setFailure(null);
          setGaps([]);
          setTrialEnd("trialEnd" in result ? result.trialEnd || null : null);
        } else {
          setFailure(result?.error || "Couldn't finish setting up. Mind trying again?");
          setGaps(result && "missing" in result ? result.missing : []);
        }
      } catch {
        setFailure("Couldn't finish setting up. Mind trying again?");
      } finally {
        setCommitting(false);
        setRetrying(false);
      }
    })();
  }, [completeOnboarding]);
  useEffect(() => {
    if (commit.current) return;
    runCommit();
  }, [runCommit]);

  const tryAgain = () => {
    setRetrying(true);
    runCommit();
  };

  // Whether this entity is already authorised. Re-read after the billing sheet reports a
  // confirmation, which is the only thing here that can change the answer.
  useEffect(() => {
    if (!token || !state?.entity?.id) return;
    let live = true;
    fetchBillingStatus(token, state.entity.id)
      .then((res) => {
        if (live) setHasConsent(!!res?.has_billing_consent);
      })
      // A payer with no Stripe customer is the ordinary case here, not an error. Treated
      // as "no consent", which is the truth and shows the nudge.
      .catch(() => {
        if (live) setHasConsent(false);
      });
    return () => {
      live = false;
    };
    // Read ONCE. It used to re-run after a confirmation, through a `cardEpoch` counter the
    // billing sheet's onDone bumped — but confirming now leaves the page, so there is no
    // longer a moment where this screen has to notice the answer changing under it.
  }, [token, state?.entity?.id]);

  /* One name for the choice (`moduleLabelFor`) covers the sentence, the Module enabled row and
     the billing sheet's "<Module> Activated", so they cannot describe it differently. */
  const moduleLabel = moduleLabelFor(state.modules || []);

  const trialDays = Number(modulePlans?.trial_period_days || 30);
  // Formatted from the SERVER's date. This is not the `firstChargeLabel` that was deleted:
  // that one added days to today in the browser and called the result a fact.
  /* Both requests in, so the block can be drawn. `committing` covers the trial date and
     `hasConsent === null` covers the nudge and the buttons; either outstanding means part
     of what is about to be shown is still unknown. */
  const ready = !committing && hasConsent !== null;

  const trialEndLabel = trialEnd
    ? formatDate(new Date(trialEnd), {
        day: "numeric",
        month: "short",
        year: "numeric",
        upper: false,
      })
    : null;

  return (
    <>
      {/* Not in the frame, because a still frame cannot draw it. This is the one screen in
          the flow that has earned it. */}
      {/* Only once finalize has succeeded: a refusal for unfinished setup is not a moment
          to celebrate, and the confetti used to fly before the answer was in. */}
      {!committing && !failure && <Confetti count={42} />}
      <div className="celebrate">
        <div className="check-circle">
          <Icon.CheckBig />
        </div>
        <h2 className="allset-title">
          {gaps.length > 0 ? "Almost there" : <>You&apos;re all set!</>}
        </h2>
      </div>

      <div className="mascot-video-wrap">
        {/* 1260px WebP (3x the 420px slot), 106 KB. The PNG it replaced was 2526px and
            4.2 MB -- 73% of everything under public/, shipped to everyone who finished. */}
        <img className="mascot-video" src="/all-set.webp" alt="" aria-hidden="true" />
      </div>

      {/* NOTHING HERE APPEARS OUT OF NOWHERE. Everything below waits on two requests — the
          commit, which returns the trial's end date, and the billing status, which decides
          whether there is anything left to nudge about — and until both land the block is
          drawn as a skeleton of the same shape.

          It used to resolve in pieces: the facts rendered instantly with a missing date
          row, then the nudge appeared, then "Add Payment Now" appeared above an exit button
          that had already been sitting there as a text link and now became a filled one.
          Each part was individually correct and the whole thing read as a glitch. */}
      {ready ? null : (
        <div
          className="allset-skeleton"
          role="status"
          aria-label="Finishing setting up your entity"
        >
          <span className="skel-bar sk-lede" aria-hidden="true" />
          <div className="sk-rows" aria-hidden="true">
            <span className="skel-bar" />
            <span className="skel-bar" />
            <span className="skel-bar" />
            <span className="skel-bar" />
            <span className="skel-bar" />
            <span className="skel-bar" />
          </div>
          <span className="skel-bar sk-nudge" aria-hidden="true" />
          <div className="sk-actions" aria-hidden="true">
            <span className="skel-bar sk-btn" />
            <span className="skel-bar sk-btn is-link" />
          </div>
        </div>
      )}

      {/* One left-aligned column, centred on the page. The sentence, the label/value pair
          and the nudge share a left edge; only the buttons below are centred. */}
      {ready ? (
        <div className="allset-facts">
          {/* Never claims a trial the server did not confirm. */}
          <p className="allset-lede">
            Your {trialDays}-day {moduleLabel} trial{" "}
            {failure ? "hasn't started yet." : "has started."}
          </p>

          <dl className="allset-grid">
            <dt>Entity</dt>
            <dd className="is-entity">{state.entity.name || "—"}</dd>
            <dt>Module enabled</dt>
            <dd>{moduleLabel}</dd>
            {/* Dropped entirely when the server gave us no date — see the note above. */}
            {trialEndLabel ? (
              <>
                <dt>Trial period until</dt>
                <dd>{trialEndLabel}</dd>
              </>
            ) : null}
          </dl>

          {/* Nothing to nudge someone about who has already authorised this entity. Gated on
            CONSENT, not on owning a card: a payer can hold a card this entity was never
            authorised against, and only consent decides whether the trial converts. */}
          {hasConsent === false && !failure ? (
            <p className="allset-nudge">Avoid interruption by adding a payment method today.</p>
          ) : null}

          {failure ? (
            <p className="billing-error" role="alert">
              {failure}
            </p>
          ) : null}
          {gaps.length > 0 ? (
            <ul className="allset-gaps">
              {gaps.map((gap, i) => (
                <li key={`${gap.step}-${i}`}>
                  <span>{gap.message}</span>
                  <button
                    type="button"
                    className="btn btn-ghost allset-gap-go"
                    onClick={() => returnToStep(gap.step)}
                  >
                    Go to {STEPS.find((s) => s.id === gap.step)?.label || `step ${gap.step}`}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* Both buttons or neither: which of them belongs here is one of the things the
          billing status decides, so the row arrives assembled with the facts above it. */}
      {ready ? (
        <div className="allset-actions">
          {/* A failed commit has one way forward, so it takes the primary slot; the card
              can wait until the trial it would pay for exists. */}
          {failure ? (
            <button
              type="button"
              className="btn btn-primary allset-pay"
              onClick={tryAgain}
              disabled={retrying}
            >
              {retrying ? "Trying again…" : "Try again"}
            </button>
          ) : hasConsent ? null : (
            <button
              type="button"
              className="btn btn-primary allset-pay"
              onClick={() => setBillingOpen(true)}
            >
              Add Payment Now
            </button>
          )}
          {/* A text button beneath the primary, as the frame draws it — and promoted to
              the filled one when it is the only action left, so the screen does not end on
              a link. */}
          <button
            type="button"
            className={hasConsent && !failure ? "btn btn-primary allset-pay" : "allset-exit"}
            onClick={exitToEntityList}
            disabled={committing || retrying}
          >
            Done
          </button>
        </div>
      ) : null}

      {billingOpen && state.entity?.id ? (
        <BillingSheet
          token={token}
          entityId={state.entity.id}
          country={state.entity.country}
          moduleLabel={moduleLabel}
          onClose={() => setBillingOpen(false)}
          /* CONFIRMING HERE FINISHES ONBOARDING. All Set is the terminal screen — a card
             was the last outstanding thing on it, and leaving is all that follows — so
             both routes through this dialog go straight to the entity list rather than
             returning to a screen whose only remaining button says the same.

             Both routes, deliberately: Done after adding a card and Confirm after picking
             a saved one each record consent, so neither is less finished than the other.

             CLOSING IS STILL NOT FINISHING. The X and Esc go through
             `onClose` above and leave the payer here, which is the distinction this dialog
             has protected from the start.

             No toast and no state refresh: `exitToEntityList` assigns
             `window.location.href`, so a toast fired first is never read and the state it
             would refresh belongs to a screen that is going away. */
          onDone={async () => {
            setBillingOpen(false);
            // NOT before the commit lands — see `commit` above. Navigating here while
            // finalize is still in flight cancels it, and the payer leaves with a card
            // authorised against an entity whose trial never started.
            await commit.current;
            exitToEntityList();
          }}
        />
      ) : null}
    </>
  );
}

export { SaveExitLink };
