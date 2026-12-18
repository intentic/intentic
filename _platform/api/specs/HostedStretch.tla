--------------------------- MODULE HostedStretch ---------------------------
(***************************************************************************)
(* The awake-hour meter of ONE hosted machine: its Fly state, its          *)
(* HostedMachine row, the row's `wokeAt` column, and every path that       *)
(* opens or closes the stretch that column holds (hosted-usage.ts and its  *)
(* callers). A stretch is an id, not a duration: the properties are about  *)
(* which stretches reach hostedUsage, and how many times. Each shared step *)
(* is one transaction holding the row lock, so it is one atomic action.    *)
(* The app's advisory lock (hosted-app-lock.ts) is `appLock`: a wake's     *)
(* start and the idle sweep's collection both hold it.                     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Wakes   \* concurrent `wake` requests, each one-shot

None == 0
Nobody == "nobody"
\* Stretch 1 predates the model; each wake mints at most one more.
Stretches == 1..(1 + Cardinality(Wakes))
Procs == Wakes \cup {"meter", "abuse", "idle", "trash"}

VARIABLES
    fly,              \* the machine as Fly holds it
    row,              \* whether the HostedMachine row exists
    wokeAt,           \* the stretch the row holds open, None when closed
    nextId,           \* the id the next open mints
    charged,          \* per stretch: how many times chargeMinutes added it
    pc,               \* per process: its next step
    snap,             \* per process: the wokeAt it read
    destroyedRunning, \* the idle sweep destroyed a machine Fly had running
    appLock           \* who holds the app's advisory lock, Nobody when free

vars == <<fly, row, wokeAt, nextId, charged, pc, snap, destroyedRunning, appLock>>

TypeOK ==
    /\ fly \in {"stopped", "running", "gone"}
    /\ row \in BOOLEAN
    /\ wokeAt \in {None} \cup Stretches
    /\ nextId \in 2..(Cardinality(Stretches) + 1)
    /\ charged \in [Stretches -> Nat]
    /\ snap \in [Procs -> {None} \cup Stretches]
    /\ destroyedRunning \in BOOLEAN
    /\ appLock \in {Nobody} \cup Procs
    /\ ~row => wokeAt = None

Init ==
    /\ nextId = 2
    /\ row = TRUE
    /\ pc = [p \in Procs |-> "idle"]
    /\ snap = [p \in Procs |-> None]
    /\ destroyedRunning = FALSE
    /\ appLock = Nobody
    /\ \/ fly = "running" /\ wokeAt = 1 /\ charged = [s \in Stretches |-> 0]
       \/ fly = "stopped" /\ wokeAt = 1 /\ charged = [s \in Stretches |-> 0]
       \/ fly = "stopped" /\ wokeAt = None /\ charged = [s \in Stretches |-> IF s = 1 THEN 1 ELSE 0]

Charge(s) == IF s = None THEN charged ELSE [charged EXCEPT ![s] = @ + 1]
Goto(p, l) == pc' = [pc EXCEPT ![p] = l]
Keep(p, v) == snap' = [snap EXCEPT ![p] = v]

(***************************************************************************)
(* Shared steps.                                                           *)
(***************************************************************************)

\* closeHostedStretch: closes and charges the stretch the process read, only while the row still holds it.
Close(p, next) ==
    /\ IF row /\ snap[p] # None /\ wokeAt = snap[p]
          THEN wokeAt' = None /\ charged' = Charge(snap[p])
          ELSE UNCHANGED <<wokeAt, charged>>
    /\ Goto(p, next)
    /\ UNCHANGED <<fly, row, nextId, snap, destroyedRunning, appLock>>

\* dropHostedMachine: deletes the row, charging whatever stretch it holds at that moment.
Drop(p, next) ==
    /\ row' = FALSE
    /\ wokeAt' = None
    /\ charged' = IF row THEN Charge(wokeAt) ELSE charged
    /\ Goto(p, next)
    /\ UNCHANGED <<fly, nextId, snap, destroyedRunning>>

Forget(p, next) == Drop(p, next) /\ UNCHANGED appLock

(***************************************************************************)
(* wake (sandbox.routes.ts): read the row, settleHostedStretch, wakeHosted,*)
(* then openStretchOrStop. Any browser that loses the daemon calls it.     *)
(***************************************************************************)

WakeRead(w) ==
    /\ pc[w] = "idle"
    /\ IF row THEN Keep(w, wokeAt) /\ Goto(w, "settle") ELSE UNCHANGED snap /\ Goto(w, "done")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, destroyedRunning, appLock>>

\* A closed column returns before asking Fly; a live or unreachable machine leaves it open.
WakeSettle(w) ==
    /\ pc[w] = "settle"
    /\ \/ Goto(w, "start")
       \/ snap[w] # None /\ fly \in {"stopped", "gone"} /\ Goto(w, "close")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

WakeClose(w) == pc[w] = "close" /\ Close(w, "start")

\* A refused start on a live machine reads as success, so only a stopped one can fail. The start takes the app's
\* lock without waiting and lets it go once Fly answers, all in this step; held by another, the wake answers busy.
WakeStart(w) ==
    /\ pc[w] = "start"
    /\ IF appLock = Nobody
          THEN \/ fly = "gone" /\ UNCHANGED fly /\ Goto(w, "forget")
               \/ fly # "gone" /\ fly' = "running" /\ Goto(w, "open")
               \/ fly = "stopped" /\ UNCHANGED fly /\ Goto(w, "done")
          ELSE UNCHANGED fly /\ Goto(w, "done")
    /\ UNCHANGED <<row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

\* forgetHostedMachine, on a machine Fly no longer has.
WakeForget(w) == pc[w] = "forget" /\ Forget(w, "done")

\* openHostedStretch: charges the stretch the row still holds and opens the next; no row means "undo".
WakeOpen(w) ==
    /\ pc[w] = "open"
    /\ IF row
          THEN /\ wokeAt' = nextId
               /\ nextId' = nextId + 1
               /\ charged' = Charge(wokeAt)
               /\ Goto(w, "done")
          ELSE /\ UNCHANGED <<wokeAt, nextId, charged>>
               /\ Goto(w, "undo")
    /\ UNCHANGED <<fly, row, snap, destroyedRunning, appLock>>

\* The stop openStretchOrStop issues for a machine it started with no row left to bill it.
WakeUndo(w) ==
    /\ pc[w] = "undo"
    /\ fly' = IF fly = "running" THEN "stopped" ELSE fly
    /\ Goto(w, "done")
    /\ UNCHANGED <<row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

(***************************************************************************)
(* meter (hosted-meter.ts): settleHostedStretches every tick, under        *)
(* JOB_HOSTED_METER, so one pass at a time.                                *)
(***************************************************************************)

MeterRead ==
    /\ pc["meter"] = "idle"
    /\ row /\ wokeAt # None
    /\ Keep("meter", wokeAt)
    /\ Goto("meter", "settle")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, destroyedRunning, appLock>>

MeterSettle ==
    /\ pc["meter"] = "settle"
    /\ \/ Goto("meter", "idle")
       \/ fly \in {"stopped", "gone"} /\ Goto("meter", "close")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

MeterClose == pc["meter"] = "close" /\ Close("meter", "idle")

(***************************************************************************)
(* abuse (hosted-abuse.ts): stop a machine at full load, close at now.     *)
(***************************************************************************)

AbuseRead ==
    /\ pc["abuse"] = "idle"
    /\ row /\ fly = "running"
    /\ Keep("abuse", wokeAt)
    /\ Goto("abuse", "stop")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, destroyedRunning, appLock>>

AbuseStop ==
    /\ pc["abuse"] = "stop"
    /\ IF fly = "gone" THEN UNCHANGED fly /\ Goto("abuse", "done") ELSE fly' = "stopped" /\ Goto("abuse", "close")
    /\ UNCHANGED <<row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

AbuseClose == pc["abuse"] = "close" /\ Close("abuse", "done")

(***************************************************************************)
(* idle (hosted-idle.ts decideIdleMachine): forget a machine Fly lost;     *)
(* collect one stopped past its deadline under the app's lock, reading Fly *)
(* again there (collectIdleMachine), then forget it.                       *)
(***************************************************************************)

IdleRead ==
    /\ pc["idle"] = "idle"
    /\ row
    /\ Goto("idle", "settle")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

\* The first look, outside the lock. Not due, still running, or getMachine failed: the machine is kept.
IdleSettle ==
    /\ pc["idle"] = "settle"
    /\ \/ Goto("idle", "done")
       \/ fly = "gone" /\ Goto("idle", "forget")
       \/ fly = "stopped" /\ Goto("idle", "lock")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

\* Taken without waiting: a start or a change holding it leaves the machine to tomorrow's pass.
IdleLock ==
    /\ pc["idle"] = "lock"
    /\ IF appLock = Nobody
          THEN appLock' = "idle" /\ Goto("idle", "recheck")
          ELSE UNCHANGED appLock /\ Goto("idle", "done")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning>>

\* Under the lock: the row and Fly read again. Only a machine still stopped is collected.
IdleRecheck ==
    /\ pc["idle"] = "recheck"
    /\ IF row /\ fly = "stopped"
          THEN UNCHANGED appLock /\ Goto("idle", "destroy")
          ELSE appLock' = Nobody /\ Goto("idle", "done")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning>>

IdleDestroy ==
    /\ pc["idle"] = "destroy"
    /\ fly' = "gone"
    /\ destroyedRunning' = (destroyedRunning \/ fly = "running")
    /\ Goto("idle", "forget")
    /\ UNCHANGED <<row, wokeAt, nextId, charged, snap, appLock>>

\* The row goes, and the lock with it when the sweep holds it (a machine Fly lost is forgotten without it).
IdleForget ==
    /\ pc["idle"] = "forget"
    /\ Drop("idle", "done")
    /\ appLock' = IF appLock = "idle" THEN Nobody ELSE appLock

(***************************************************************************)
(* trash (sandbox-trash.ts trashSandbox): one transaction that deletes the *)
(* row (charging it), then the stop.                                       *)
(***************************************************************************)

TrashRead ==
    /\ pc["trash"] = "idle"
    /\ Goto("trash", IF row THEN "forget" ELSE "done")
    /\ UNCHANGED <<fly, row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

TrashForget == pc["trash"] = "forget" /\ Forget("trash", "stop")

TrashStop ==
    /\ pc["trash"] = "stop"
    /\ fly' = IF fly = "running" THEN "stopped" ELSE fly
    /\ Goto("trash", "done")
    /\ UNCHANGED <<row, wokeAt, nextId, charged, snap, destroyedRunning, appLock>>

(***************************************************************************)
(* The machine on its own: the daemon exits on idle (and the meter's       *)
(* over-budget stop looks the same), and Fly can lose it. Fly autostart is *)
(* off (sandbox-run fly.ts), so only a wake starts it.                     *)
(***************************************************************************)

SelfStop ==
    /\ fly = "running"
    /\ fly' = "stopped"
    /\ UNCHANGED <<row, wokeAt, nextId, charged, pc, snap, destroyedRunning, appLock>>

Vanish ==
    /\ fly # "gone"
    /\ fly' = "gone"
    /\ UNCHANGED <<row, wokeAt, nextId, charged, pc, snap, destroyedRunning, appLock>>

Next ==
    \/ \E w \in Wakes :
          \/ WakeRead(w) \/ WakeSettle(w) \/ WakeClose(w) \/ WakeStart(w)
          \/ WakeForget(w) \/ WakeOpen(w) \/ WakeUndo(w)
    \/ MeterRead \/ MeterSettle \/ MeterClose
    \/ AbuseRead \/ AbuseStop \/ AbuseClose
    \/ IdleRead \/ IdleSettle \/ IdleLock \/ IdleRecheck \/ IdleDestroy \/ IdleForget
    \/ TrashRead \/ TrashForget \/ TrashStop
    \/ SelfStop \/ Vanish

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* State-space reductions for TLC; neither changes which states violate a  *)
(* property.                                                               *)
(***************************************************************************)

\* Wake requests are interchangeable: every property is about the machine, never a request.
WakeSymmetry == Permutations(Wakes)

\* From these steps on, a process never reads its snapshot again before taking a new one.
Spent == {"idle", "done", "start", "open", "undo", "forget"}
View == <<fly, row, wokeAt, nextId, charged, pc, destroyedRunning, appLock,
          [p \in Procs |-> IF pc[p] \in Spent THEN None ELSE snap[p]]>>

(***************************************************************************)
(* Properties.                                                             *)
(***************************************************************************)

\* No stretch reaches hostedUsage twice.
NoDoubleCharge == \A s \in Stretches : charged[s] <= 1

\* Every stretch ever opened is either still open on the row or charged.
NoLostStretch == \A s \in Stretches : s < nextId => (charged[s] >= 1 \/ (row /\ wokeAt = s))

\* With nothing mid-flight, a running machine has a row holding an open stretch.
Quiescent == \A p \in Procs : pc[p] \in {"idle", "done"}
RunningIsMetered == (Quiescent /\ fly = "running") => (row /\ wokeAt # None)

\* The idle sweep never destroys a machine somebody has woken.
NoDestroyWhileRunning == ~destroyedRunning
=============================================================================
