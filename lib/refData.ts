import { urlFor } from "./apiRoutes";

// Country / currency reference data from the Module 1 backend registries
// (pettycashv3.country_info / currency_info). Rows carry the uuid PKs the
// entities table references — dropdowns show the names but submit the uuids.
// Fetches are cached module-wide so Step 1 and the amount-prefix display
// share one request; a failed fetch clears the cache so the next call retries.
//
// Routed through `urlFor` rather than reading the env var here: which service
// answers a path is one decision, and it lives in lib/apiRoutes.

/** `phone_code` is the dial code ("+852"), "" for a country without one; `currency_id` is the
 * country's own currency (preselected in step 1), null when the registry names none. */
export type CountryRow = {
  country_id: string;
  country_name_en: string;
  country_code: string;
  phone_code: string;
  currency_id: string | null;
  /** Floated above the A-Z tail (HK, SG, KR, AU, US): step 1 draws a line under the last one. */
  suggested?: boolean;
};
/** One country's dial code ("+44") for the Phone Number picker. Every country with one, including
 * those Minty is not offered in (the user, 2026-12-09: a phone number is not where the business is). */
export type DialRow = {
  country_code: string;
  country_name_en: string;
  phone_code: string;
};
/** `decimal_places` shapes amounts in that currency (JPY is 0). */
export type CurrencyRow = {
  currency_id: string;
  currency_name: string;
  iso_code: string;
  decimal_places: number;
};

// Build a module-wide cached fetcher for one `/api/onboarding/<key>` registry.
// Each fetcher closes over its own promise slot, so the two lists cache
// independently — one failing does not evict or retry the other.
//
// Generic over the row: the response is keyed by the path segment (`{ countries: [...] }` for
// `/countries`), or by `key` when the two differ (`{ dial_codes: [...] }` for `/dial-codes`).
function cachedListFetch<Row>(path: string, key = path): () => Promise<Row[]> {
  let promise: Promise<Row[]> | null = null;
  return function fetchList() {
    if (!promise) {
      promise = fetch(urlFor(`/api/onboarding/${path}`))
        .then((res) => (res.ok ? res.json() : null))
        .then((data: Record<string, unknown> | null) =>
          Array.isArray(data?.[key]) ? (data[key] as Row[]) : [],
        )
        .catch(() => {
          promise = null;
          return [];
        });
    }
    return promise;
  };
}

// -> [{ country_id, country_name_en, country_code }]: the countries Minty is offered in, the five
// suggested first (HK, SG, KR, AU, US), then by name
export const fetchCountries = cachedListFetch<CountryRow>("countries");

// -> [{ country_code, country_name_en, phone_code }]: every country's dial code, in the same order
export const fetchDialCodes = cachedListFetch<DialRow>("dial-codes", "dial_codes");

// -> [{ currency_id, currency_name, iso_code }] ordered by name
export const fetchCurrencies = cachedListFetch<CurrencyRow>("currencies");
