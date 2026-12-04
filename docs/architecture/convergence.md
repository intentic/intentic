# Convergence

How the long-lived things intentic leaves behind (containers, volumes, sync sessions, login entries, records, tunnels,
hosted apps) return to the shape the current release expects, by themselves, on machines nobody is
watching.

(2026-10-05) A survey of the owner's own machines found:
- Mutagen sessions for sandboxes deleted weeks earlier, still being retried;
- two device agents on one PC both restarting the same sandbox;
- old agent generations never removed;
- volumes no container claimed;
- a 40 GB backup of a sandbox the other side of the PC kept.

Each piece healed well within one process's memory. None healed what fell outside it. The rules below are what every
component now follows, so a release brings old installs to the current shape instead of leaving them as they were.
The audit behind them is `docs/research/self-healing-audit-2026-10.md` in the workspace, outside this repository.

```mermaid
flowchart LR
    owner["Owner stamp<br/>who made it, for what"] --> lease["Lease<br/>the keeping side's heartbeat"]
    record["Deletion record<br/>tombstone · edge verdict"] --> retire["Retire after the trash window"]
    level["Level-triggered reconcile<br/>list the live system, not memory"] --> retire
    lease --> act(["Act only on what is mine,<br/>skip and report on doubt"])
    retire --> act
    act --> report["Counts reported<br/>upkeep · host report · health"]
```

## The rules

1. **Everything carries its owner.** Each object says who made it and for what, and an unattended actor touches only
   what it owns.
   - Containers: `HOST_PLATFORM` plus `HOST_ENV`, and `dev.intentic.*` labels ([`ic`'s side.rs](../../_hosts/ic/src/sandbox/side.rs), [labels.rs](../../_hosts/ic/src/sandbox/labels.rs)).
     `ic`'s recreate adds them to a container made before they existed, so every update adopts the old ones.
   - Mutagen sessions: `intentic-owner` labels ([`mutagen.ts`](../../_devices/machine/src/sync/mutagen.ts)).
   - Daemon children: `INTENTIC_DAEMON_GEN` ([`workload-stamp.ts`](../../_sandbox/sandbox/src/seams/workload-stamp.ts)).
   - Tunnels: an instance id ([`identity.rs`](../../_sandbox/netd/crates/tunnel/src/identity.rs)).
2. **Ownership is a lease.**
   - The environment that keeps a sandbox writes `/history/.ic/keeper.json` inside it on every keeper pass. The
     other side of a PC adopts the sandbox when that heartbeat has been silent for half an hour
     ([`inside.rs`](../../_hosts/ic/src/sandbox/inside.rs)).
   - The ingress holds one instance per sandbox while its carrier is heard, and lets a new instance from the same
     place replace it ([`registry.rs`](../../_platform/ingress/src/registry.rs)).
3. **Deletion is a record.** A consumer retires its own state only on a positive "gone": a tombstone, the edge's
   `unknown-sandbox` verdict, or `ic`'s own listing and trash. It retires it after the 7-day trash window, never on
   absence alone.
   - Sync pairings and device links follow it ([`gone.ts`](../../_devices/machine/src/sync/gone.ts),
     [`retire.ts`](../../_devices/machine/src/sync/retire.ts)).
   - So do the hosted and DNS reapers ([`hosted.ts`](../../_platform/api/src/sandbox/hosted/hosted.ts)).
4. **Converge on a level, not an event.** Clean-ups run as standing passes that list the live system, not only at
   start or once behind a marker:
   - the device agent's upkeep pass, every 6 hours ([`upkeep/`](../../_devices/machine/src/upkeep)), over a list of
     everything intentic ever installed on a machine. An entry done once is done behind a marker of its own, never one
     for all, so an entry a later release adds still runs on a machine that holds every older marker;
   - the daemon's persistent chore clock ([`boot-chores.ts`](../../_sandbox/sandbox/src/bootstrap/boot-chores.ts)),
     which also holds the retention passes (aged agents, aged state, logs, finished terminals);
   - the daemon's boot pass over `.agents/skills/`, which sets aside a skill a release retired
     ([`skill-retirement.ts`](../../_sandbox/sandbox/src/settings/skill-retirement.ts)) and leaves one it cannot read
     or attribute;
   - the platform's daily sweeps, including the app-shape check.
5. **Every store has a retention**, and goes through a trash first wherever a person might want it back:
   - `ic` backups and records;
   - the agent's trash and audit log;
   - `/history/trash`, parked refs and git objects;
   - dind data, and the desktop app's run logs.
6. **Destroy only on positive evidence.** A side `ic` cannot read is Unknown, never "mine"
   ([`side.rs`](../../_hosts/ic/src/sandbox/side.rs)). A listing docker would not give is a failure, not an empty
   machine. A hosted app without a tombstone is `forgotten`, reported and left standing.
