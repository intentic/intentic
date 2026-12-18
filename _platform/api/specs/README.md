# specs

TLA+ specs of the api's concurrent billing paths, model-checked with TLC to show that racing writers charge each hosted awake stretch exactly once, and that the idle sweep never destroys a machine a wake started.

```mermaid
flowchart LR
    wake["wake ×3"] --> row(["HostedMachine row<br/>open stretch wokeAt"])
    meter["meter"] --> row
    abuse["abuse watch"] --> row
    idle["idle sweep"] --> row
    trash["trash"] --> row
    row -- "close and charge" --> usage["hostedUsage"]
```

- `HostedStretch.tla` models one hosted machine: its Fly state, its `HostedMachine` row and the stretch that row's
  `wokeAt` holds open. The writers are processes: three racing wakes (`sandbox.routes.ts`), the meter
  (`hosted-meter.ts`), the abuse watch (`hosted-abuse.ts`), the idle sweep (`hosted-idle.ts`) and trash
  (`sandbox-trash.ts`). The machine can also stop itself or vanish from Fly. Each shared step is one transaction
  under the row lock, so the model treats it as one atomic action.
- `HostedStretch.cfg` checks `TypeOK`, `NoDoubleCharge` (no stretch reaches `hostedUsage` twice), `NoLostStretch`
  (every opened stretch is charged or still open on the row), `RunningIsMetered` (with nothing mid-flight, a
  running machine has a row holding an open stretch) and `NoDestroyWhileRunning` (the idle sweep never destroys a
  machine somebody has woken). `SYMMETRY` and `VIEW` shrink the state space without changing which states violate a
  property.
- `appLock` is the app's advisory lock (`hosted-app-lock.ts`). A wake's start takes it without waiting and answers
  busy when it is held (`WakeStart`). The idle sweep takes it the same way after its first look, reads the row and Fly
  again under it, and collects only a machine still stopped (`IdleLock`, `IdleRecheck`). (2026-12-17) The sweep used
  to read the machine stopped and destroy it in a later step with no lock, so a wake that started the machine between
  the two lost it. Dropping either half of the lock from the model brings that trace back.
- Code and tests for a modelled step cite `specs/HostedStretch.tla`, for example `src/sandbox/hosted/hosted-usage.ts`.

## Running TLC

TLC ships in `tla2tools.jar` from the TLA+ tools and needs a JVM; neither is part of the repo toolchain or CI.

```sh
cd _platform/api/specs
java -cp tla2tools.jar tlc2.TLC -config HostedStretch.cfg HostedStretch.tla
```
