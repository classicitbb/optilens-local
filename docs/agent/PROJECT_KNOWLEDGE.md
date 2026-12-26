# Project Knowledge

- Repository: `classicitbb/optilens-local`
- Default branch: `master`
- Last verified: 2026-08-24
- Role: Internal OptiLens application
- Business owner and production approver: Russell Hunte

## Start points

- Project rules: `AGENTS.md`
- Commands and dependencies: `package.json`
- Configuration-name template: `.env.example`
- Remote operating procedure: `docs/REMOTE_AGENT_OPERATIONS.md`
- Windows desktop agent setup and live application cutover: `docs/WINDOWS_WORKSTATION_CUTOVER.md`. Claude Code imports `AGENTS.md` through `CLAUDE.md`; use the same project rules in both desktop clients.
- Installer automation and migration acceptance criteria: `docs/procedures/install-or-move-optilens.md`.
- The internal Node service and Host Monitor now run on the Windows workstation. SQL Server and Technitium stay on their existing hosts. Verify the current OptiLens web target with an authoritative DNS lookup and trusted HTTPS. Older IIS and DNS setup examples describe the pre-cutover layout.
- The workstation Stock Submissions task uses `wscript.exe` and a protected host-local launcher under `data/task-launchers/` so its interactive-token task can reach the incoming share without flashing a console window. The launcher waits for Node and returns its exit code to Task Scheduler.
- Current scoped build instructions: the applicable module documentation
- Exact continuation: `docs/agent/HANDOFF.md`

## Verified development baseline

- Node.js 20 or later.
- Install dependencies with the repository’s npm lockfile workflow.
- Run `npm run check` and `npm test` for relevant code changes.
- Use the documented guarded lifecycle and health-verification procedures for authorized host work.

## Browser UI and Host Monitor

- The server serves the existing HTML modules and browser controllers. The shared command palette and BeSwift popups use React 19, HeroUI v3, and Tailwind CSS v4. The web theme maps HeroUI semantic roles to `public/styles/tokens.css`, with page-specific layouts in `public/styles/pages/`.
- `npm ci` builds local browser assets through `postinstall`. After editing `scripts/ui/`, run `npm run build:ui`. The build writes the web bundle to `public/assets/ui/` and a self-contained popup bundle into each BeSwift edition. The beta packer rebuilds the assets before signing.
- Host Monitor is a C# WinForms application with native controls and a matching palette. Tasks & Processes uses the read-only `scripts/get-monitor-host-activity.ps1` inventory. Innovations Sync health uses the active in-service worker and falls back to Windows task status on legacy installs. Build its executable with `npm run app:monitor:build`. The source retains the existing tray and host actions.
- HeroUI documentation is configured in project-local `.codex/config.toml`. The free React skill is under `.agents/skills/heroui-react/`.

## Windows CLI launcher

- `npm run codex:launch` starts the pinned Codex CLI `0.156.1` in a native `cmd.exe` console and clears inherited `TERM=dumb`; use `npm run codex:launch:current` to start the globally installed CLI instead. The desktop shortcut invokes PowerShell with `-File` rather than targeting the `.ps1` directly.
- Codex CLI `0.157.0` has a reported Windows daemon startup regression for which `0.156.1` is a documented workaround. Current Codex Windows guidance recommends Windows 11 and lists recent Windows 10 as best effort; it does not list Windows Server. Claude Code documents Windows Server 2019 support. Treat the pin as a compatibility workaround, not a supported-platform guarantee.

## RX Capture

- `/rx-capture` is a full-screen, authenticated mobile intake page inside the existing Node HTTP process.
- `lib/rx-capture/normalized-order.js` is the source-neutral boundary shared by photo capture and future manual/customer/API entry paths.
- RX Capture records and non-clinical audit metadata live in the private app database under the `rx_capture` schema. Order reads and updates are owner-scoped in Milestone 1.
- RX Capture treats blank ADD, prism, and base cells as intentionally absent optional data, not missing data. ADD becomes required only when the extracted lens type/design explicitly indicates a multifocal family; illegible marks remain uncertain for employee review.
- RX Capture normalizes patient names and references to uppercase at both the review form and normalized-order boundary. Its calculated ED from A/B replaces an unchanged extracted ED; a later operator-entered ED remains an explicit override.
- RX Capture review displays extracted lens fields and optional frame details. Missing frame/lens metadata does not block review; an absent frame state defaults explicitly to `TO_BE_TRACED`, with measurements left null until a real trace replaces them.
- RX Capture treats unresolved or uncertain extraction marks as visible warnings, not an intake dead-end. The intake owner can save the editable draft, choose an exact source-validated lens and optional coating, then use the dedicated `rx-capture.release`-guarded submit action to generate, stage, and release in one deliberate confirmation. The `.rx` serializer preserves unknown optical/frame values as blank; it never invents them. A valid patient name and exact active lens remain required because the proven Innovations serializer needs them.
- On application startup, RX Capture reschedules persisted `PROCESSING` captures for safe recovery. Voice intake derives and validates clip duration from the uploaded audio bytes before any transcription request. A retried staged release treats hash-matching archive/incoming files as a reconciliation of an interrupted audit, not a second delivery.
- `lib/rx-capture/order-builder.js` is the deterministic bridge from a reviewed normalized order plus exact source selections to the existing proven `.rx` renderer. It preserves unresolved extracted values as blanks, rejects fuzzy catalogue choices, and never infers frame trace data.
- RX Capture and CV Web lens availability follows the Innovations Lens Database tree: an alias is selectable only when `Flags & 2 = 0` on all five levels above it (`MaterialGroup`, `Materials`, `MFTypes`, `LensType`, `LensOptions`); bit 2 set means off. An active `LensItem` under an off level does not count, and digital designs with no `LensItem` are on when their five levels are on. Coatings follow the Coatings tree under `MiscItems`, where bit 1 (`Flags & 1`) means off on groups and items alike; an off group hides everything below it. Pricing Automation rows enrich supplier metadata but do not determine whether a lens is selectable. Edged RX Capture jobs communicate edging through frame fields and do not emit the `EDGE TO FIT` miscellaneous item.
- RX Capture bulk upload: up to 100 PDFs or images can be dropped on Recent orders or on the New prescription drop area (several files at once switch the capture page to its Bulk upload mode); the customer is chosen once per upload. The browser sends one file per `POST /api/rx-capture/orders` carrying `batch: { id, fileName }`; the server stores each as a `NEW` (Queued) order with `batch_id`, `source_file_name` and `source_sha256` (migration 054) and reads them through a bounded in-process queue (`RX_CAPTURE_BATCH_CONCURRENCY`, default 3, maximum 6) with two retries for a busy or timed-out extractor. The same file hash is refused with 409 while its earlier order is not cancelled. Queued and interrupted files resume on startup. `GET /api/rx-capture/batches/:id` returns the stage counts behind the progress banner; `GET /api/rx-capture/orders?batch=<id>` lists one upload. Single captures keep their immediate path. Pure client logic lives in `public/rx-capture-bulk.js`; tests are in `test/rx-capture-bulk.test.js`.
- Active file-drop destinations are operational routing records managed in Integrations → Innovations Sync. They can be customer- and purpose-scoped; a matching customer route overrides the default route, while the legacy configured incoming folder remains a fallback. Credentials Vault remains for credentials, not a growing set of routing rules.

## Editions

- `lib/edition.js` decides which modules a site runs; `docs/EDITIONS.md` explains issuing a signed `data/edition.json` with `scripts/edition-sign.js`. No manifest means the full edition (nothing blocked). A licensed edition is default-deny for pages and APIs, tags migrations by module (`lib/migrations.js`), starts only licensed workers, and hides unlicensed launcher items and the assistant. Add every new route prefix to a module in `lib/edition.js` and tag every new migration, or a licensed site will not serve it. The private signing key stays outside the repository.

- Site settings (`lib/site-settings.js`, gear button on the RX Capture page, `GET/PUT /api/rx-capture/site-settings`, administrators only) replace hand edits to `data/rx/config.json` for lab number, customer sequence, remote operator, agent name and the incoming/staging/archive folders. Precedence for the incoming folder: Credentials Vault entry, then site settings, then the checked-in config. A licensed edition cannot approve, submit or release until lab number, remote operator and incoming folder are saved.

## Knowledge maintenance

- Walk-in payments: rules in `lib/payments-model.js`, staged data in `lib/payments-store.js`, orchestration in `lib/payments-service.js`, QuickBooks leg in `lib/qbo-payment-poster.js`. Innovations facts it relies on: a reversal points at the original and the original is never flagged; `FinARStatus` 5 means fully applied. See `docs/PAYMENTS_RELEASE_PLAN.md`.
- Payments sync milestone 1 is a read-only Automation workspace. Its pure reconciliation model, source/QBO orchestration and authenticated routes are separate `lib/qbo-payment-*` modules. `docs/PAYMENTS_SYNC_BUILD.md` records repository ownership, limits, validation and remaining milestones. Ready means ready for review; no payment posting, source writeback or payment schedule exists in this milestone.

- Automation opens on Quickbooks Sync. The Automation capabilities tab displays the planned cards, and the help control at the end of the tab row displays the page description. The tab strip scrolls on narrow screens while help stays visible.

- Status Update uses `public/job-floor-sound.js` for gesture-unlocked synthesized success/error cues and a safe Enable sound check; sound availability never blocks scans. `public/job-floor.js` suppresses only identical pending tray/status/mode requests, reports verified source `alreadyApplied` no-ops as Duplicate with the error cue, and accepts a live success only with `verified: true`. The fixed result area retains visible labels/colors when device audio is muted or blocked. `test/job-floor-ui.test.js` covers scan outcomes, pending duplicates, ordered distinct trays, retries, malformed responses and sound activation/patterns. The page keeps its breadcrumb visible below the shared 900px cutoff and wraps the brand at narrow widths.

- Status Update (`public/job-floor.html`, `public/styles/pages/job-floor.css`) uses the default shared header with `headerTools: false`, `search: false`, and `assistant: false` to omit updates, notifications, annotation loading, help, AI and search/shortcut. It has no separate title/menu or Live/Preview control; scans retain their existing default of live only when the server reports writes enabled. Its compact scanner layout keeps a fixed 134px result log so keyboard display does not move the two input rows. Other screens retain their default header controls.

- Inventory Intelligence has its own administrator-only workspace route, `/modules/inventory-intelligence`, mounted by `public/inventory-intelligence.html`. Business Metrics links to it; the cockpit UI remains in `public/business-metrics-inventory-intelligence.js`, and its API remains under `/api/inventory-intelligence/`.
- Existing Innovations PO review is a separate read-only source workflow in `lib/inventory/po-review-service.js`: Saved (default), On Order, Back Order, and All filters; empty-query status browsing; exact numeric PO lookup or side-specific lens OPC/UserSKU barcode search; server-side sortable summary columns; and inline order-line expansion. Results are capped at 50 in the selected sort order. Status labels come from `POStatus`; `CommitDate` is an Innovations commit timestamp, not proof of supplier transmission. The app-owned Draft PO preview remains a separate proposal and never creates an Innovations PO. The UI nests the Audit trail inside Scan history.
- Its queue remains a semantic table. `#iiResults` owns a container-width responsive layout: a compact fixed-column table fits typical laptop widths, a keyboard/pointer separator reallocates evidence versus recommendation width, and the Actions column stays visible when horizontal scrolling is necessary. The full recommendation stays available in the Review drawer when row text is clamped.
- Inventory HTTP tests that trigger a full scan must install `fakeSource` before posting `/scan/run`; test mode alone does not replace source reads. Keep manual and scheduled scans on the same production code path.
- The recommendation drawer resolves its lens display name read-only from the six-part Innovations lens key: material, manufacturer, lens type, then option. Assignment dialogs read active app users from a small Inventory API projection; assignment still stores the selected username. Shelf counts and approved replenishment settings remain app-owned records and do not change Innovations stock or lens settings.
- Queue responses enrich the current page with lens identities in one bounded read-only source lookup, without rewriting saved recommendations or requiring a new scan. Queue labels append compact optical values in diameter/base/add order, for example `70 mm · 4.00 · +3.00`, without the words Diameter, Base or Add. Review headings retain the explicit optical labels and list the saved SKU beneath the heading. Optical values follow the existing source mapping (`Diameter`, `Base_Sphere`, `Add_Cyl`, divided by 100). If source descriptions are unavailable, saved labels remain usable.
- Queue metadata replaces the six-part database key with read-only `LensItem.Bin_R` / `Bin_L` locations, retaining the SKU. Join `MFTypes` on material group, material and MF number to read the family name: numeric MF values vary between materials and must not classify the lens on their own. Single Vision displays R only; Progressive, Bifocal, Trifocal and Double Segs display R and L separately, even when equal. Blank bins show `not set`; unavailable or unknown family metadata shows `Bins unavailable`. Queue checkboxes override the shared 40px input minimum so they do not impose excess table height.
- The guarded updater can rebuild the tracked Host Monitor executable. While it is running, Windows may lock the file and leave the host checkout dirty; a later guarded Git pull then needs controlled monitor maintenance before it can proceed.
- The Launch Pad sign-in asks browsers not to suggest usernames while leaving `current-password` enabled and offering an accessible password reveal control. Browser and password-manager autofill heuristics may override the username hint; the page cannot enforce their UI behavior.

- PR #57 RX outbox fixture coverage runs with `node --test test/rx-order-submitter.test.js`. It preserves cloud-rendered OD-only/OS-only Hashref bytes and tests watcher accepted/rejected/pending verdicts and worker completion payloads without network or file-drop writes. Single-eye `rx_eye` codes 1/2 remain provisional until live Innovations intake is verified. Current watcher acceptance means file disappearance only; pending also produces `ok: true`, so neither proves creation of an Innovations order.

Update this file with public-safe, durable facts that help the next agent: repository layout, non-sensitive commands, module ownership, generated-file rules, and architectural decisions. Do not record infrastructure topology, credential details, live endpoints, internal identities, private paths, customer data, or secret values. Retrieve authorized operational context from configured tools and secure host documentation at execution time.

- Clearance has a read-only sale-data projection in lib/inventory/clearance-service.js and an administrator preview at /modules/inventory-clearance. It re-evaluates active write-off candidates using existing calculators without changing recommendations. The owner clarified that numeric LensItem.Cost is supplier USD cost per pair despite its source BBD-each presentation. Clearance BBD selling price per lens is Cost / 2 * 2.66 rounded to two decimals. Other valuation behaviour is unchanged. The 24-hour cache refreshes on authenticated access; standalone export is a snapshot. External hosting/publication is pending.

- Clearance grids group exact material/manufacturer/design/colour/type with separate diameters. Multifocals sell only complete pairs (paired stock plus matching right/left); single vision sells eaches. Pair prices are rounded from source USD pair cost times 2.66; each prices divide pair cost by two first. The unlisted website route, token-checking receiver and persistent admin family suppression are prepared in the website branch; office publishing is dry-run by default and a daily task installer is prepared but not installed.

- Final display refinement: every optical grid column is 80px, regardless of how many powers are present. Fewer powers no longer stretch into large cells. Quantity/price content is plain text with no badge border, rounding, padding or margin; tables use host semantic theme tokens. Browser measurements confirm 80px columns and zero inner badge styling. The local review remains a snapshot; live admin family suppression and the private website link require approved production activation.

- Clearance production activation is complete. The live feed uses token-checked database RPCs rather than an Edge Function. Elevated implementations stay in an unexposed private schema; sale tables deny anonymous reads. Daily 06:00 Barbados publication was positively verified under the unattended task identity. Source identities now load with stock to avoid repeated large OR lookups and their timeout. The new public assets are classified to the inventory edition. The protected configuration loader supports OPTILENS_CLEARANCE_PUBLIC_KEY and machine-encrypted, ACL-restricted configuration. No secret or private share URL belongs in public continuity records.

- Delivery Export bounds its workspace to the dynamic viewport; tabs and pane headings remain outside record scroll surfaces. The shared shell wrapper owns sticky positioning so the injected header is not constrained by its own short mount.

- RX Capture review supports explicit `prescription.eyeMode` values `pair` (legacy/default), `right`, and `left`. Shared validation and normalized-order cleanup exclude the unselected eye and its PD/height/flags; RX generation emits eye codes 3/1/2 and blanks excluded-eye optical and lens metadata. Single-eye source intake acceptance still needs a separately authorized synthetic source test. Lab’s lenses and customer-supplied lenses are separate catalogue filters; switching source requires an exact compatible lens. Patient title removal (Mr/Mrs/Dr/Ms, optional periods) is shared with the browser. Voice evidence checks preserve leading-decimal powers and flag extracted powers that disagree with quoted numerals.

- RX Capture normalizes sphere/cylinder/ADD with the shared lossless power formatter at the normalized-order boundary and when rendering saved review values: PLANO/PL sphere becomes `0.00`, and leading-decimal negative cylinder becomes `-0.75`. Invalid/non-quarter powers are not rounded into valid prescriptions. The eye selector shares the Prescription heading row on desktop and wraps below it on small screens.

- RX Capture submission and staged-release retry use the themed native HTML `#submissionDialog`, with explicit confirm/cancel, Escape dismissal and browser-managed modal focus. Ctrl shortcuts do not run behind the modal. Review field focus measures the shell header, sticky submission bar and VisualViewport before revealing a covered field. RX Capture opts into `RxCombo` `keepOpenOnScroll` so dropdowns reposition during this scroll; other consumers retain the default close-on-scroll behavior.

## Customer creation and linking

Migration 059 adds the QBO module's local customer registry and company-scoped customer jobs. The OptiLens Local creation entry point is the automation-manager customer POST API documented in the QBO invoice sync runbook. Apply-mode invoice sync uses the Innovations customer master and existing QBO mappings. Local saves commit the customer and its queued job together. Customer destination states and core audit events record each outcome. QuickBooks-only records do not trigger upstream sync.

## FedEx in Delivery and Export

- Innovations shipping methods were verified with a read-only query of dbo.ShippingMethods. DHL Express is method 16 and FedEx is method 17. Both are eligible for export document preparation. New FedEx certificate drafts default to the FedEx Padded Pak unless a package was selected explicitly.

- Automation shares the Delivery & Export `--erp-*` tokens in `public/styles/system.css`: neutral canvas, square panels, gray header bands and compact controls. Automation-only rules cover QuickBooks review/reconciliation and File Generation without changing their actions or other modules.

- Dev preview scratch database selection is applied after vault merging. `OPTILENS_DEV_DB_SERVER` is a process-scoped optional listener override requiring preview mode and `OPTILENS_DEV_DB_NAME`. Migration execution retargets legacy app-database `USE` statements to the connected database; fresh initialization tolerates absent legacy patient-name columns and unconfigured mailbox seeds.

- Automation QuickBooks header owns Compare and the CSV scope/download controls; review action delegation is scoped to the enclosing sync card so header controls retain their behavior. Sync-detail events refresh exact duplicate-error suppression while distinct review failures remain visible.

- Automation uses a viewport-height flex workspace: QuickBooks Sync removes its outer card border/gutters and lets the invoice area fill remaining space; other tabs retain their own scrolling. Header buttons, CSV link and scope selector share a 34px height, with a page-local 4px control radius.

## Change in Inventory

- Automation → Change in Inventory is an administrator-only calculation and history workspace. It subtracts the prior reviewed close from the current reviewed close in exact BBD cents, using lenses, miscellaneous, and separately valued frames only. A positive change debits Inventory and credits the cost-of-sales offset; a negative change reverses the sides. Zero produces no proposed journal.
- The operator supplies the source report reference and approved values; monthly revisions are append-only in the private application database. The previous saved close is optional input, not a substitute for a valuation report. The dashboard counts only the latest saved revision for each month.
- Migration 061 belongs to Automation, not the QuickBooks module. There is no journal creation, QuickBooks sync, automated stock valuation, or legacy backfill in this milestone. Configure and authorize those separately; never include production valuations or account identifiers in repository fixtures.
