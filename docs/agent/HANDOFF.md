# Work Handoff

## Walk-in payments pipeline (2026-12-24)

Status: Built on `claude/payments-walkin-pipeline`. Awaiting owner review. Not deployed; migration 063 applied nowhere.

- Payments now has a capture form, matching queue, approval, Innovations verification, a QuickBooks payment leg and a reconciliation view. Both posting switches are off by default.
- Innovations has no operation that creates a receipt, so staff key it once and OptiLens verifies it.
- Fixed in the existing comparison: a reversed Innovations receipt was treated as live, because Innovations marks only the reversing entry.
- Not done: any QuickBooks sandbox write. `test/rx-generator.test.js` fails on untouched master too.
- Do not post customer payments, change historical transactions or deploy until the owner approves. Next steps and open decisions: `docs/PAYMENTS_RELEASE_PLAN.md`.

## Inventory Intelligence audit fixes (2026-12-24)

Status: Complete in code. Host verification is recorded in the pull request.

- Fixed: disagreeing shelf counts now gate ordering; the draft PO applies the same gate; queue freshness uses full scans only; interrupted, partial and row-limited scans are shown; full scans read up to 20,000 rows; reviewed stock problems return after 30 days; bulk approval skips warnings; stock turn is annualised; Change in Inventory warns that the change is unreconciled and flags a prior close that differs from the saved one.
- No migration, source write, accounting posting, schedule or permission change.
- Lens cost basis is settled: BBD per lens, equal to USD per pair at 2:1. Valuations were already right.
- Open owner decisions: whether clearance publication needs a reviewed write-off, and whether invoiced stock-lens sales count as usage. Month-end reconciliation needs immutable per-item snapshots; the current snapshot table can be overwritten.

## Face sign-in and employee attendance

Status: Incomplete — foundation only; no user-facing feature or deployment.

- The user requested camera-based face sign-in, kiosk clock-in/out, a post-login clock-in prompt, signed-in break/clock-out controls and attendance linked to the CV Web employee account. They requested an in-house face authentication implementation.
- Added `lib/attendance/transitions.js` and `test/attendance-transitions.test.js` on `codex/face-attendance-foundation`. The pure rules cover work, break and clock-out transitions; they are not wired to storage, an API or a UI. Transition validation alone does not provide transactional concurrency or request idempotency.
- CV Web source has employee records linked to login users, but searches found no attendance interface. Neither inspected checkout contains an existing face-authentication implementation. A secure recognition/enrollment design, presentation-attack testing, identity linking, attendance persistence and a CV Web receiver still need implementation and verification. Do not treat a camera image or a client-reported match as authentication.
- Validation: three focused transition tests and `npm run check` passed; `git diff --check` passed. The full suite was interrupted before completion; no full-suite result is claimed.
- Blocker: no vetted and tested recognition/liveness component or verified CV Web attendance contract is available in the inspected source. The requested authentication cannot safely be enabled based only on a face-matching prototype. No additional approval is assumed necessary for the requested implementation; live source writes and deployment must follow task scope and repository safeguards.
- Next action: inspect CV Web's current employee schema and design a versioned, idempotent attendance receiver and explicit local-to-CV employee mapping; evaluate an on-premises recognition component and independently test spoof resistance before exposing sign-in or kiosk punches.

## Payments review release (2026-11-19)

Status: Complete — no active handoff.

- Current state: read-only Payments workspace, reconciliation model, source/QBO reads, authenticated GET route and QBO edition ownership are implemented. No accounting/source write endpoint, migration or schedule is introduced. CV Web remains unchanged in this milestone.
- Affected files: `lib/qbo-payment-*`, `lib/qbo-invoice-sync.js`, `lib/edition.js`, `server.js`, Automation HTML/JS, Payments JS/CSS, payment tests and continuity records. See `docs/PAYMENTS_SYNC_BUILD.md` for the remaining implementation sequence.
- Tests: 31 initial focused tests and all 95 QuickBooks/edition tests passed. Synthetic desktop/mobile browser checks passed with zero write requests and zero page errors. Syntax and whitespace checks passed. A harmless development sandbox company read succeeded.
- Deployed `fba3429` to master through the existing loopback update control and guarded updater. Browser build, syntax/database smoke checks and restart succeeded; Host Monitor verification reported all systems online. Public and loopback application fingerprints match after restart. The payment script is served over trusted HTTPS, and an unauthenticated review request returns 401.
- Harmless production verification: source receipt/allocation schema read succeeded. A five-receipt comparison completed against production QuickBooks: one matched candidate and four exceptions; posting remained disabled. Only aggregate counts were retained. No source or accounting transaction was written.
- Exact validation limitations: both development full-suite attempts stopped progressing after 132 passing tests and were interrupted. The host advisory suite reported an assertion failure in `test/innovations-sync-worker.test.js:65` (fixture row returned `ok:false` instead of `ok:true`); this is outside the Payments files. Full-suite success is not claimed. Live authenticated browser verification timed out; synthetic desktop/mobile checks and the live host comparison passed.
- No deployment or health-restoration step remains. Future payment-write and CV Web milestones remain in `docs/PAYMENTS_SYNC_BUILD.md` and require their own accounting decisions and controlled-write authorization.

- Repository: `classicitbb/optilens-local`
- Status: Complete — no active handoff
- Last synchronized: 2026-11-18





## Automation production deployment (2026-11-19)

Status: Complete — no active handoff. Earlier restart blocker superseded by the successful Payments release restart.

- User explicitly authorized publishing to master and production. PR #134 merged as `48f2088`; the active production checkout is clean on that revision. The earlier pending-authorization notes are superseded.
- Implemented Delivery & Export operational tokens, attached status cells, header Compare/CSV controls, duplicate-error suppression, equal-height controls, softened corners and a borderless viewport workspace. Also included scratch-preview configuration/migration isolation and fresh-database migration fixes.
- Affected files: Automation HTML/JS, QuickBooks review JS, shared system CSS, config/migration runner, migrations 027/051, focused preview tests and continuity documentation.
- Local validation: 29 focused tests, JavaScript syntax and whitespace checks passed. Preview scratch initialization applied all 57 migrations with zero on repeat. Earlier desktop header and CSV-scope behavior was browser-verified; final viewport visual verification was blocked by browser timeouts. The user deferred the preview connection issue.
- Production validation: guarded update built browser assets, passed smoke checks and its full application suite (788 passed, 2 skipped, 0 failed). Migration runner applied zero pending migrations. Public HTTPS serves the new full-window, equal-height and borderless CSS. Host Monitor verification passed; service and both databases remain online.
- The earlier unelevated restart failed with `Access is denied`. That blocker is superseded: the Payments release used the existing loopback update control, the guarded restart completed, and public/loopback liveness and Host Monitor verification passed. No operator elevation step remains for this deployment.

## Windows workstation cutover

### Protected credentials follow-up

- Deployed `23ea8d5`. The live-data gateway now prefers the readable Windows-protected connection over the legacy passphrase. DPAPI stderr is captured and an unreadable stored mailbox password reports that it needs reconnecting. Verified protected gateway startup, both database health checks, and the monitor harness. Preserved the abandoned Innovations sync lock under a backup name after verifying its recorded process was gone.
- Validation: the guarded update passed the UI build and smoke check. Its advisory suite failed the worker request fixture while the live lock was present. All 10 protected-store and worker tests passed in the development checkout. The separate in-app update launch warning was not reproduced through the guarded PowerShell update.
- Latest health: HTTPS, app SQL, source SQL, and the protected live-data gateway were verified. Innovations cloud sync still reported an error after the lock recovery, and its log recorded an unreachable receiver. A successful new hot sync remains unverified.
- Blocker and next action: three enabled mailbox passwords could not be decrypted under the destination identity. Reconnect the affected mailboxes through the supported account setup under the destination service account, or obtain explicit approval for protected migration from their original Windows identity. Then verify mailbox sync through its normal read path. No saved mailbox value was changed.

- Monitor update blocker resolved in `f6805f8`: the generated executable and icon are no longer tracked. The live local executable matched the prior shipped build before the one-time reconciliation. The guarded update passed the UI build, smoke check, and application tests, then restarted the service and rebuilt the monitor. The live checkout stayed clean after the rebuild and the monitor harness passed.

- HTTPS monitor follow-up: the old monitor searched the local machine's IIS certificate store. Updated it to verify the site's actual HTTPS listener and display the exported public root on split hosts. Built and replaced the workstation monitor executable with a rollback copy, verified the interactive process and site health, and did not restart the Node service. Source changes remain in the working tree. Captured the staged installer requirements in `docs/procedures/install-or-move-optilens.md`.

### QuickBooks connection follow-up

- Current state: the workstation selects production. Its protected production store has no application identity or refresh token. The old host previously reported no usable store. Paused the QuickBooks invoice schedule pending authorization verification.
- Validation: confirmed store presence and readiness without reading secrets into output. No OAuth exchange or invoice sync was run.
- Blocker and next action: the authorized operator must run `npm.cmd run qbo:auth:seed-production` from the workstation service checkout under the Windows service account. Use the existing Intuit production app identity and company ID in the local prompt. Then authorize the company through the CV Web integration before verifying the connection and restoring the schedule.

Status: Complete — no active handoff

## Automation capability tooltip (2026-11-18)

Status: Complete — no active handoff.

- Moved the four planned Automation capability cards into the end-of-tab-row help tooltip. The capabilities tab now provides a compact pointer to that tooltip. Affected files are `public/automation.html` and `public/styles/pages/automation.css`.
- `npm run check`, `node --check public/automation.js`, the design-system tests, and `git diff --check` passed. PR 130 was merged and the active workstation updater deployed the change. Public health reports the new application revision, live CSS contains the tooltip list rules, and live JavaScript contains the tooltip dismissal behavior. Host Monitor verification passed.

- Stock Submissions console fix: changed the live workstation task action from direct Node execution to `wscript.exe` with a protected host-local launcher. Task Scheduler's triggers, principal, and settings matched before and after the change. A benign hidden-process probe preserved a nonzero exit code. The first normal scheduled run through the new launcher completed with exit code 0. The task remains visible in Host Monitor.

- Current state: the operator confirmed a clean production checkout on `master`, healthy application liveness, a running Host Monitor, and 14 registered modules. The harness reported active source `N/A`, so this baseline does not establish source connectivity. The Windows client workspace has Node 26 and Git. Codex Desktop is registered and Claude Desktop is running. Both clients share repository instructions through `CLAUDE.md` importing `AGENTS.md`. Desktop instruction loading and the service rehearsal remain unverified.
- Affected files: `AGENTS.md`, `CLAUDE.md`, `docs/WINDOWS_WORKSTATION_CUTOVER.md`, `docs/agent/PROJECT_KNOWLEDGE.md`, and this handoff.
- Validation: `npm.cmd run check`, the Claude import check, and `git diff --check` passed. The full suite finished with 703 passes, 1 skip and 13 failures. Installer checks reported PowerShell module execution restrictions and a failed disk-capacity probe, although the Node filesystem probe reported free space above the installer threshold. RX generation requires a source catalogue absent from this checkout. The commercial invoice PDF test also failed and needs a retry in the rehearsal environment.
- Focused rehearsal baseline: 63 tests passed across edition permissions, Windows protected storage, QuickBooks worker safety, job floor, and RX Capture. No production connectors were used.
- Confirmed scope: move the internal Node service and Host Monitor to the Windows PC. Keep the database and existing Technitium DNS server in place. The monitor targets the local listener and invokes local lifecycle scripts. Its existing HTTPS & DNS controls assume local IIS and Technitium, which remain managed on the original host during the move.
- DNS and desktop validation: from the PC, the OptiLens hostname resolved to the documented current address and its trusted HTTPS liveness check passed on an approved retry outside the sandbox. The certificate setup page returned HTTP 200, and a validated TLS handshake confirmed the current site certificate is trusted and supplied its expiry. The WinForms monitor compiled in a temporary directory. TLS tests passed 5 with 1 skip. No database install, secret provisioning, task change, or DNS change was performed.
- Source task inventory: Host Monitor running and Watchdog ready. Chemistry Catalog Sync, Clearance Catalogue Daily, QuickBooks Invoice Sync, RX Alias Catalog Sync, RX Submissions, and Stock Submissions were ready. Actian Lens Status Sync and Zen Mirror Sync were disabled. `Ready` shows registration state. Inspect dependencies and last results before assigning each scheduled business workflow to a single host. Scripts that take task arguments may contain credentials, so keep those definitions host-local.
- After-hours source inventory: the DNS service was running. Five of the six ready business tasks had a successful last result, while QuickBooks Invoice Sync returned a nonzero result. The current watchdog uses a service-account logon and the Host Monitor uses an interactive logon. No task definitions or arguments were changed.
- PC staging and branch review: both feature snapshots match changes already present on `master`. The separate service checkout now tracks the authoritative GitHub remote and is clean at `1e84d2d`. `npm.cmd ci --no-audit --no-fund` installed dependencies and built the UI without modifying tracked files. `npm.cmd run check` and a temporary WinForms monitor build passed. The PC had no listeners on the application or HTTPS ports, no OptiLens scheduled tasks, and no staged live configuration.
- Staged full-suite validation: `node --test --test-force-exit test/*.test.js` with Git for Windows OpenSSL on the test process PATH passed 725 tests with one failure and no skips. The remaining failure is `test/rx-generator.test.js`, which requires a source-derived RX catalogue absent from staging. No production catalogue sync was run.
- Production health baseline: `GET /api/health` verified that the app and source databases are online and source writeback is enabled on the current host. The live endpoint exposes an application fingerprint, which is separate from the Git commit. The existing SQL listener accepted a TCP connection from the PC. Database authentication under the destination service identity remains unverified. No business operation was invoked.
- Source access and cutover authorization: the operator authorized stopping the old service and named the destination Windows account. Remote Desktop Commander reached the approved controller and the documented SSH connection verified the old host’s clean checkout at `1e84d2d`, matching staging. The inventory confirmed source database credentials are configured and reported presence only. The PC has a verified copy of the existing public CA certificate in the staged app’s certificate directory. No private key was copied and no trust-store changes were made.
- Destination provisioning: verified the authorized elevated Windows session and the operator’s authorization for protected settings and certificate issuance. Staged the production runtime configuration, vault, and new HTTPS leaf via an encrypted package and restricted the files to the service identity, SYSTEM, and Administrators. The original IIS certificate and CA key stayed in place. Verified both database connections with harmless reads and the new leaf with trusted TLS locally and from the old host. Added a Node-only inbound firewall rule for web traffic on the verified static LAN address. The staged service remains stopped under its intentional-stop guard.
- Catalogue and data validation: the read-only catalogue build needed a local pricing snapshot. Transferred the existing generated catalogue and pricing files directly from the source over trusted HTTPS. RX generator tests passed 10 of 11, with the remaining preview test requiring the RX order sequence file. Source inventory confirmed that the order sequence, RX staging and archive files, and protected live gateway startup state exist on the old host. Preserve the final sequence and queues after quiescing writers and reprovision the gateway under the destination account before enabling it. No prescription was generated, released, or copied through chat.
- Active cutover: verified successful registration of the password-logon watchdog under the selected local account. Stopped the old app intentionally after pausing the two source submission schedules. Direct trusted HTTPS transfer copied 790 staging and archive files plus the final RX sequence and reprotected live gateway startup state on the PC. Started the new service with `npm.cmd run app:start`; its trusted HTTPS health check reported both databases online, and the RX generator tests passed 11 of 11. The original database and IIS binding remain in place.
- Monitor fix: the initial tray only appeared in Windows session 0. Created the operator's desktop shortcut, stopped the background tray process, and started the interactive monitor task. Verified that the shortcut exists, the tray is running in the signed-in desktop session, and `node scripts/monitor-harness.js verify` reports all systems online. Updated the interactive startup task to release the global tray mutex by closing any matching session-0 monitor before launching the tray. Verified the updated task definition and a running desktop monitor. Reboot and fresh sign-in were not tested.
- Temporary staff routing: the old host briefly forwarded the shared URL through validated HTTPS to the PC while DNS was pending. After the direct DNS check, the forwarder was disabled. The latest source-host inventory listed no OptiLens task registrations and confirmed the service was stopped with startup disabled.
- Submission setup: verified the CV credential and Innovations incoming share, registered both submission schedules, and enabled RX Submissions after verifying its password logon and runner. Stock and RX each returned exit code 0 on their first observed scheduled runs. No synthetic order was submitted or released.
- DNS and source retirement: the operator saved the A record. Verified the authoritative response and that the shared HTTPS URL returned the PC's application startup timestamp. Disabled all ten original source tasks and the temporary forwarder, stopped the old monitor, disabled automatic startup of the stopped source service, and deactivated its fallback startup launcher. The old service's prior start mode was Automatic for rollback. Technitium continued running on the source host.
- Destination task inventory: the Host Monitor feed shows all ten original tasks. Host Monitor, Watchdog, Chemistry Catalog Sync, RX Alias Catalog Sync, RX Submissions, and Stock Submissions are active. Actian Lens Status Sync and Zen Mirror Sync remain disabled as before. Both legacy scripts are absent from both checkouts. Clearance Catalogue Daily is registered disabled because its no-publication dry run returned `503 INCOMPLETE_SOURCE`, despite locally reprotected credentials. QuickBooks Invoice Sync is registered disabled with its original apply argument because both hosts reported no usable protected QuickBooks configuration. An automatic command policy rejected disposal of the temporary clearance transfer key, which remains confined to the operator's temporary profile directory. The production publisher and QuickBooks apply were not invoked manually.
- Innovations sync recovery: the legacy-task warning appeared because the old service's machine-level `OPTILENS_SYNC_WORKER` setting had not carried over. The old worker was stopped before transferring its fingerprint directory, worker state, and pricing mirror watermark directly over trusted HTTPS. Restored the in-service worker and vault-backed credentials on the PC using the documented `OPTILENS_SYNC_WORKER` and `OPTILENS_SYNC_USE_CREDENTIAL_VAULT` settings. The guarded restart and monitor harness passed. The shared health endpoint reported worker mode online with a successful last run, and logs confirmed successful hot and warm tiers. The temporary transfer firewall rule is disabled. No artificial website request was injected, so the request poller's handling of a newly queued request was not exercised.


## HeroUI interface refresh

Status: Complete — no active implementation handoff.

- Added the shared HeroUI command palette, themed module controls, and standalone screen updates. Both BeSwift editions load the same locally bundled popup interface and retain their existing job controllers. The WinForms monitor uses the project palette and wraps its action groups on narrow windows.
- Build assets with `npm run build:ui`. The npm install lifecycle and beta packer handle this in their normal flows. Project Codex configuration and the React agent skill are included.
- Verified the HTML entries and popup flows in Edge with fixture responses, and compiled the monitor with the Windows .NET Framework compiler. The local RX-generator test requires a synchronized source catalogue. The HTTPS test skips when OpenSSL is absent.
- The host deploys the app and WinForms monitor through the guarded updater. Publish the beta extension through its signed host update feed. The stable extension is available as an unpacked build.

## Clearance catalogue — deployed

Status: Complete — no active handoff.

- Owner authorization covers production activation, new private-link/key configuration,
  initial outbound publication, daily scheduling and scoped commit/push.
- The unlisted website catalogue is live with plain fixed 80px optical grids, larger text
  and a compact sans-serif header. Multifocals sell complete pairs; single vision sells
  eaches. Admin family visibility is a website-only overlay that survives snapshot updates.
- Source inventory and recommendation records are read-only in this workflow.
- Token-checked database RPCs serve only allowlisted sale data. RLS denies anonymous table
  reads and management RPC execution; the authenticated admin role gates family changes.
- The protected publisher configuration is machine-encrypted and ACL-restricted. The daily
  task runs at 06:00 America/Barbados. Its unattended test completed with result 0 and a
  newer, positively acknowledged database snapshot. No secret values are recorded here.
- Fixed the live metadata timeout by loading names and optical metadata in the stock read.
  Fixed the edition asset-classification test. The final host suite and health verification
  passed. Earlier full local suite passed 629/629 and focused final inventory tests passed.
- Website desktop and 360/390px live checks passed: no page overflow or script errors, and
  wide grids scroll within their containers. Real signed-in product suppression was not
  performed; admin hide/restore and transport mapping have deterministic test coverage.
- No active blocker, approval requirement or implementation remains for this request.

## Objective and current state

### Status Update scanner sounds, duplicate feedback and breadcrumb — deployed

Status: Complete — no active handoff.

Deployed code revision `cf8a91d` on 2026-10-22 from `codex/job-floor-scan-alerts` through the guarded updater, continuing the approved screen deployment. Successes play a loud synthesized double high toot; validation/source/network/HTTP and unconfirmed-result errors play three descending low notes. The fixed result area retains labeled success/error text and colored cues. Enable sound unlocks audio from a gesture and plays a safe success sound check; interaction also unlocks audio automatically, including immediate validation feedback while the first resume completes. Browser/mute/device volume still controls actual audibility; physical scanner/mobile speaker loudness has not been measured.

Identical tray/status/mode entries still queued in this page are rejected visibly/audibly without a second request. Other trays remain ordered and failed/completed entries can be retried. Existing source row locks and the verified `alreadyApplied` no-op remain unchanged; that no-op now displays Duplicate/no change with the error cue instead of a fresh success. No arbitrary time-based debounce or source write rule was added. The default header keeps Status Update after OptiLens Local below the shell's 900px cutoff, wrapping on very narrow screens.

Validation: `npm run check`, JS syntax, whitespace checks, focused UI/source tests and full local suite passed (619/619). The host suite, smoke check, restart and `node scripts/monitor-harness.js verify` passed; host checkout was clean. Headless Edge fixtures at 320/446/530/1366px verified breadcrumb visibility, no horizontal overflow, audio activation, confirmed success/error/no-op cues and rapid duplicate suppression with no page errors. Real OfflineAudioContext rendering produced non-silent unclipped success/error waveforms (peak below 0.8). Four intercepted fixture-only POSTs exercised outcomes; none reached a source system. Signed-in external Edge at 530px confirmed the live breadcrumb, Enable sound changing to ready, and an empty-input validation error with the tray field blank. No live tray/order request was submitted. The test error was cleared by reload and the viewport override was reset.

Affected files: `public/job-floor.html`, `public/job-floor.js`, new `public/job-floor-sound.js`, `public/styles/pages/job-floor.css`, new `test/job-floor-ui.test.js`, `docs/JOB_FLOOR_STATUS_UPDATE.md` and these records. The host remains on the deployment branch outside automatic master updates until merge/return through the guarded flow. This deployment record may be a documentation-only commit ahead of the running code revision.

### Status Update default header refinement — deployed

Status: Complete — no active handoff.

Replaced the separate scanner title/menu with the default shared header. Status Update retains launcher, brand/home, theme and account controls; it omits update/notification/annotation/help/AI icons and search, including search and AI shortcuts. It skips update polling/notices because this screen has no update control. Live/Preview controls and their obsolete CSS/DOM dependencies were removed. Scans retain the prior default: live only when the server reports writes enabled, otherwise preview; a failed status reload also returns to preview. Server authorization/write gates remain unchanged. This supersedes the custom header/menu description in the earlier Status Update record below.

Code revisions `255db1b` and `50c5564` deployed on 2026-10-22 through the guarded updater from `codex/job-floor-default-header`, under the ongoing screen deployment authorization. Local `npm test` passed 611/611; syntax and whitespace checks passed. Both guarded runs passed smoke checks and host tests. Signed-in external Edge at the annotated 530px width confirmed the default header, no removed controls/annotation script, working launcher, inactive search/AI shortcuts, 134px result log and no horizontal overflow. Local fixtures passed at 320px, 446px, 530px, 600px and 1366px; two intercepted fixture-only submissions verified the enabled/disabled scan modes, with no real source write. The live tray field was left blank, and the temporary viewport override was reset.

Affected files: `public/job-floor.html`, `public/job-floor.js`, `public/shared.js`, `public/styles/pages/job-floor.css`, `docs/JOB_FLOOR_STATUS_UPDATE.md`, and these continuity records. The host remains on the deployment branch outside automatic master updates until merge/return through the guarded flow. The deployment record may be a documentation-only commit ahead of the running code revision.

### Inventory Intelligence bins, compact queue values and vertical density — deployed

Status: Complete — no active handoff.

Queue names show the readable lens name plus compact diameter/base/add values, for example `70 mm · 4.00 · +3.00`, without the words Diameter, Base or Add. This supersedes the name-only interpretation in the preceding deployment. Review retains the explicit optical labels and SKU. Queue metadata retains SKU and replaces the visible six-part database key with source bin locations. The read-only identity lookup joins `MFTypes` and reads `LensItem.Bin_R` / `Bin_L`; Single Vision shows R only, and Progressive/Bifocal show R and L separately. Trifocal/Double Segs follow the same two-bin convention. Unknown families and missing bins remain explicit. Read-only source schema and family/bin sample queries succeeded; family numbers vary by material, so classification uses the source family name.

Queue cell padding, line height, header controls and action gaps are tighter. A queue-only checkbox rule removes the shared 40px input minimum that inflated headers and short rows. Local external Edge with synthetic data at the annotated 1528px width verified both-bin versus right-only display, missing-bin fallback, no database key in item metadata, and full lens descriptions. The same fixture's header shrank from about 81px to 44px, with shorter body rows in both evidence and recommendation sections.

Deployed correction revision `66ff9b4` on 2026-10-22 from `codex/inventory-bins-density` through the guarded updater, continuing the approved deployment. Smoke check, all 611 host tests, restart and `node scripts/monitor-harness.js verify` passed; the host checkout is clean. Signed-in external Edge at 1528px verified restored optical values without field labels in queue names and preserved side-specific bins. The prior live check verified explicit optical details in Review; its display path is unchanged by this correction. The live table header measures about 44px; the temporary viewport override was reset. The host remains on the deployment branch outside automatic master updates until merge/return through the guarded flow.

Affected files: `lib/inventory/source-adapter.js`, `public/business-metrics-inventory-intelligence.js`, `public/styles/pages/inventory-intelligence.css`, `test/inventory-intelligence-http.test.js`, `test/inventory-intelligence-labels.test.js`, and these records. Focused inventory tests passed 106/106; `npm run check`, changed-JS syntax checks and `git diff --check` passed. No application scan, business decision or source write was performed; the earlier fixture scan used the automated-test in-memory store only.

### Inventory Intelligence lens descriptions — deployed

Status: Complete — no active handoff.

The queue now shows the readable lens name, diameter, base and add power, wrapped inside the Item column. Review shows the same description with SKU directly beneath. Each queue page resolves current identities in one bounded read-only Innovations lookup; saved recommendation evidence remains unchanged and available if the source lookup fails.

Deployed code revision `16acdfd` on 2026-10-22 through the guarded updater from `codex/inventory-lens-labels`. Host checkout is clean; smoke check, all 606 host tests, restart and `node scripts/monitor-harness.js verify` passed. Signed-in external Edge verified the annotated item in Everything (its existing recommendation is already decided), the full Review heading and SKU, and queue label widths staying inside the Item column. No scan, business decision or source-system write was performed.

Affected files: `lib/inventory/source-adapter.js`, `lib/inventory/routes.js`, `public/business-metrics-inventory-intelligence.js`, `public/styles/pages/inventory-intelligence.css`, `test/inventory-intelligence-http.test.js`, and these continuity records. Inventory tests passed 101/101 locally. The subsequent Status Update deployment below retains these changes. Automatic updates from master require the deployment branch to be merged and the host returned to master through the guarded flow.

### Status Update reference layout — deployed

Status: Complete — no active handoff.

Matched the mobile reference with an edge-to-edge light scanner screen, centered title/menu, initially empty white fixed-height results, compact Status/Tray ID rows, and underlined fields. The menu retains Apps and Live/Preview controls. Disabled assistant injection and shortcut initialization for this page, including after auth/edition refresh. Files: `public/job-floor.html`, `public/styles/pages/job-floor.css`, `public/shared.js`, `docs/JOB_FLOOR_STATUS_UPDATE.md`, and these continuity records.

Deployed code revision `ed8d48b` on 2026-10-22 through the guarded updater from `codex/job-floor-reference` after explicit deployment approval. Smoke check, the host application suite, restart, and `node scripts/monitor-harness.js verify` passed. The host checkout was clean. Signed-in external Edge confirmed the live layout, selected source status, Apps/Live/Preview menu, 134px result area, tray field ending at 272px, no horizontal overflow at 446px, and zero assistant elements after Ctrl+Shift+A. The temporary viewport override was reset. No tray was entered or status update submitted; a physical mobile keyboard was not exercised. The host remains on the deployment branch outside automatic master updates until merge/return through the guarded flow.

Local verification: syntax checks and `npm run check` passed; Job Floor/source/design-system tests passed 35/35. Fixture Edge checks passed at 320px, 446px, 600px, and 1366px with no page errors or POST requests. The earlier local full-suite result was 605/606 during concurrent Inventory edits (separator encoding assertion); the authoritative host suite subsequently passed during deployment.

### Inventory Intelligence compact queue and splitter — deployed

Applied the annotated cockpit density changes in `public/business-metrics-inventory-intelligence.js` and `public/styles/pages/inventory-intelligence.css`: removed the duplicate header title, tightened the description/scan text, scan button, caveat banner, and KPI cards; widened and shortened Search; added 6px beneath its toolbar; made the queue table edge to edge with square corners and shorter rows. The table now budgets evidence and action column widths, exposes a 2px draggable divider with arrow-key control, and keeps Actions visible when a narrow container must scroll horizontally. Recommendation text is limited to two visible lines with its full value in the Review drawer. The divider is hidden only when the queue container is narrower than the table's 1180px minimum; Actions remains sticky there.

The guarded host update deployed revision `95ee26d` from `codex/inventory-density`. Its smoke check, full application suite (489/489), restart, and monitor verification passed. A live signed-in browser check confirmed the table and Actions fit at 1366px, Actions remain visible with horizontal table scrolling at 1024px, and the 2px separator responds to arrow keys. The divider was returned to its original value and the temporary viewport override was reset. No scan, approval, order, or source-system write was performed. The update rebuilt a tracked monitor executable that remains modified in the host checkout while the monitor is running; restoring it failed because Windows holds the executable open. This is a generated artifact, not a source-code change, and a future guarded Git pull will require a controlled monitor maintenance window to clean it.

### Inventory Intelligence workspace and annotated sign-in/layout changes — deployed previously

Moved Inventory Intelligence from a Business Metrics tab to administrator-only `/modules/inventory-intelligence`, retained a Business Metrics navigation link, added launcher and Launch Pad entries, and made the new workspace edge-to-edge. Scoped Business Metrics main/title padding to the annotated values and set the cockpit filter navigation to 12px. The Launch Pad username field requests autocomplete off; the password keeps `current-password` and now has an accessible reveal button. Browsers may override the username autocomplete hint.

Affected files: `server.js`, `public/index.html`, `public/app.js`, `public/shared.js`, `public/business-metrics.html`, `public/inventory-intelligence.html`, `public/business-metrics-inventory-intelligence.js`, `public/styles/components.css`, `public/styles/pages/business-metrics-layout.css`, `public/styles/pages/inventory-intelligence.css`, `test/inventory-intelligence-http.test.js`, `docs/INVENTORY_INTELLIGENCE.md`, `docs/agent/PROJECT_KNOWLEDGE.md`, and this handoff. Focused tests: `node --test test/inventory-intelligence-http.test.js test/business-metrics-overview.test.js test/design-system.test.js` passed 46/46 after the documentation update. `npm run check`, changed-JS `node --check`, and `git diff --check` passed. The workspace route and sign-in changes were already in the deployed base revision before the queue-density deployment. The live signed-in browser check above verified the workspace route; sign-in autofill behavior remains subject to browser and password-manager heuristics.

### PR #57 RX outbox fixture coverage — local tests complete; live submission pending

Added deterministic OD-only and OS-only Hashref passthrough tests, watcher disappearance/`.bad`/precedence/timeout cases, and RX worker accepted/rejected/pending completion tests in `test/rx-order-submitter.test.js`. Ran only `node --test test/rx-order-submitter.test.js`: 19 passed, 0 failed. Fixtures mock file-drop writes, network requests, and audit logging; no real order was claimed or submitted. Production code was not changed.

Affected files: the focused test file, `docs/agent/PROJECT_KNOWLEDGE.md`, and this handoff. Remaining blocker: the requested live submission has no specified approved test order/customer or eye. User clarification is pending. Authorization to submit an order was requested in the task, but the concrete target is required before claiming queued business data. No deployment is authorized by this task. Current acceptance checks file disappearance without a processed receipt; pending completion has `ok: true`. Live proof must verify a processed receipt and matching Innovations order, including single-eye codes 1/2, rather than relying on the worker message.

Connector verification: a harmless `SELECT 1 AS ConnectionVerified` succeeded against Innovations using host-local integrated authentication on the running SQL instance. The default-instance attempt failed with SQL connection error `[2]` and login timeout; read-only service inspection identified the running instance and the subsequent read succeeded. No service/configuration changes were made.

Next executable action: `node --test test/rx-order-submitter.test.js` reproduces the local coverage. After the user identifies the approved test target, inspect its exact outbox row and use the configured authenticated submission flow; do not run the generic claim worker against unspecified queued orders.

### CVWeb stock-order bridge deployed; RX transmission is healthy

On 2026-10-05, read-only local checks confirmed that the **OptiLens Stock Submissions** scheduled worker is registered, `Ready`, and successfully ran at its five-minute cadence (latest result code `0`). Its action invokes `scripts/stock-submissions-cli.js --max 3` from the authoritative checkout. The local submission audit contains no `stock_submission.claimed`, `stock_submission.finished`, or `stock_submission.failed` event since 2026-09-11; the only recorded production-style stock releases are from 2026-09-09. This finding applies only to finished-stock website orders, not prescription RX orders.

The safe CVWeb MCP inspection confirmed the root cause: the checkout-to-stock-outbox bridge migration (`20260907180000`) was absent and `orders` had only the RX-submission enqueue trigger, not a stock-submission enqueue trigger. Thus checkout orders never created rows in `stock_order_submissions`. The outbox contained 10 `staged` entries and 2 historical `released` entries, with no approved/claimable entries. Separately, all 12 recent store orders lack a numeric Innovations SKU, and their 18 item lines have neither a SKU nor an OPC code, so none currently meet the required eligibility gate.

On 2026-10-05 the user explicitly authorized the bridge deployment through CVWeb's connected Supabase MCP. The exact source migration was applied: it adds the `order_id` link, idempotency index, bridge function, and triggers on `orders` and `order_items`. Post-deployment read-only verification found the bridge function, `order_id` column, and both stock enqueue triggers present. The outbox remains at zero approved rows and two released historical rows; the deployment did not claim, resend, or release any order. The local `/_stock_submissions/next` operation remains intentionally unused because it claims a row.

Read-only CVWeb MCP checks found 30 `submitted` RX records. Follow-up on the three latest RX submissions (CVWeb Gatekeeper IDs 32, 33, and 34) corrected the prior “accepted by Innovations” conclusion: CVWeb records them as submitted and the local log says `outcome: accepted`, but a read-only Innovations MSSQL lookup found no corresponding orders in the send-time window. Local `rx-order-submitter` log events show each file disappeared from Incoming without a `.bad` file. `stock-order-generator.checkReleaseOutcome()` currently interprets any missing Incoming file without a `.bad` sibling as `accepted`; it does not verify that the file appears in `Incoming/processed` or that Innovations created an order. Thus the observed CVWeb status is a false positive for these three, and there is no evidence they printed. Earlier attempts for these submissions failed with `The sending contract's lab number must be a positive number`; after staff re-approved them, the file-drop path reported success under the flawed disappearance check. RX orders do not need a stock SKU. Two RX records are cancelled; one has the explicit error that no ERP account was assigned.

Affected files: no local application files changed; CVWeb's production database schema received the scoped stock bridge migration. Checks run: read-only elevated Task Scheduler inspection; local audit-log review; `schtasks` visibility check; CVWeb Supabase MCP reads of the stock and RX outboxes, order eligibility, triggers, migration history, and post-deployment trigger/function/outbox verification; Innovations MSSQL read-only lookup for RX source orders. Current blocker: the three latest CVWeb RX submissions are marked submitted without matching Innovations order records; the sender's intake check reports a false positive when a file disappears. Approval required: correcting the receiver-verdict logic is a local code change; any retry/resend/claim/release of the three orders remains an external business-data action and requires explicit authorization. Next action: change RX verdict reconciliation to require positive evidence from Innovations' processed archive (and distinguish pending/unknown from accepted), add a regression test for a missing file with no processed receipt, then diagnose the original three files' watcher destination before any authorized resend.

### RX Capture output, active-catalogue, and recent-orders corrections — deployed and healthy

RX Capture no longer emits the `EDGE TO FIT` miscellaneous item for edged frames, including when it is present in a submitted legacy add-on list. Edging remains communicated by the frame fields. When the selected exact lens is customer-supplied (`Custom Lens`/customer lenses), the generated instructions include `customer lenses` once. Patient names now require only non-empty captured text at the normalized-order boundary; operators can correct an imperfect name in Innovations instead of being blocked by the former `LASTNAME, FIRSTNAME` validation.

Read-only source research confirmed that Innovations treats a lens configuration as active when `dbo.LensItem.Flags & 2 = 0`. The RX catalogue sync had not consulted `LensItem`; it was using Pricing Automation rows as an implicit availability filter. The sync now includes every active source configuration (whether or not it has a Pricing Automation row) and writes `active: true` onto refreshed records. This removes inactive choices and restores active configurations that pricing data had omitted.

The recent-orders table now uses a wide desktop layout with Patient name, ERP account, assigned RX number, Selected lens, Submission date, and Status. Its header stays visible while rows scroll inside the panel; desktop text does not wrap. On mobile, Selected lens is omitted so Patient name, ERP account, RX number, date, and status fit in one compact table. The RX number is taken from the numeric prefix of the generated `.rx` filename; drafts show `Not assigned`.

Follow-up local change: the search control now shares the desktop orders header with the refresh action; on mobile it becomes a full-width toolbar row beneath the heading. It is not deployed yet.

Affected files: `lib/rx-capture/order-builder.js`, `public/rx-capture-validation.js`, `lib/rx-catalog-sync.js`, `public/rx-capture.{html,js}`, `public/styles/pages/rx-capture.css`, and focused RX Capture tests. Read-only source count: 7,630 active alias configurations out of 206,820 aliases. `node --test test/rx-capture-order-builder.test.js test/rx-capture-validation.test.js test/rx-capture.test.js` passed (53/53); changed-file syntax checks, `npm run check`, and `git diff --check` passed. The guarded host updater deployed revision `b2d1ed9`, passed its smoke check and full application suite, restarted the app, and `node scripts/monitor-harness.js verify` reported all systems online. No catalogue refresh, extraction, staged file, or Innovations release was performed.

Next action: deploy the pending recent-orders search-toolbar refinement through the guarded local-update workflow, then verify in authenticated external Edge/Chrome that inactive choices are absent, an active formerly omitted choice is present, an edged draft contains no `EDGE TO FIT` item, a customer-lens draft includes the instruction, and the recent-orders table stays compact at mobile width.

### RX Capture resilience and operator-safety refinements — deployed and healthy

The local RX Capture build now retries persisted `PROCESSING` captures at Node startup, so a process interruption no longer leaves an otherwise recoverable capture indefinitely stranded. Voice intake verifies the audio duration from the uploaded bytes before sending a transcription request, rejects malformed or duration-mismatched payloads, and continues to enforce the three-minute limit from the verified value. A release that writes a hash-matching archive/incoming file before its database audit is persisted can be retried from the staged order; the UI makes that reconciliation path explicit rather than asking the operator to submit a second order.

The review UI now uses keyboard-operable radio-mode controls, a semantic customer combobox, a whole-row order activation model without nested buttons, IME-safe Enter navigation, quiet validation while a field is being edited, explicit validation once a field is committed, reduced-motion handling, and a confirmation that repeats the patient, customer, lens, and frame workflow. A patient name must be entered in the serializer-ready `LASTNAME, FIRSTNAME` form before the page enables submission.

Affected files: `lib/rx-capture/{file-delivery,openai-transcriber,routes,service}.js`, `server.js`, `public/rx-capture.{html,js,validation.js}`, `public/styles/pages/rx-capture.css`, and focused RX tests. Local syntax checks, `git diff --check`, and 77 focused RX tests pass. The guarded updater applied revision `3ea88a5`, passed its smoke check and full suite (279/279), restarted the app, and `node scripts/monitor-harness.js verify` reported all systems online. No transcription request, source-system write, staged file, or Innovations release was performed.

Next action: conduct an authenticated external Edge/Chrome check with approved non-production material for direct typing, IME composition, audio recording, stale-processing recovery, and staged-release reconciliation. Any actual transcription or release needs its own explicit authorization.

### RX Capture catalogue and LabLink account mapping — deployed and healthy

Revision `ecdf6ee` makes the RX review the one place to choose production values: Material Group defaults to active Group 1 (Resin), then filters active Material and Lens Type choices; the printed design remains a read-only capture reference; photo-only option values are never guessed; coating is selected once in review; and the exact active alias is saved with the draft. The submission form defaults to **Edged / enclosed**, provides Metal/Plastic/Rimless-Grooved mounting values `1`/`2`/`3`, merges instructions into the captured instruction, and keeps the Innovations customer number editable.

Migration `048-rx-capture-innovations-account-mappings.sql` records confirmed LabLink customer-number mappings in the private app database. It seeds the operator-supplied EFI mapping. A read-only source check confirmed that the Innovations `Customers.AccountNumber` remains the local code, so it must not be written to the `.rx` `cust_num` field. The managed mapping is used when known; otherwise the blank number must be entered by the operator rather than guessed.

The guarded host updater fast-forwarded `ecdf6ee`, applied migration 048, restarted the app, and completed successfully. Read-only checks confirmed the migration and seeded mapping. The live source catalogue was then refreshed: 4,092 active aliases and 97 coating items are available, including the active Resin and Glass groups. Focused RX tests pass 21/21, changed-file syntax and diff checks pass, the live browser confirms the new controls and the Pixel 7-width two-column prescription layout, and `node scripts/monitor-harness.js verify` reports all systems online.

Next action: select the intended active lens/coating for the real draft, verify its Innovations customer number, save the submission choices, then request final confirmation immediately before **Submit to Innovations**. That last click releases a patient RX file to the Innovations incoming route.

### RX Capture simplified draft submission — deployed and healthy

The authoritative host now implements the requested intake-first workflow. One RX Capture owner selects the ERP account, takes one or two prescription photos, reviews/corrects all extracted fields, saves an incomplete draft, optionally selects an exact active lens and coating, then uses **Submit to Innovations**. That single deliberate action generates the immutable payload, stages it, and releases it; no second-person approval queue appears in the intake UI. The confirmation makes the external delivery explicit, and the final state confirms that the released file is archived and that editing continues in Innovations.

Unclear and missing values remain visibly flagged for later work but no longer keep a reviewed capture in `NEEDS_INFO`. The builder deliberately serializes unknown optical/PD/uncut-frame values as blanks rather than inventing measurements or prescription values. It still requires a valid patient name and exact source-validated active lens alias: those are the minimum values the existing proven `.rx` serializer requires. The selected customer pre-fills the ship name; coatings are presented from the server-side RX Capture coating list. The submit route requires both `rx-capture.write` and the existing separately assigned `rx-capture.release` permission, so the only source-system/file-drop action remains explicitly authorized.

Affected files: `lib/rx-capture/{order-builder,service,routes}.js`, `public/rx-capture.{html,js}`, `public/styles/pages/rx-capture.css`, `test/rx-capture*.test.js`, and this handoff/project knowledge record. Focused RX tests pass 20/20; changed-file syntax checks and `git diff --check` pass. The guarded host updater deployed revision `c546d77`, ran its full suite successfully (221/221), and monitor-harness verification reported all systems online. No migration, live extraction, staged file, release, or external source-system write was performed.

Next action: in authenticated external Edge/Chrome use an approved non-production image to verify direct typing, missing-value warnings, optional coating choice, same-user submit confirmation, and the final Innovations-release status. That live check performs a billable extraction and a file-drop release, so it requires explicit patient-data and release approval.

Business Metrics now has a dedicated **OpenAI API — GPT-5.6 Luna** Chat API preset. It selects the existing OpenAI-compatible endpoint and the exact `gpt-5.6-luna` model ID; the generic OpenAI choice is retained for custom model IDs. Chat Completions deliberately omits `temperature` for Luna IDs because the provider rejects non-default values, while preserving the existing `0.1` temperature for other models. Revision `9cad5ec` was deployed through the guarded host updater; its host suite passed 217/217 and the saved app setting now uses Luna on the OpenAI endpoint. One minimal live compatibility request succeeded with Luna and no temperature error. Do not disable TLS verification.

RX Capture Milestone 1 is deployed as an additive feature in the existing server. `/rx-capture` is a full-screen, mobile-first authenticated page with camera/file intake, optional second image, recent owner-scoped orders, processing/failure states, structured patient/OD/OS/ADD/PD review, direct editable correction, and missing/uncertain highlighting. The backend uses the existing app database, cookie session, module access model, and Credentials Vault. It sends images server-side to the configured OpenAI Responses endpoint with strict JSON Schema and `store: false`; the API key is never exposed to the browser. The Credentials Vault is authoritative over stale machine-level `OPENAI_API_KEY` values, and a focused regression protects that precedence. Local temporary images are deleted after successful processing by default. `lib/rx-capture/normalized-order.js` is deliberately source-neutral so future manual entry, customer portal, API, and test-generator inputs can feed the same order engine.

Conditional clinical-field handling now distinguishes blank from illegible content: blank ADD is optional for single-vision or otherwise non-multifocal orders, blank prism/base values are optional even when the form prints those headings, and genuinely ambiguous marks remain in `uncertainFields`. Multifocal lens descriptions deterministically require OD and OS ADD. Seven operator-supplied prescription photos were inspected transiently from the private sample location and were not copied into the repository.

The review page now exposes every extracted lens field and an optional frame section. Frame data defaults to the explicit `TO_BE_TRACED` workflow without fabricated A/B/DBL/ED or segment heights; actual extracted or traced values can replace the blanks later. Missing frame and lens details no longer create `NEEDS_INFO`, while uncertain extracted values remain visible. Failed reprocessing with an older normalized order now labels the retained values instead of accidentally relying on CSS overriding the `hidden` attribute.

Milestone 1 does not include approval, lens/coating/frame catalogue workflow, deterministic `.rx` serialization, staging, or Innovations release. The guarded host deployment fast-forwarded the requested branch through revision `189bfb9`, passed smoke and the full 196/196 host suite, applied `043-rx-capture.sql`, restarted the application, and ended with all systems online. Read-only SQL verification confirmed the migration checkpoint, both `rx_capture` tables, and both permissions. Unauthenticated checks confirmed `/rx-capture` redirects to sign-in and `/api/rx-capture/orders` returns 401. No vault readout, billable model call, source-system write, or real patient-image test was performed.

RX Capture affected files are `database/043-rx-capture.sql`, `lib/rx-capture/*`, `public/rx-capture.html`, `public/rx-capture.js`, `public/styles/pages/rx-capture.css`, `test/rx-capture.test.js`, plus small registration/configuration changes in `server.js`, `lib/auth.js`, `lib/dashboard.js`, `lib/migrations.js`, `public/app.js`, `public/shared.js`, and `.env.example`.

RX Capture next acceptance action: assign RX Capture access to a test employee, then use an approved non-production prescription image in authenticated external Chrome or Edge to verify create → processing → review → correction → reopen with direct typing. A real extraction sends sensitive image data to the configured provider and may be billable, so it requires explicit authorization and must not invoke any Innovations release path.

RX Capture Milestone 2 is deployed in revision `536a0ad`. An employee can save an exact production configuration for a `READY_FOR_REVIEW` capture: customer number/sequence, ship name, source-validated 13-digit lens alias, optional exact coating/add-on SKUs, explicit uncut or edged frame mode, mounting code, and instructions. The deterministic builder validates the reviewed optical values, configured lens profile, frame dimensions, segment heights where required, exact catalogue items, and a patient name before it reserves identifiers. A different employee with `rx-capture.approve` must then approve, which creates one immutable generated-order record containing the rendered `.rx` content, SHA-256, and snapshot. An authorized stager can write only that content to the local staging directory. The RX Capture routes contain no release call and never touch the Innovations incoming folder.

Milestone 2 affected files are `database/044-rx-capture-milestone-2.sql`, `lib/rx-capture/order-builder.js`, `lib/rx-capture/service.js`, `lib/rx-capture/routes.js`, `lib/auth.js`, `lib/migrations.js`, `public/rx-capture.html`, `public/rx-capture.js`, `public/styles/pages/rx-capture.css`, and RX Capture tests. Focused builder and RX Capture tests pass (16/16), as do changed-file syntax checks and `git diff --check`. The guarded host update applied migration `044-rx-capture-milestone-2.sql`, passed its smoke check and full suite (206/206), restarted successfully, and ended with monitor verification reporting all systems online. No model call, staged file, release, source-system write, or real image was used for Milestone 2.

RX Capture Milestones 3 and 4 are deployed in revision `9cad5ec`. An authorized stager writes only hash-verified immutable approved content to staging through same-directory temporary-file replacement. A separate `rx-capture.release` permission then releases only a verified staged file, retains the archive copy, and records `RX_RELEASED_TO_INNOVATIONS`; no release was exercised during deployment. Active catalogue choices now exclude inactive lenses, separate coating from lens-option matching, and present staff with readable type/material/design/color choices that set the exact alias. Migrations `046-rx-capture-milestone-4-release.sql` and `047-file-drop-destinations.sql` applied successfully. Integrations → Innovations Sync now supports active customer- and purpose-scoped file routes plus a non-writing read/write path test; the active default RX route was configured and verified reachable. The guarded updater smoke check and full host suite passed 217/217, and the final monitor harness reported all systems online.

RX Capture review refinements are deployed in revision `c73aea6`: the recent-orders listener no longer receives `Array.map` metadata as an event handler; capture now requires a source-validated ERP customer selected before the image; patient names are normalized to `LAST, FIRST`; the review form uses one flat OD/OS prescription table with PD and optical-center-height values; frame fields follow patient fields; and production configuration is gated on an explicit review save. The server persists the chosen customer and review confirmation through additive migration `045-rx-capture-review-workflow.sql`, forces the remote operator to the authenticated user, and provides a guarded catalogue suggestion (photochromic without a colour defaults to gray; clear defaults to SR-coated) that still requires confirmation of the exact alias. Affected files are `database/045-rx-capture-review-workflow.sql`, `lib/migrations.js`, `lib/rx-capture/{alias-resolver,normalized-order,routes,service}.js`, `server.js`, `public/rx-capture.{html,js}`, `public/styles/pages/rx-capture.css`, and `test/rx-capture.test.js`. The guarded host update applied migration 045, passed smoke and its full 210/210 suite, restarted the application, and ended with `monitor-harness verify` reporting all systems online. No patient-image capture, source-system write, staging, or release occurred. Authenticated external-browser acceptance remains pending; use direct typing in Edge or Chrome for the customer search and patient-name checks.

Host Monitor recovery and the available runtime update completed on 2026-09-14. The previous service wrapper was stuck while accepting no control messages, and its interrupted dependency recovery left production modules incomplete. The verified wrapper and child process were released, production dependencies were rebuilt deterministically, and the registered service returned healthy. The guarded updater then passed its smoke check and full suite (184/184), restarted OptiLens Local successfully, relaunched the Host Monitor, and recorded a completed durable restart state. The final monitor harness verified all systems online; no update remains available.

Delivery Export refinements are complete locally and await deployment plus authenticated external-browser verification. Shared workflow/settings tabs now use top-only rounded corners with active tabs joined to their panels while utility icons remain rounded controls. The Commercial Invoice action sequence is `1 - Prepare Draft`, `2 - Save Draft`, `Print / PDF`, `3 - Queue Fill Job`; shipment/invoice outer containers are square and flush; and fill jobs render as a separator-based rectangular list. Invoice amounts are calculated from quantity × unit price and are read-only. Save and Queue now recompose certificate-eligible invoice items from persisted line overrides, so edited descriptions, customs details, quantity, and price enter every new BeSwift job snapshot; existing job snapshots remain immutable. Edged items enforce `90049000` (displayed as `9004.90.00.000`) despite historical manual HS or amount overrides. Focused invoice/document/design tests (17) and `npm run check` passed; the full `npm test` runner started with four passing assistant tests but did not reach a final result before the local 30-second command limit. No deployment, live-data write, or browser fill job was performed.

Restart progress and the CVWeb alias-tombstone receiver fix are implemented locally but not deployed. `scripts/restart-app.ps1` now writes atomic `data/service-restart-state.json` progress plus `data/logs/service-restart.log`, prevents overlapping runs with a bounded mutex, and finishes only after `/api/health/live` identifies `optilens-local`. The native Host Monitor reads those files directly once per second across the Node outage, shows a labelled `server.err.log` tail, and uses the same window for Restart and Super-user Fix errors. The running monitor executable was locked during rebuild; source compiled successfully to a temporary executable, so rebuild/relaunch remains an explicit host-maintenance action. CVWeb now updates inactive alias tombstones without inserting incomplete catalog rows, and the local sender test guards the minimal tombstone shape. Focused CVWeb and local sender tests passed; no external Edge deployment, committed sync, or controlled live restart was performed.


The portal invoice-line dialog had an approved cloud request path but the private OptiLens gateway did not implement or advertise `innovations.customer_invoice`, producing the empty state in the portal. `lib/live-data-gateway.js` now validates the invoice ID, verifies that it belongs to a non-hidden item on a non-void posted statement owned by the requested customer, and returns only non-suppressed `InvoiceLines` with description, quantity, unit price, and amount. Live order status now includes a posted invoice ID/total; delivery items retain their invoice ID/total so the portal can display prices and open invoice lines per job. The source-schema verification could not run because the configured read-only reporting account reports that its password has expired. No source, cloud, or host writes were made.

The paired portal search refinement is complete locally and awaits the normal
frontend/private-gateway release. `innovations.customer_orders` now returns the
already customer-authorized `order_id`, allowing the shared portal search to
match patient, Rx, or order number across both order status and delivery cards;
a unique delivery opens and flashes. `test/live-data-gateway.test.js` and
`test/delivery-export-current-shipments.test.js` pass (16/16), and the full
Local suite passes (189/189). The commercial-invoice date rule is already
implemented and tested: it uses `Shipments.ShippedTime`, falling back to the
app session's `closed_at`, never a grouped invoice date. No deployment,
restart, source read, or business-data write occurred. Next action: after
explicit release approval, deploy the paired Local gateway and CV Web frontend,
then use authenticated external Edge or Chrome to type a known patient, Rx,
and order ID and verify matching delivery auto-expands and flashes.

Innovations file-drop configuration is now available in Credentials Vault → Other → **Add Innovations incoming folder**. A non-empty `Incoming folder` value overrides only the RX/stock-order incoming destination at runtime; an empty or absent entry retains the existing RX configuration as the safe fallback. This applies consistently to staged RX releases, website-submitted RX file drops, and stock-order releases. Local syntax checks and 20 focused RX/Credentials tests passed. No vault setting, file drop, host restart, deployment, or external submission was performed.

The configured Innovations incoming-folder vault entry resolves at runtime for both RX and stock-order release paths. A host-level non-mutating metadata check confirmed that the destination is reachable. Both the RX and stock-submission workers are registered, ready, and completed their latest scheduled runs successfully. The earlier sandbox-only `EPERM` result was execution confinement rather than an application or folder-permission failure. A single explicitly marked controlled stock file was staged and released successfully; after the normal initial watcher window it remained present and was not renamed as rejected, so delivery is proven but watcher ingestion is still pending.

The authoritative guarded update completed successfully on 2026-09-02: revision `36cf9a2` was installed, its smoke gate passed, the full suite was advisory (170 passed / 2 pre-existing failures), and the application plus Host Monitor verified online. Commercial Invoice now prints `Currency of Sale: Barbados Dollars (BBD)` and `BBD $` amounts. The updater now automatically applies clean fetched `master` revisions, pauses and alerts through the configured incident channels on Git authorization failures, repairs incomplete dependencies safely, and records durable progress/status.

Maintenance recovery on 2026-09-01 completed successfully. The guarded local updater had a missing `Write-UpdateStatus` helper, causing a requested runtime update to exit before it created its durable status record. `scripts/apply-local-update.ps1` now persists state, message, revisions, smoke-check, and advisory test-suite results to `data/update-status.json`. A controlled guarded run passed its smoke check, restarted the service, relaunched the host monitor, wrote `Update completed.`, and the loopback update check reported no available runtime or Git updates. The full suite remains advisory and reported two pre-existing unrelated failures: an innovations-sync log expectation that omits an undefined `warnings` field, and an RX-generator source-validated-lens assertion.

The local test-suite regressions reported by the 2026-09-02 updater are repaired. RX generator coverage now selects any source-validated alias that has a supported RX profile and asserts the corresponding rendered profile, instead of requiring a currently available Single Vision alias. Document-preview helper tests normalize checkout line endings before extracting the browser helpers, so Windows `core.autocrlf` cannot produce false failures. The current complete suite passes 176/176; no host deployment or restart was performed.

The application, private app database, source database, and Host Monitor are online. The health screen still correctly reports the scheduled Innovations-to-Classic-Visions sync as failed. Its latest committed run completed all other entities but rejected one contact with a null mandatory `country` field and one lens alias with a null mandatory `material_code` field at the receiver. Do not supply guessed values or retry this external write until a data-remediation rule or source correction is approved.

Business Metrics' add-power `Sold as stock lenses` channel uses the live Innovations `Fulfillment` order type (`OrderType = 6`) rather than the legacy `Stock` / `Stock Debit` types (3/9). The former types yielded no current stock-lens volume, while fulfillment invoices contain the relevant OPC SKU lines. The source query continues to resolve all right, left, and pair OPC fields and reports both Progressive and Bifocal volume. The authoritative host checkout already contained the correction; its focused regression and full test suite passed, a controlled restart was issued, and the final health harness reported all systems online on 2026-08-31. External Edge reaches the live application but is currently at its sign-in page, so authenticated rendered verification remains pending.

Business Metrics Inventory now opens read-only detail lists from Not moving, Units moved, and Items tracked. Zero-cost inventory rows identify misc SKU values in the `OPC R / SKU` column and open a cached item-properties view; zero-cost invoice rows open a read-only invoice audit with every visible line's price, cost, revenue, and margin. Wide drawers become full-screen before horizontal scrolling. These local changes have not been deployed or authenticated-browser verified.

Credentials Vault deletion now persists an operator-selected removal without template reseeding on a later read, lock, or unlock. Supplier Automation now exposes protected action/exception detail routes, actionable mapping deep links, and a daily unresolved-items digest path. The digest is fail-closed: it remains disabled unless the explicit digest flag and Email-vault SMTP fields are configured; it sends only to the configured mailbox account and self-marked messages are ignored by the IMAP poller. New migration `041-supplier-exception-digests.sql` is registered but has not been applied. No SMTP delivery or source status write-back was enabled.

The Automation capability overview is now a collapsed native accordion. Source status write-back requires a separate least-privilege source writer, an explicit enabled flag, and a non-empty CurrentStatusID allowlist before it can connect or write. The local Credentials Vault now offers a dedicated `Source MSSQL Writer (Innovations)` SQL Server entry and configuration resolves it without falling back to the read identity. The change is not deployed; write-back remains unavailable until an operator stores that entry and separately authorizes the enable flag and status allowlist.

Delivery Export now uses one current-shipment universal search, compact invoice controls, per-shipment defaults, and an accessible resizable shipment split. Shipment prep has a page-header search, explicit active selection, and a viewport-filling preview. Commercial Invoice now defaults freight to 62, packages to 1, and delivery terms to Free on Board; uses a single pounds/kilos gross-weight input persisted as kilograms; defaults Customer order no. to the primary contact; traces shipment tracking before reference fallbacks; and labels stock/fulfillment commodity specifications. Read-only source and local checks found six zero-item rows in the local mirror while the current source had none; current empty Innovations mirrors are now omitted from the operational list without deleting local history. The commodity default no longer prepends PO text, and shipping marks are regenerated as seller / buyer account / shipment ID.

Shipment prep's master-detail workspace now uses square, shadow-free panels and table containers with consistent one-pixel grid rules. Its current-shipment toolbar is a single compact row with 34-pixel controls and a screen-reader-preserved search label. Shipment rows are native buttons with visible keyboard focus, dark-mode selection contrast, and focus restoration after rerendering. This change is local only and has not been deployed.

Commercial Invoice now classifies a lens as finished spectacles (`90049000`, displayed as `9004.90.00.000`) when the source price-list item is marked edged or any invoice line records billed edging (including the established trigger rows). The source query uses a one-row aggregate lookup per invoice line, avoiding duplicate invoice rows when multiple price-list records share an ID. This local change is not deployed.

Delivery Export now has a reusable on-page document-preview module for Commercial Invoice and Packing Slip. The browser host has no trusted native print bridge, so Print accurately invokes the browser print dialog for the exact preview document. Save now rasterizes that preview into high-resolution Letter pages and downloads a real PDF with the existing sanitized document filename. The new Classic Visions packing slip is available from Shipment prep for either classification and includes shipment/customer/job/signature details. The Delivery Checklist tab is deliberately disabled for local shipments with an explanatory title, while the separate packing-slip action remains available. A shipment composed solely of stock/fulfillment orders replaces its printable and on-screen invoice rows with `STOCK ORDER - SEE ATTACHED DOCUMENTS.`; mixed shipments retain their ordinary lines.

Commercial Invoice previews now reserve a transparent signature image area above a distinct signing line, with signer text below. This prevents an authorisation PNG from straddling the line, renders any white backdrop invisibly on the white document, and clips the narrow image-edge frame without touching the signature strokes. The local renderer change is not deployed.

Commercial Invoice now states `Currency of Sale: Barbados Dollars (BBD)` in its printed/PDF header and explicitly renders `BBD $` on every printed/PDF line and total. The editable workspace table labels its unit-price and amount columns `BBD $` while retaining numeric-only inputs for safe recalculation. This is deployed and health-verified.

The authoritative host update flow now auto-applies every clean fetched Git revision through `scripts/apply-local-update.ps1` by default. A Git authentication/authorization failure pauses application, records a deduplicated host incident, and uses the configured alert delivery endpoints when available; setting `OPTILENS_AUTO_APPLY_UPDATES=false` restores manual approval.

The guarded updater's clean-checkout path joins empty `git status --porcelain` output before calling `Trim()`. This prevents the PowerShell null-method failure observed during the first branch deployment attempt; the failed attempt occurred before smoke checks or restart.

The guarded updater verifies production dependencies before its smoke check. If the installed tree is incomplete, it stops the service before deterministic `npm ci` to avoid Windows module locks, restores/restarts on failure, then proceeds through the normal health-gated update flow.

The Delivery Export shipment-currentness correction is deployed. `lib/delivery.js` uses `source_item_count` (not optional local scan rows) for mirrored shipment visibility and displayed counts, and presents only synchronized Innovations rows in the current screen. `server.js` limits a successful refresh to source rows refreshed by that request, so stale local mirrors cannot appear as open. The contents endpoint reads source shipment items on click. The authenticated external-browser check confirmed the deployed source-aligned open/closed counts and contents for a selected shipment in each group.

The update endpoints make a repeat apply request idempotent: while the update runner is active, they return an in-progress response instead of a conflict. The Host Monitor source renders that state and keeps the apply control disabled. The Host Monitor executable was rebuilt from the merged source and relaunched successfully. The server-side endpoint change was applied with a controlled application restart and the health harness confirmed the application and monitor are online.

The updater now persists `data/update-state.json` with a run ID, phase, percentage, message, timestamps, and failure details. The website update overlay and Host Monitor consume the same state across the service restart, while the website also displays the verbose update log tail. Application migrations checkpoint successfully applied files in `dbo.app_migrations`, allowing safe retries after a failed later step.

The update controller now releases its transient in-memory `applying` flag if the detached update runner fails before creating its durable state file. This repairs the observed false-stuck condition: the service remained healthy, but the update UI stayed locked because no runner, state file, or maintenance lock existed. A single controlled monitor repair restored the host monitor after the application restart; the final health harness and update-status check both passed.

RX alias cloud synchronization now keeps an acknowledged local alias snapshot. On a later successful committed sync, aliases absent from the current source-derived catalog are sent to the receiver with `is_active: false`, removing them from active website selection while retaining the receiver-side record for audit. The snapshot advances only after every batch succeeds, so a dry run, failed transfer, or partial response cannot lose a required deletion notice. This local change has not been deployed or used to send an external sync.

## Completed work and affected files

- `lib/metrics/inventory-trends.js`, `lib/metrics/context.js`, and `public/business-metrics-inventory.js`: classify invoiced stock lenses through Fulfillment and describe that classification accurately.
- `test/business-metrics-overview.test.js`: regression guard for Fulfillment order type and OPC matching.
- `lib/metrics/drill.js`, `lib/metrics/inventory.js`, `public/business-metrics-inventory.js`, `public/business-metrics-shared.js`, and `public/styles/pages/business-metrics.css`: inventory headline/item drills, invoice audit drill, misc SKU visibility, and full-screen wide drawers.

- `lib/credential-vault.js` and `public/credentials.html`: intentional vault deletions survive reload/lock cycles and revert visibly if persistence fails.
- `lib/operations/service.js`, `lib/operations/routes.js`, `public/supplier-email.*`, and `public/styles/pages/automation.css`: protected action/exception details and deep links to direct mapping or message remediation.
- `lib/operations/exception-digest.js`, `lib/operations/imap-mailbox.js`, `database/041-supplier-exception-digests.sql`, `.env.example`, and `lib/config.js`: opt-in SMTP daily digest, durable delivery state, and self-message suppression.
- `test/operations-exception-digest.test.js`: vault, remediation-route, and fake-SMTP digest coverage.

- `public/automation.html` and `public/styles/pages/automation.css`: collapsed Automation capabilities accordion.
- `lib/db.js` and `lib/operations/source-status-writeback.js`: separate source write pool and fail-closed configuration checks.
- `.env.example` and `test/operations-source-status-writeback.test.js`: document and test the required writer and allowlist gates.
- `lib/config.js` and `public/credentials.html`: Credentials Vault source-writer template and resolver, without read-identity fallback.
- `public/delivery-export.html`, `public/delivery-export.js`, and `public/styles/components.css`: redesigned shipment search, compact commercial-invoice workspace, shipment-defaults launcher/tab, tooltip, package dropdown, and accessible divider.
- `public/delivery-export.html`, `public/delivery-export.js`, `public/styles/components.css`, and `test/delivery-export-current-shipments.test.js`: square dense shipment-prep tables/panels, slim current-shipment toolbar, semantic column headers, and keyboard-operable shipment rows with retained focus.
- `lib/beswift-co.js`, `public/delivery-export.html`, `public/delivery-export.js`, `public/styles/components.css`, and `test/commercial-invoice-defaults.test.js`: shipment-prep reconciliation plus commercial-invoice defaults, tracking fallback, stock-order wording, declaration display, unit conversion, and focused coverage.
- `lib/beswift-co.js` and `test/commercial-invoice-defaults.test.js`: source-backed edged-work tariff classification and regression coverage.
- `lib/delivery.js`, `lib/source-innovations.js`, `server.js`, and `lib/beswift-co.js`: zero-item mirror suppression, read-only universal source search, clean shipping-marks format, and lens/item descriptions without a PO prefix.
- `server.js` and `test/delivery-document-preview.test.js`: transparent, above-line Commercial Invoice authorisation signature layout and regression coverage.
- `server.js`, `public/delivery-export.js`, and `test/delivery-document-preview.test.js`: explicit Barbados-dollar (`BBD $`) labels for Commercial Invoice printed/PDF amounts, totals, and workspace price columns.
- `test/delivery-export-current-shipments.test.js`: guards the zero-row query and universal-search coverage.
- `lib/delivery.js`, `server.js`, and `test/delivery-export-current-shipments.test.js`: deployed source-backed shipment counts, stale mirrored-row exclusion, and regression coverage on `codex/fix-shipment-screen-source-currentness`.
- `lib/beswift-co.js`, `public/delivery-export.html`, `public/delivery-export.js`, `public/styles/components.css`, `public/styles/system.css`, and `test/commercial-invoice-defaults.test.js`: square shared tabs/workspace and job list; calculated invoice amounts; authoritative edging tariff; and regenerated certificate line payloads for new job snapshots.
- `public/styles/components.css`, `public/styles/shell.css`, `public/shared.js`, `public/tools/pricing-automation/index.html`, `public/tools/pricing-automation/pricing.css`, and `test/design-system.test.js`: edge-to-edge Delivery Export shell with padded shipment fields; flat signed-in launch-pad greeting; compact public/admin-style launcher; non-modal header search dropdown; and readable Pricing group titles with a consistent action toolbar.
- `server.js` and `scripts/OptiLensHostMonitorLauncher.cs`: update-in-progress handling no longer presents `An update is already being applied.` as a failed update request.
- `scripts/apply-local-update.ps1`, `server.js`, `public/shared.js`, and `public/styles/shell.css`: durable updater progress state, website progress bar/live log, and cross-restart update status.
- `server.js`: clear a scheduled update if its detached runner never creates durable progress state, allowing a safe retry instead of an indefinite false in-progress lock.
- `lib/migrations.js`: durable application-migration checkpoints in `dbo.app_migrations`.
- `lib/innovations-sync.js` and `test/innovations-sync.test.js`: acknowledged lens-alias reconciliation sends inactive tombstones for source deletions and guards the behavior with regression coverage.
- `scripts/apply-local-update.ps1`: restores durable update-status persistence required by the guarded updater.
- `test/rx-generator.test.js` and `test/delivery-document-preview.test.js`: remove source-catalogue and Windows-line-ending assumptions that previously produced advisory false failures during guarded updates.

## Verification

- Read-only live MSSQL check confirmed `OrderType = 6` is `Fulfillment` and contains matching Progressive and Bifocal OPC stock-lens volume in the active analytics window; legacy 3/9 types contained none.
- `node --test test/business-metrics-overview.test.js` — 20 passed.
- `node --test test/business-metrics-overview.test.js` — 23 passed; `npm run check` and changed-file `node --check` passed. A full `npm test` started cleanly but did not finish within the 30-second local runner limit.
- Host deployment check: the correction commit is an ancestor of the authoritative checkout; host `npm test` — 4 passed; a controlled `npm run app:restart` was issued; `node scripts/monitor-harness.js verify` — all systems online.
- `node --check lib/metrics/inventory-trends.js`, `node --check lib/metrics/context.js`, `node --check public/business-metrics-inventory.js`, and `git diff --check` — passed.
- Direct live `getAddPowerTrends(24)` check — Progressive 9,874 units and Bifocal 5,331 units across all 11 add buckets.

- `node --test test/operations-exception-digest.test.js test/operations-supplier-status-auto-apply.test.js test/operations-source-status-writeback.test.js` — 17 passed.
- `node --check` on all changed server/operations/browser JavaScript files, `npm run check`, and `git diff --check` — passed.

- `node --check lib/db.js`
- `node --check lib/operations/source-status-writeback.js`
- `node --check public/automation.js`
- `node --test test/operations-source-status-writeback.test.js test/operations-supplier-status-auto-apply.test.js` — 13 passed
- `node --check lib/config.js`; `node --test test/credentials-source-writer.test.js test/operations-source-status-writeback.test.js test/operations-supplier-status-auto-apply.test.js`; and `git diff --check` — passed.
- `npm run check` — passed
- `npm test` did not finish within the local command runner's 30-second window; its first four tests passed before the runner stopped it.
- `node --check server.js` — passed.
- `node --test test/update-manager.test.js test/git-update-checker.test.js` — 4 passed.
- `npm run app:monitor:build` — passed after the Host Monitor was stopped; rebuilt executable was relaunched and `node scripts/monitor-harness.js verify` passed.
- `node --test test/delivery-document-preview.test.js test/innovations-sync-log.test.js test/update-manager.test.js test/git-update-checker.test.js` — 17 passed after merging the monitor-sync-error branch and current remote master.
- External Edge opened the local application, but it redirected to sign-in; no authenticated browser interaction was performed.
- `node --test test/commercial-invoice-defaults.test.js test/delivery-export-current-shipments.test.js` — 6 passed.
- `node --check lib/beswift-co.js`; `node --check public/delivery-export.js`; `node --test test/commercial-invoice-defaults.test.js test/delivery-document-preview.test.js test/design-system.test.js`; `npm run check`; and `git diff --check` — passed. `npm test` began with 4 passing tests but did not finish before the local runner's 30-second limit.
- `node --check public/delivery-export.js`; `node --test test/delivery-export-current-shipments.test.js test/design-system.test.js` — 8 passed. An isolated local fixture in external Edge confirmed the compact square layout, direct sequential typing, dark-mode selected-row contrast, and Enter-key selection with focus retained. No live data or write action was used.
- `npm run check` and `npm test` — passed; full suite 177/177.
- `node --test test/commercial-invoice-defaults.test.js` — 3 passed; `node --check lib/beswift-co.js` and `git diff --check` — passed.
- `node --check server.js`, `node --check public/delivery-export.js`, and `node --test --test-name-pattern="commercial invoice" test/delivery-document-preview.test.js` — passed (2 tests). `node scripts/monitor-harness.js verify` — all systems online. The full document-preview file still has two pre-existing CRLF-sensitive reusable-helper assertions; its two Commercial Invoice tests pass.
- Delivery Export has not yet been browser-verified in an authenticated external Edge/Chrome session.
- `node --test test/delivery-export-current-shipments.test.js` — 4 passed after the currentness correction.
- `node --check lib/delivery.js`, `node --check server.js`, and `git diff --check` — passed.
- Read-only MSSQL comparison and authenticated external-browser check confirmed the deployed current source result: 7 non-empty open shipments and 76 recent closed shipments, with contents loading for selected open and closed rows.
- `npm test` — passed (4 discovered tests).
- `npm run app:restart` — passed; the OptiLens Local service restarted healthy.
- `node scripts/monitor-harness.js verify` — passed; all systems online.
- `node --test --test-concurrency=1 test/update-manager.test.js test/git-update-checker.test.js` — updater-related tests passed; the combined command also exposed one pre-existing CRLF-sensitive document-preview assertion.
- Read-only `GET /api/monitor/updates` and `/api/monitor/updates/logs` — passed; no update was active and three diagnostic logs were returned.
- Update recovery: updater log showed the earlier run completed its restart and monitor steps; the later false in-progress status had no runner, durable state, or maintenance lock. `node --test test/update-manager.test.js test/git-update-checker.test.js` — 4 passed; `node --check server.js` and `git diff --check` — passed. A single `node scripts/monitor-harness.js repair` followed by `verify` — passed; final update status reports no update available or applying.
- `node scripts/verify-rx-catalog.js` — read-only source check passed: 4,093 aliases and no invalid alias or misc records.
- `node --test test/innovations-sync.test.js test/innovations-sync-log.test.js` — 12 passed; `npm run check` and `git diff --check` — passed.
- Guarded maintenance update — smoke check passed; service restart passed; `data/update-state.json` recorded `completed`; `data/update-status.json` recorded `succeeded`; `data/local-update.log` ends with `Update completed.`; loopback update check reported no available updates; Host Monitor process was relaunched. The advisory `npm test` result was 165 passed / 2 failed (the unrelated innovations-sync-log and rx-generator assertions described above).
- `node --test test/delivery-document-preview.test.js test/rx-generator.test.js test/innovations-sync-log.test.js` — 27 passed.
- `npm test` — 176 passed, 0 failed.
- `node --check public/shared.js`; `node --check public/delivery-export.js`; `node --test test/design-system.test.js test/commercial-invoice-defaults.test.js test/delivery-document-preview.test.js`; `npm run check`; and `git diff --check` — passed after the Delivery Export, Launch Pad, shared shell, and Pricing refinements.

## Required handoff fields

When work is incomplete, record:

- Objective and current state.
- Completed work and affected files.
- Commands/tests run and exact failures.
- Environment affected without private identifiers.
- Blocker and approval required.
- One exact executable next action.

## Blocker and next action

- Blocker: read-only Innovations source verification fails with `Login failed for user 'sql_reporting'. Reason: The password of the account has expired.`
- Approval required: deploy the scoped OptiLens gateway and hosted portal changes, then use a valid least-privilege read credential to run one customer-scoped invoice-line read and an authenticated external Edge/Chrome portal check. No production deployment or credential change was authorized in this task.
- Next action: restore the read-only source credential through the approved vault/credential process, deploy both scoped code changes, then click a posted statement row, a posted live-order row, and a delivery job in an authenticated external browser to confirm the invoice lines and BBD prices render.

- Blocker: the Commercial Invoice currency-label change is verified locally but cannot be committed or deployed because the shared worktree also has unrelated pending Credentials/source-writer changes (`lib/config.js`, `public/credentials.html`, and `test/credentials-source-writer.test.js`).
- Next action: preserve or complete those unrelated changes, then commit the scoped Commercial Invoice files, restart through the guarded local-update workflow, and rerun `node scripts/monitor-harness.js verify`.

- Blocker: the external Edge session is at OptiLens Local sign-in; no authenticated session is available for rendered verification.
- Next action: sign in to OptiLens Local in Edge, then open Business Metrics → Inventory and confirm `Sold as stock lenses` displays Fulfillment OPC volume for Progressive and Bifocal.

- Approval required: deploy the local Business Metrics inventory audit and drill changes through the guarded update workflow, then run health verification. This is a production application-code deployment; it does not write Innovations data.
- Next action: after deployment approval, in authenticated external Edge or Chrome open Inventory, drill Not moving, Units moved, and Items tracked, then open a zero-cost item and a zero-cost invoice row to confirm the full-screen drawer and read-only details.

- Approval required: deploy the local Delivery Export density/accessibility change and run the guarded health verification before treating it as live. The local external-Edge fixture proves rendering and keyboard behavior but not the deployed authenticated page.
- Next action: after deployment approval, apply the feature branch through the guarded update workflow, run `node scripts/monitor-harness.js verify`, then repeat the shipment search and keyboard-selection check in authenticated external Edge or Chrome.

- Approval required: deploy the local Delivery Export tab/invoice/fill-job refinement through the guarded update workflow, then run health verification. This changes production application code but does not submit a BeSwift fill job or write source data.
- Next action: after deployment approval, in authenticated external Edge or Chrome directly type a certificate-line price and quantity, verify its calculated amount/total and saved preview after reload, then queue only a test draft and inspect its snapshot without claiming or running the extension job.

- Approval required: deploy the local Delivery Export, Launch Pad, shared-shell, and Pricing presentation refinements through the guarded update workflow, then run health verification. This changes production application code only; it does not write business data or submit a BeSwift job.
- Next action: after deployment approval, inspect the Delivery Export workspace edge-to-edge at desktop width, the signed-in Launch Pad banner, Pricing action toolbar and matrix group title, then open the launcher and search dropdown in authenticated external Edge or Chrome.

- Current test-system authorization: the user explicitly authorized autonomous controlled testing for this Innovations file-drop scenario. It does not authorize production changes, credentials/permission changes, or non-test external sends.
- Current state: one controlled file-drop is pending watcher ingestion. The test helper now awaits and reports the watcher outcome reliably.
- Next action: perform a read-only follow-up on that existing file until the watcher reports `accepted` or `rejected`; do not submit another test file while it remains pending.

- For the new Automation work: after deployment/migration approval, configure SMTP Host, SMTP Port, and SMTP Secure on the intended Email vault entry and set `OPTILENS_SUPPLIER_EXCEPTION_DIGEST_ENABLED=true` only after a controlled recipient test. Use a dedicated source writer, enable flag, and status allowlist before setting `OPTILENS_SUPPLIER_STATUS_AUTO_APPLY=true`. Verify deletion persistence and detail/deep-link behavior in authenticated external Chrome or Edge.

- Blocker: the Credentials Vault source-writer entry change is local only; the live site will not display it until a production deployment is explicitly approved.
- Approval required: deploy the scoped Credentials Vault source-writer change and restart/health-check the application. This changes production application code but does not configure credentials or write source data.
- Next action: after approval, deploy the current checkout using `scripts/apply-local-update.ps1` and run `node scripts/monitor-harness.js verify`; then open Credentials → SQL Server → **Add source writer** and enter the new account locally.

- Approval required: deploy the local RX alias reconciliation change, then run one controlled committed `lens_aliases` sync and verify deleted aliases are inactive in the website catalog. This will write to the external website receiver.
- Next action: after approval, follow `docs/REMOTE_AGENT_OPERATIONS.md` to deploy and health-check the current checkout, then use the monitored Innovations sync control for `lens_aliases` and confirm its logged deactivation count.

- Blocker: the latest scheduled Innovations sync rejected one source contact with null `country` and one lens alias with null `material_code`; its committed external receiver write therefore finished with errors.
- Approval required: specify the approved source correction or deterministic receiver-side treatment for those two mandatory fields, then authorize a controlled external sync retry.
- Next action: inspect the two source records read-only and propose a field-specific remediation rule; do not submit a retry until approved.

When fully complete, remove stale steps and set `Status: Complete — no active handoff`.

- Objective: map the Innovations Order Inquiry Workflow Monitor and compare its WIP metrics with OptiLens Production Status.
- Current state: authenticated same-session live comparison is complete. Innovations Workflow Monitor shows Total WIP 236, Waiting 4, In Progress 220, Outsourced 183; its Order Inquiry category shows Orders in Progress 227 (Rx 220 + Stock 7) and Waiting Orders 4. OptiLens Production Status refreshed at 3:38 PM showed Total WIP 233, Waiting 0, In Progress 123, Outsourced 110. The tile categories are internally additive (123 + 110 + 0 = 233), but differ materially from Innovations. Workflow Monitor category counts may overlap and must not be assumed additive.
- Affected files inspected: `lib/metrics/production-status.js`, `public/production-status.js`, `server.js`, and `test/production-status.test.js`. No code changed.
- Source mapping: Production Status reads live Innovations `dbo.Orders`, `dbo.StatusItems`, `dbo.OrderStatuses`, `dbo.Farmouts`, and `dbo.Assignments`; throughput, WIP totals, staging, aging and assignments are calculated in `lib/metrics/production-status.js`. The browser calls `GET /api/production-status`; each figure drills through `GET /api/production-status/orders`.
- Confirmed discrepancies: the same four visible Waiting Orders in Innovations (including IDs 139072, 139180, 140213 and 140210) are absent from OptiLens Waiting (0); all four appear in the OptiLens In Progress drill, confirming status classification mismatch. OptiLens reports 110 outsourced versus Innovations 183, and total WIP differs by 3 (233 versus 236). One In Progress drill initially showed 123 against a 122 tile, then after refresh the tile showed 123, indicating the source is changing live and reinforcing the need for aligned snapshot timing. The likely issue is classification/source predicates, not a proven arithmetic-only bug.
- Tests run: none. No source-system writes, orders, or external sends were performed.
- Blocker / approval required: exact Innovations Workflow Monitor predicates for Waiting, In Progress and Outsourced are not yet known; changing the production metrics formula now would be speculative. No source-system writes were performed.
- Next action: inspect the installed Innovations web assets or a read-only source query to identify the exact status/order/farmout predicates used by the Workflow Monitor, then reconcile the live drill lists and update the formula with regression coverage.

- Follow-up annotation walkthrough (2026-10-26): explored Order Inquiry toolbar and detail modes in the signed-in browser. Search toggles a per-column filter row with text, numeric and dropdown filters; the column chooser exposes Job Queue, Staging Area and Waiting Reason groups; hierarchy adds a drag-a-column-to-grouping band; refresh reloads the list; a chevron controls the detail pane. The table supports 100/250/500 rows per page and paging. The right pane tabs are Activity, Job, OMA, Notes, Accounts, Invoice and Shipment. Activity has status/outsource/staging summaries and status history; Job carries lens, blank, frame, dimensions, Rx, extras and instructions; OMA and inspection tables; Notes and assignment history; account/billing/contact context; invoice summary/lines/totals; shipment destination/tracking/charges. Sections in Job and Activity can be expanded/collapsed. These are read-only observations; no order actions or edits were performed.
- Follow-up live comparison: at 3:41 PM OptiLens showed Waiting 0, In Progress 124, Outsourced 110, Total WIP 234. Innovations Order Inquiry had 226 rows listed in Total WIP while its category counter snapshot previously showed 236/237; this confirms counts and row results can drift or use different predicates, so do not interpret the 10+ delta as a stable same-snapshot discrepancy. WFM still needs a synchronized capture against Production Status. No code changed and no tests were run.
- Privacy note: source grid contains patient and account data. Keep future screenshots, logs and handoff notes to aggregate counts and field names; do not copy row content into repository documentation.

## Baseline verification

Repository instructions, manifests, and continuity requirements were inspected. No host, database, synchronization, deployment, restart, or application test ran during this documentation rollout.

## Delivery fixed headers (2026-11-02)
- Current state: local implementation on `codex/delivery-fixed-headers`; shared header mount is sticky; Delivery workspace is viewport bounded with independent shipment record scrolling and sticky detail column headers.
- Affected files: `public/styles/shell.css`, `public/styles/components.css`.
- Validation: `npm run check` and `git diff --check` passed. Full `npm test` started; result pending. Rendered browser verification remains outstanding.
- Blocker / approval required: production deployment requires explicit approval under the current task instructions. No deployment performed.
- Next action: finish `npm test`, verify scrolling in a local browser fixture, then request scoped deployment approval.

### Delivery fixed headers deployment result (2026-11-02)
- User explicitly authorized deployment. Guarded update deployed commit `8e9641f`; host tests and restart passed, and `node scripts/monitor-harness.js verify` reported all systems online.
- Local full suite: 674 passed, 1 skipped, 0 failed. Rendered scrolling verification remains outstanding.
- Host remains on `codex/delivery-fixed-headers`; merge/return to the default branch remains pending for automatic updates.
- Next action: verify Delivery Export scrolling in an authenticated browser, then merge the scoped branch through normal review and return the host to the default branch.

### Shipment list scroll correction (2026-11-02)
- Headless Edge fixture reproduced clipped rows: scrollTop remained 0 while the final row extended below the pane. Grid track sizing combined with clipped details hid the overflow.
- Changed shipment groups to normal block flow and allowed details overflow; the same fixture scrolled 505px and brought the final row to the pane bottom at a 1543x900 viewport. Shared and column headers remain outside the scrolling groups.
- Affected file: `public/styles/components.css`. Syntax and diff checks passed. Deployment continuation authorized by the preceding deploy request.

## RX Capture review corrections (2026-11-03)

Status: Complete — no active handoff.

- Deployed code revision `5659348` through the guarded updater from `codex/rx-capture-review-fixes`. Host syntax/database smoke checks and the normal host suite passed. An additional host run with `node --test --test-force-exit test/*.test.js` passed 679 tests with 1 skipped and no failures. The local suite passed with the same exit option; ordinary local npm test left the assistant test process open after its assertions.
- Changes: shared Mr/Mrs/Dr/Ms title cleanup; explicit pair/right/left eye selection across normalized drafts, validation and RX serialization; separate lab/customer lens catalogue filters; leading-decimal voice sign handling, numeric evidence mismatch flags, and extraction/transcription decimal guidance. Submission confirmation names the selected eye mode.
- Desktop/mobile synthetic browser checks passed for mode switching, excluded-eye input disabling, lens source switching, title cleanup and saving. A separate authenticated live tab confirmed all three eye modes and both lens source controls. The existing user tab and its unsaved draft were preserved.
- The generated host monitor binary was preserved in a scoped Git stash before update. The app restarted successfully; final verification initially found only the stopped monitor. The documented harness start restored it, and verification reported all systems online. No repair loop, source write, real AI extraction or actual order release was performed.
- Affected files: RX Capture browser assets, normalized-order, order-builder, voice rules, extraction/transcription instructions, RX renderer, focused tests and continuity records.
- Single-eye source intake acceptance remains unproven by this deployment; codes 1/2 follow the existing cloud RX fixture contract. Any live synthetic source acceptance test is a separate controlled source write. The annotated original image/audio was unavailable, so the +.75 work verifies decimal handling and mismatch detection rather than claiming an OCR accuracy result on that original input.
- Host remains on the feature branch outside automatic master updates until normal review/merge. This completion record is a documentation-only commit ahead of the deployed code; no implementation remains unfinished.

## RX Capture power formatting and compact eye selector (2026-11-03)

Status: Complete — no active handoff.

- Deployed revision `9dd8e26` through the guarded updater on `codex/rx-capture-review-fixes`. Host syntax/database smoke checks, normal host tests, restart and monitor verification passed; all systems online.
- Normalized-order and saved-review rendering use the shared power formatter: PLANO/PL sphere becomes `0.00`, and abbreviated negative powers gain a leading zero (for example `−.75` becomes `-0.75`). This fixes the mismatch where review validation accepted plano but RX generation received a nonnumeric word. No power is rounded into a valid prescription.
- The accessible eye selector shares the Prescription heading row on desktop (30px measured) and wraps into a compact row on mobile. Synthetic browser verification confirmed the displayed values and no horizontal overflow at 390px. No production draft or source order was changed.
- Affected files: normalized-order, RX Capture review HTML/JS/CSS, focused regression tests and continuity records.
- Validation: 120 focused tests passed, then the additional serializer regression passed (11 builder tests). Full local suite passed 680 tests with 1 skipped before that final regression was added; the host full suite including it passed during guarded deployment. Syntax and whitespace checks passed.
- No blockers or approval remain. The host remains on the feature branch pending normal review/merge; this completion note is a documentation-only commit ahead of the deployed code.

## RX Capture in-app confirmation and focus visibility (2026-11-03)

Status: Complete — no active handoff.

- Deployed revision `117516c` through the guarded updater on `codex/rx-capture-review-fixes`. Host smoke checks, normal full tests, restart and final monitor verification passed; all systems online.
- Changes: themed HTML dialog for submission and staged-release retry, showing patient/customer/lens/eye/frame details; safe initial focus, Escape/cancel and browser-managed focus return. Review keyboard shortcuts do not run behind the modal. Automatic focus reveal measures the sticky bar, shell header and VisualViewport. RX Capture combo lists opt into repositioning during scrolling; other consumers keep their prior close-on-scroll behavior.
- Affected files: RX Capture HTML/JS/CSS, shared RX combobox and continuity records.
- Validation: syntax/whitespace checks and full local suite passed (681 passed, 1 skipped). Synthetic browser checks verified desktop/mobile dialog layout, Escape/cancel, restored focus, Tab/Enter revealing covered fields, and dropdown position/open state. Cancellation made zero write requests; explicit confirmation made exactly one PATCH, one resolution POST and one submit POST to the fixture, reaching its RELEASED view. No production draft or source order was changed.
- No blockers, approval requirements or implementation steps remain. Host remains on the feature branch pending normal review/merge; this completion record is a documentation-only commit ahead of the deployed code.

## Automatic customer creation and linking

Status: Local build ready for controlled integration verification.

- Implemented migration 059, the authenticated customer create/status API, destination processing and the existing invoice apply integration. Affected code is in `lib/qbo-customer-creation-sync.js`, `lib/qbo-invoice-sync.js`, `lib/qbo-invoice-routes.js`, and the InnovaAPI client. Migration and route ownership are classified for QBO editions.
- The repository had no OptiLens Local customer creation workflow to extend. The authenticated API is the current save entry point. A staff-facing customer form is not part of this implementation.
- Synthetic tests cover verified match reuse, ambiguous matches, interrupted create reconciliation, dry-run isolation and repeated invoice resolution. The full suite result is recorded below. Migration execution and cross-process locking have not been exercised against SQL Server.
- Deployment and live verification remain pending. Controlled destination writes and enabling their gates require explicit authorization. No live customer writes or deployment were performed.
- Next action: run `node --test test/customer-creation-sync.test.js test/edition-build.test.js` before packaging migration 059 for an authorized test environment. Verify a read-only Innovations customer lookup and QuickBooks company read before attempting controlled customer creation in that environment.
- Final validation: `npm test` passed with 724 passed, 1 skipped and 0 failed. The seven focused customer tests passed. Syntax checks and `git diff --check` passed.

## FedEx Delivery and Export

Status: Local implementation complete. Deployment and live document verification pending.

- Read-only Innovations lookup confirmed DHL Express (16) and FedEx (17), with one FedEx method.
- Affected files: lib/source-innovations.js, lib/db.js, and lib/beswift-co.js. Both methods now qualify for export document preparation, and new FedEx certificate drafts use the FedEx Padded Pak by default.
- Syntax and whitespace checks passed. Commercial invoice defaults tests passed (6/6). Full suite: 706 passed, 1 skipped, 27 failed across PDF rendering, Git, PowerShell and local networking tests.
- Blocker: the managed checkout denied creation of the feature-branch ref. Deployment needs a writable Git checkout and the guarded host update. No additional approval is needed for the read-only lookup.
- Next action: in a writable checkout, create the feature branch with `git switch -c codex/fedex-delivery-export`, then run the suite and use the guarded update and health verification.
## Host Monitor task and process inventory (2026-11-16)

Status: Complete — no active handoff.

- Added a read-only **Tasks & Processes** tab to the native Host Monitor. It shows registered scheduled tasks with names beginning `OptiLens` and their state/last/next run details, plus processes associated with the project root or monitor, including PID, start time and memory.
- Inventory refreshes with the monitor's existing refresh cycle and has a manual Refresh button. It does not launch, stop, or modify tasks or processes. Command lines are used only for local filtering and are not displayed.
- Affected files: `scripts/OptiLensHostMonitorLauncher.cs`, `docs/LOCAL_UPDATES.md`.
- Validation: source review and `git diff --check`; monitor compilation and application tests not run.
- No host access, task execution, deployment, or restart was performed. The monitor executable should be rebuilt and relaunched by the normal guarded update flow after this source change is deployed.

## Dev preview and ship flow (2026-11-18)

Status: Complete — no active handoff.

- Added a safe hot-reload dev preview (`npm run dev:preview`), an isolated dev checkout (`npm run dev:setup`) and a one-command publish through the guarded updater (`npm run ship`). Details and flags are in `docs/DEV_PREVIEW.md`. When the service runs from its own folder, set the user variable `OPTILENS_LIVE_CHECKOUT` to that folder so `ship` applies the update there.
- Safety: `OPTILENS_DEV_PREVIEW=1` disables workers, write-back, TLS, update checks and host controls. The previous `.claude/launch.json` started a full second service from the working copy (port 8081) with every worker enabled; it was stopped and the launch configuration now runs the dev preview.
- Validation: the new tests pass on the Windows host (21 passed, 1 skipped), including publish and revert against scratch git repositories. The live apply step is exercised by the deployment that ships this change.
- Production recovery: the Innovations hot and warm sync tiers had been deferring silently behind an abandoned sync lock (its process no longer existed). The lock was renamed with the existing `abandoned` suffix convention, not deleted.

## Lab aging alerts

Status: source prepared; read-only and receiver preview required before enablement.
See docs/lab-order-aging-worker.md for the guarded release and rollback switches.


## Exact Innovations invoice-number lookup — 2026-12-24 local review
New staff-only gateway operation innovations.staff_invoice_by_number is advertised to the authenticated cloud gateway and uses the existing read-only source connection. Query exact non-void invoice, authoritative billed identity (invoice.CustomerID) and complete unsuppressed item lines. No statements, WIP filter, posting or invoice creation. Explicit all_customers target and positive invoice ID required; direct localhost route denies it. Deploy only with paired cloud migration+Edge capability and separately authorized release. Synthetic tests only; no source data queried.
