import { describe, expect, it } from "vitest";
import { addressOptions } from "../BillingSheet";

// The card form's address: only where Minty is offered (the user, 2026-12-09 - not the EU, the
// UK or Switzerland), starting on the company's country.
describe("the card form's address countries", () => {
  it("offers only the setup intent's countries, starting on the company's", () => {
    const options = addressOptions("HK", ["HK", "SG", "KR", "AU", "US", "AF"]);
    expect(options.allowedCountries).toEqual(["HK", "SG", "KR", "AU", "US", "AF"]);
    expect(options.defaultValues).toEqual({ address: { country: "HK" } });
  });

  it("does not start on a country the list leaves out", () => {
    const options = addressOptions("FR", ["HK", "SG"]);
    expect(options.allowedCountries).toEqual(["HK", "SG"]);
    expect(options.defaultValues).toBeUndefined();
  });

  it("shows Stripe's whole list when the API names none", () => {
    expect(addressOptions("HK").allowedCountries).toBeUndefined();
    expect(addressOptions("HK", []).allowedCountries).toBeUndefined();
    expect(addressOptions("HK").defaultValues).toEqual({ address: { country: "HK" } });
  });

  it("leaves Stripe's guess alone for anything but an alpha-2 code", () => {
    expect(addressOptions("Hong Kong", ["HK"]).defaultValues).toBeUndefined();
  });
});
