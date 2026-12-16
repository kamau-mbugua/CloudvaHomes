# Web UI consistency: make the newer pages follow the app's own design

Built by Claude directly (the owner asked for it on 2026-12-16), not briefed to Antigravity.

## What's wrong

The owner found web screens that don't look like the rest of the app. Two causes:

1. **Made-up class names.** Pages built since Phase 17 use class names that no stylesheet
   defines, so the browser draws bare default controls: `btn`, `btn--pri`, `btn--ghost`,
   `btn--sm`, `btn--danger`, `inp`, `tbl`, `pill`, `pill--warn`, `nx-select`, `nx-textarea`,
   `nx-badge`, `pf__bar`, `pf__row`, `pf__search`, `pf__actions`, `sh__foot`,
   `nx-sheet__body`, `fm__field`, `fm__label`, `fm__stack`, `ad__field`, `ad__input`,
   `ad__warn`, `ad__right`, `ad__rowbtns`, `chk`, `fld--wide`, `pf__table`, `pf__tablewrap`.
2. **The wrong structure** where the styles do exist:
   - **Tabs:** pill-button rows instead of the segmented tabs (`pf__tabs`).
   - **Forms:** "add new" forms inline on the page instead of in the side panel (`Sheet`).
   - **Filters:** scattered across rows instead of one filter row with the actions on the right.
   - **Labels:** raw status values (PENDING) instead of readable ones.
   - **Accounting:** month arrows that step into future months the server refuses.
   - **Tenant Maintenance:** one full section per home.

## Decisions (owner, 2026-12-16)

- **Scope:** the whole web app, not only the 11 screens the owner reported.
- **Tenant Maintenance with several homes:** one segmented tab per home, and one "Report an
  issue" button on the right of the tab row for the selected home. A tenant with one home
  sees no tabs.

## The app's own vocabulary (what each page should use)

| Purpose | Use |
|---|---|
| Page wrapper | `.pg` |
| Tabs | `.pf__tabsrow` > `.pf__tabs[role=tablist]` > `.pf__tab[role=tab][aria-selected]`; page actions after it in `.bl__headbtns.pg-push` |
| Filter row | `.ad__filters` with `.ad__search`, `select.ad__select`, `.fld__check` for a tick box, actions in `.bl__headbtns.pg-push` |
| Buttons | `.nx-btn`, `--primary`, `--ghost`, `--sm`, `--danger`, `--money` |
| Form fields | `Field` from `features/portfolio/ui` (`.fld` with label, control, error or hint), in a `.fm__grid` form |
| Add / edit / details | `Sheet` (`components/Sheet`) with a `footer`; a `wide` sheet for detail |
| Tables | `.ad__tablewrap` > `table.ad__table`, `.ad__rowactions > div` for row buttons |
| Status | `.ad__badge` with `--ok`, `--warn`, `--bad`, `--info`, `--neutral` |
| Stat tiles | `.ad__stats` > `.ad__stat` (`__label`, `__value`) |
| Notes and warnings | `.ad__callout` (`--warn`, `--note`, `--info`), `.ad__error`, `.nx-sheet__warn` |
| Empty | `EmptyState` (`components/EmptyState`) |

## Progress

- [x] Admin: Partners (tabs row, partner form in a Sheet, readable statuses, tables).
- [x] Accounting: Sync tab, Locks, Journal; month arrows stop at the current month.
- [x] Maintenance (staff): tabs, filter row, stat tiles; Planned tab; Vendors.
- [x] Visitors (staff) and gate reports; the gate screen.
- [x] Tenant portal: Maintenance with home tabs; Visitors; other tenant pages.
- [x] Every other file with made-up classes.
- [x] Checks: typecheck, lint, frontend tests, and screenshots of each reported screen.

Notes from the pass (2026-12-16):

- Partners could not be screenshotted locally: platform admins can't use one-time codes. Typecheck and its tests cover it.
- Tenant Maintenance was checked with a one-home tenant. The only local two-home tenant is also a platform salesperson, so it can't sign in with a code; the tabs reuse the staff tab markup.
- The gate screen's inputs weren't seen: no local property has visitor passes on. Bare `.nx-input`, `.nx-select` and `.nx-textarea` controls now share the field control styles (`form.css`, `portfolio.css`).
- Tenant Maintenance tabs show current homes only, so requests from a home the tenant has left don't appear while they live somewhere else. With no current home, past requests still show per landlord account.
- Inline `style={{}}` layout remains inside some detail sheets (maintenance request detail, work-order page). It renders correctly and was left alone.
- `tp__row--static` and a few block hooks (`hb`, `tsh`, `adm`) have no rule of their own; their parts are styled. Left as they are.
