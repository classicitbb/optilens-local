# Remote Agent Operations

Use the active production workstation and its registered service checkout for
deployments and recovery. The original server was retired from the application
role during the Windows workstation cutover. Its checkout and SSH inventory
below remain relevant for legacy infrastructure inspection.

Before changing a host, read the latest cutover notes in `docs/agent/HANDOFF.md`
and locate the active application checkout through host-local configuration.
Compare the public and candidate host-local `/api/health/live` application
fingerprints and startup timestamps. If liveness is unavailable, confirm the
active host from the approved routing and host-local service configuration.
Use the documented guarded update on the confirmed host through the approved
remote console or preconfigured SSH. Leave the retired app service stopped.

## Remote access

Use SSH to execute commands on the host without an interactive desktop or LAN
file-share session:

```powershell
ssh Administrator@ino-3frc3q3
ssh Administrator@ino-3frc3q3 "Set-Location 'C:\Users\Administrator\Documents\GitHub\optilens-local'; git status --short"
```

Use SSH keys or the approved credential manager. Never place a password,
private key, token, or connection string in agent instructions, source files,
shell history, or Git.

For a Windows remoting environment that is already configured and authorized,
the equivalent PowerShell form is:

```powershell
Invoke-Command -ComputerName ino-3frc3q3 -ScriptBlock {
  Set-Location 'C:\Users\Administrator\Documents\GitHub\optilens-local'
  git status --short
}
```

Do not enable or configure PowerShell remoting merely to perform a change; use
SSH when remoting is not already available. The SMB share is read-only context
for agents and is not an editing or deployment channel.

## Verified remote access inventory

Verified 2026-08-24 from controller `CLASSICMAIN` (`192.168.254.1`). SSH uses the controller-held Ed25519 key; its private material must remain in the controller user profile or approved credential storage and must never be copied into the repository, prompts, or logs.

| Host | Address | Verified SSH login | Scope |
| --- | --- | --- | --- |
| `INO-3FRC3Q3` | `192.168.254.7` | `Administrator` | OptiLens Local authoritative host checkout |
| `INNOVA-SVR` | `192.168.254.8` | `Administrator` | Innovations/Actian services |
| `MSSQL-SVR` | `192.168.254.9` | `Administrator` | SQL Server host |

All three hosts run OpenSSH with password authentication disabled. Their TCP/22 firewall allowance is restricted to `CLASSICMAIN` (`192.168.254.1`); do not broaden this rule without an approved network-access change.

Use the controller key without putting its path or content into repo files:

```powershell
ssh -i "$env:USERPROFILE\.ssh\optilens-codex-ed25519" Administrator@MSSQL-SVR whoami
```

### MSSQL-SVR read-access verification

The remote `Administrator` session is a SQL Server `sysadmin` on the named instance `MSSQL-SVR\SQLEXPRESS`. The default instance (`MSSQLSERVER`) is stopped; nothing listens on TCP 1433. The following databases were verified `ONLINE` and accessible through Windows Integrated Authentication (re-verified 2026-10-07): `Innovations`, `innovations_mirror`, `optilens_local`, `test-innovations`, `master`, `model`, `msdb`, and `tempdb`. `old_innovations` and `sql_reporting` are not present on this instance.

Use a read-only local query such as the following. `-C` is required by the installed ODBC 18 client because the server certificate chain is not locally trusted:

```powershell
sqlcmd -E -C -S .\SQLEXPRESS -Q "SET NOCOUNT ON; SELECT name, state_desc, HAS_DBACCESS(name) AS HasAccess FROM sys.databases ORDER BY name;"
```

Canonical connection string for SSMS and other Windows-authenticated tooling (no secret; the Windows login is the credential, so it only works from a session on `MSSQL-SVR` or a domain-joined peer, not from the workgroup controller):

```text
Data Source=MSSQL-SVR\SQLEXPRESS;Initial Catalog=Innovations;Integrated Security=True;Persist Security Info=False;Pooling=False;MultipleActiveResultSets=False;Encrypt=True;TrustServerCertificate=True;Command Timeout=0
```

The OptiLens app itself does not use Integrated Security: it connects with the SQL logins (`OPTILENS_*_USER` / vault entries) to `OPTILENS_DB_SERVER` / `OPTILENS_SOURCE_MSSQL_SERVER`, which are `MSSQL-SVR\SQLEXPRESS` (resolved through SQL Browser; the instance listens on TCP 1435).

This access does not override the application data rules: source Innovations/PSQL/MSSQL data remains read-only for discovery unless the privileged-admin confirmation policy is followed.

## Guarded documentation delivery

`INO-3FRC3Q3` hosts a loopback-only Premises Code Harness on `127.0.0.1:8787`. The controller reaches it through the `PremisesCodeHarnessTunnel` SSH tunnel, also bound only to controller loopback. The configured target is restricted to `docs/REMOTE_AGENT_OPERATIONS.md`; every replacement is hash-verified and audited at `C:\ProgramData\PremisesCodeHarness\audit.jsonl`.

Do not expose the harness directly on the LAN or Internet, do not place its bearer token in repository files, and do not widen its allowlist without explicit approval.
## Change and deployment sequence

Before editing, inspect the host branch and worktree. Do not overwrite or
discard unrelated changes. Work on a feature branch and run the relevant
checks. After a verified code change, agents have standing authorization on
the host checkout to commit the scoped change with a clear message and make a
normal, non-force push of that branch to its configured shared remote. Never
force-push, push unrelated work, or use a push to bypass review protections.

Typical host-side Git sequence:

```powershell
git switch -c feature/<scoped-change>
# edit and validate only the intended files
git add <intended-files>
git commit -m "Describe the scoped change"
git push -u origin feature/<scoped-change>
```

For a host-local deployment of the checked-out revision:

```powershell
Set-Location 'C:\Users\Administrator\Documents\GitHub\optilens-local'
npm test
npm run app:restart
node scripts/monitor-harness.js verify
```

The host follows `master`. After a branch is merged, the monitor (or the automatic Git check) offers the update and applies it from master; nobody needs to switch branches on the host first. An agent that deployed a branch for testing may leave the host on it, but that branch is then outside automatic updates until it is merged or the host is returned to master.

Code that reaches the host checkout by another route (a `git pull` or GitHub Desktop
on the host) no longer leaves the service stale: the service records the commit it
loaded at startup, and when `HEAD` moves past it the monitor reports a pending restart
and the automatic check restarts onto it (installing dependencies or running
migrations only if the diff needs them). A failed run backs off for 30 minutes.
The updater retries a racy `git fetch`, and a failed update only reinstalls
dependencies if it had already stopped the service, so `EPERM` on locked native
modules should no longer appear. Pushing to `master` remains the normal route.

For a deployment that must first fast-forward the host from a shared remote,
use the guarded update script instead of manually pulling and restarting:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/apply-local-update.ps1 -PullGit -GitRemote origin -GitBranch <branch>
node scripts/monitor-harness.js verify
```

The guarded script refuses a dirty checkout, installs production dependencies,
runs syntax checks and tests, applies requested migrations, restarts the app,
and re-kicks the host monitor and watchdog task.

### Automatic update handoff

Approve an exact tested commit before it reaches the host deployment branch. Hosts that auto-apply
updates can start as soon as the branch is merged; a one-time installation on an older runtime must
therefore wait for tracked background jobs and Windows sync tasks to be idle before merge. Use the
existing app-owned updater (OptiLens Host Monitor → Apply Update, or let the service's existing
deploy-branch check launch it). Do not run a forced restart from an unrelated Windows session.

After this version has started, known static-only releases keep the same process. Runtime releases
drain tracked requests, in-process workers and installed sync tasks. The old Node process exits itself
only after reaching idle; the updater neither kills an arbitrary port owner nor installs a privileged
service. If work will not drain in time it defers the release. The host is kept healthy on the old
revision when readiness fails and a safe rollback can be completed. A Windows service-based install
uses its established service-control workflow instead; the app-owned path will not stop it.

Verify the live Git revision and start time, database health, previously enabled workers, and the
durable update result after bootstrap. Then apply a reviewed static-only release as the first live
acceptance test: confirm its assets are served and the runtime start time does not change.

## Health recovery

Every deployment must end with a successful health check. `verify` requires
both the app health endpoint and the host monitor to be healthy. If a normal
restart does not restore health, run the controlled repair once, then verify:

```powershell
Set-Location 'C:\Users\Administrator\Documents\GitHub\optilens-local'
node scripts/monitor-harness.js repair
node scripts/monitor-harness.js verify
```

If repair fails, preserve the logs and report the failure; do not repeatedly
restart, reset the checkout, or run business-data sync tasks. Review
`data\host-repair.log` and `data\local-update.log` for the failure context.

Scheduled data syncs and source-system write-back remain outside this standing
authorization.



