# Step 4 — Connect to Xero

Since 2026-11-10 this is the Xero path of step 4's Accounting Setup ([wizard.md](wizard.md#accounting-setup--step-4-xero-optional)): 4.1 _Connect with Xero_ opens it, and its Back returns to 4.1. A return from Xero opens it directly.

The one step that leaves the wizard. `StepConnectXero` (`components/OnboardingSteps.tsx`)
and the handlers in `components/OnboardingApp.tsx` (`connectXero`, `disconnectXero`, the
return-path parsing).

## Connecting

_Connect to Xero_ navigates the tab to Minty:
`{FLASK_BASE}/xero_connect?from=onboarding&entity_id=<id>&entity_name=<name>` — the
entity travels in the query so Minty can embed it in the OAuth `state` and bind the
tenant to **exactly this company** on the callback (`entity_id` is the exact match,
`entity_name` the fallback; neither would fall back to the person's latest in-progress
company). Before leaving, the app stashes its state in `sessionStorage` so the return
lands on the same step. Minty does the OAuth round-trip with its minimal scope set, saves
the organisation's financial year end on the company (`entities.financial_year_end_day` /
`_month`, from Xero's Organisation — if Xero can't give it, the connect fails, the grant is
revoked and the wizard gets `?xero=cancelled` like any other failed connect), stores the token on the connecting person, starts the accounts/contacts
sync and sends the browser back to the wizard root with one of:

| Return                                                                                 | Meaning                                                                                                                                  | What the step shows                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/?xero=connected&step=3&org=<tenant>`                                                 | connected; the tenant name                                                                                                               | _Connected to <org>_, the Save & Next unlocks                                                                                                                                                                                                                                            |
| `/?xero=mismatch&expected=<email>`                                                     | the person signed into Xero as somebody else                                                                                             | the mismatch notice with the expected email; the connection is not made                                                                                                                                                                                                                  |
| `/?xero=conflict&conflict_entity=<name>[&conflict_entity_id=<id>&conflict_can_move=1]` | that Xero organisation is already connected to another company                                                                           | the **"That Xero organisation is taken"** dialog — see below                                                                                                                                                                                                                             |
| `/?xero=choose&step=3`                                                                 | Xero granted nothing and the login sees several organisations no company holds (2026-10-27; exactly one is simply connected)             | a toast: disconnect Minty from the organisations this entity won't use in Xero, then connect again                                                                                                                                                                                       |
| `/?xero=currency&xero_currency=<code>&expected_currency=<code>&org=<tenant>`           | the organisation's currency (Xero's `BaseCurrency`) isn't the company's, so nothing was connected and the grant was revoked (2026-11-24) | a modal ("Xero wasn't connected", the company, one Close button; minty-web's `NoticeDialog`), open until Close: _<org> uses USD in Xero, but you chose HKD for this entity, so it wasn't connected. Change the currency to USD in step 1, or connect a Xero organisation that uses HKD._ |

On every landing at step 4 or later the app re-reads `GET /state` and takes
`xero.connected` / `xero.org` from the database, so a reload after the round-trip is
consistent.

**The currency follows Xero once linked (2026-11-24).** Xero can't change an organisation's
currency, so accounts-api refuses an organisation whose currency isn't the company's (the
`xero=currency` row above) and never offers to switch Minty's: the person picks the currency in
step 1, or another organisation. Once linked, step 1's Currency is held (disabled, with _Xero is
connected, so the currency stays the same as Xero's. To change it, disconnect Xero first._ under
it) and a new Country no longer brings its own currency. The lock is `GET /state`'s
`entity.currency_locked` (onboarding-api; an organisation held and not `disconnected`), set on a
`xero=connected` return and cleared by _Disconnect_; onboarding-api's `PUT /entity/{id}` refuses
a change with the same sentence (409).

## An organisation already in use (2026-10-09)

One Xero organisation belongs to one company, so a connect that picks one already in use is
refused — including when the person's **own** other company holds it, which until 2026-10-09
connected anyway and silently unlinked that company (the wizard showed a plain success, and
the other company lost Xero with nobody told).

A `conflict` return raises a dialog rather than a toast, because the way on is a real
disconnect of another company and that has to be asked for. It is minty-web's
`ConfirmDialog` as this app draws it (`.mw-dialog*` in `app/globals.css`), Minty's picture
beside the title included — `public/assets/minty-dont.png`, the same art and the same
100×130 as the Entity & Integration tab's, since the two dialogs say the same thing. `conflict_entity_id` and
`conflict_can_move=1` are what make the offer possible; without them (no permission there,
not development - Minty offers the move only when `APP_ENV=development` (local only since
2026-12-22) and refuses the release elsewhere, owner 2026-11-03 - or Minty could not say) the dialog only says to disconnect it from
that company first, then connect again, with one _Close_.

_Move it here_ does it in two steps, since the grant the refused attempt created was handed
back to Xero and there is no token left to reuse:

1. `POST /api/onboarding/xero/release` with the **other** company's `entity_id` — Minty
   authorizes `XERO_SETTINGS_UPDATE` on that company and leaves it `disconnected` (not
   `onboarding`, which `xero/disconnect` would, and which is wrong for a live company);
2. then `connectXero()` again, straight back through Xero's consent screen for this company.

A refusal is shown in the dialog and it stays open to retry — the success case leaves the
page, so a toast would not outlive it. _Go back_ and Escape change nothing.
`e2e/xero.spec.ts` covers all four outcomes (no offer, go back, the move, a refused release).

## Disconnecting

_Disconnect_ posts `POST /api/onboarding/xero/disconnect` (proxied to Minty, which
revokes the connection at Xero and clears the token state); the company stays in
`onboarding` and is still resumable. Steps 6–8 need a connected organisation — their
endpoints (`account-codes`, `contacts`, `bill-codes`) answer 409 without one.

## In the browser tests

No test can walk login.xero.com, so `e2e/xeroFake.ts` fakes Xero **at the network layer**
with `page.route()`, and only the four things the wizard depends on: the navigation to
`/xero_connect` is answered with the redirect Minty would send; `/state` is fetched for
real and only its `xero` (and `modules`) overwritten; the four Xero-backed endpoints get
fixtures (`e2e/fixtures/xero.ts`); `payment-method` on All Set answers "no card, no
consent". The fake is stateful (`connected` flips on connect and disconnect) and keeps
every body the wizard posted so a spec can assert on it. `e2e/xero.spec.ts` covers the
three returns, disconnecting, and resuming past step 4 without a connection (sent back to
Connect); `walk.spec.ts` uses the fake to reach All Set. Everything not listed reaches the
real stack.
