import { UNDERTAKING_LEASE_DEFAULT_MS } from "@intentic/sandbox-contract/schemas/undertakings";
import { createUndertakingStore, MOST_HELD, UNDERTAKING_KEPT_MS, type UndertakingCaller, UndertakingRefused } from "./undertakings-store.js";

// The record of long work a client started, over a clock the suite moves: a key is claimed by one caller at a time, a
// second claim is refused or joins, a claimant that stops renewing is let go as abandoned with nobody asking, a settled
// record is kept for its minutes and then forgotten, and an extension reaches only the keys under its own namespace.

// The sandbox's clock and its one timer, both moved by `pass`.
const sandboxClock = () => {
    let at = 1_000_000;
    const timers = new Set<{ readonly due: number; readonly run: () => void }>();
    return {
        now: () => at,
        wake: (afterMs: number, run: () => void) => {
            const timer = { due: at + afterMs, run };
            timers.add(timer);
            return () => void timers.delete(timer);
        },
        pass: (ms: number): void => {
            at += ms;
            for (const timer of [...timers].toSorted((a, b) => a.due - b.due)) {
                if (timer.due <= at) {
                    timers.delete(timer);
                    timer.run();
                }
            }
        },
        armed: () => timers.size,
    };
};

const harness = () => {
    const clock = sandboxClock();
    const moves: ("milestone" | "chatter")[] = [];
    const store = createUndertakingStore({ now: clock.now, wake: clock.wake, changed: (milestone) => moves.push(milestone ? "milestone" : "chatter") });
    return { clock, moves, store };
};

const ada: UndertakingCaller = { actor: "ada@example.com", extension: undefined };
const bob: UndertakingCaller = { actor: "bob@example.com", extension: undefined };
const pipelines: UndertakingCaller = { actor: undefined, extension: "intentic.pipelines" };

const ADD = { key: "runners/z440/add", what: "Adding z440-worker-9", tag: "z440\nadd", progress: "Adding z440-worker-9: this takes a few minutes." };

const refusal = (work: () => void): UndertakingRefused => {
    try {
        work();
    } catch (error) {
        if (error instanceof UndertakingRefused) {
            return error;
        }
        throw error;
    }
    throw new Error("expected a refusal");
};

test("a claim files the work running for every reader, and a second claim of the key is refused or joins it", () => {
    const { store, moves } = harness();
    const first = store.claim(ada, { ...ADD, leaseMs: 60_000 });
    expect(first).toMatchObject({ claim: "claimed", undertaking: { key: ADD.key, state: "running", what: ADD.what, tag: ADD.tag, progress: ADD.progress, mine: true } });
    expect(first.lease).toEqual(expect.any(String));
    // A request doing the work may name it, and this daemon serves it (`serve`).
    expect(first.serves).toBe(true);
    expect(moves).toEqual(["milestone"]);

    // Another computer pressing Add while the first registration runs: nothing starts, and it is told what runs.
    const second = store.claim(bob, { ...ADD, what: "Adding z440-worker-10" });
    expect(second).toEqual({ claim: "refused", undertaking: expect.objectContaining({ id: first.undertaking.id, what: ADD.what, mine: false }) });
    expect(second.lease).toBeUndefined();

    // Asked to join, it follows the same claim, still without its lease.
    const joined = store.claim(bob, { ...ADD, join: true });
    expect(joined).toEqual({ claim: "joined", undertaking: expect.objectContaining({ id: first.undertaking.id, state: "running" }) });
    expect(moves).toEqual(["milestone"]);

    // Every reader sees it, each told whether it is their own.
    expect(store.list(bob).undertakings).toEqual([expect.objectContaining({ key: ADD.key, mine: false })]);
    expect(store.list(ada).undertakings).toEqual([expect.objectContaining({ key: ADD.key, mine: true })]);
});

test("the claimant reports progress and lines, renewing its lease; a bare renewal moves nothing a reader draws", () => {
    const { store, clock, moves } = harness();
    const { lease = "" } = store.claim(ada, { ...ADD, leaseMs: 10_000 });
    moves.length = 0;

    clock.pass(8_000);
    const reported = store.report(ada, { key: ADD.key, lease, progress: { step: "download", of: 3 }, lines: ["fetching runner 2.330"] });
    expect(reported.undertaking).toMatchObject({ state: "running", progress: { step: "download", of: 3 }, lines: ["fetching runner 2.330"], leaseUntil: clock.now() + 10_000 });
    expect(moves).toEqual(["chatter"]);

    clock.pass(8_000);
    expect(store.report(ada, { key: ADD.key, lease }).undertaking).toMatchObject({ state: "running", progress: { step: "download", of: 3 }, leaseUntil: clock.now() + 10_000 });
    expect(moves).toEqual(["chatter"]);

    // Sixteen seconds in, past the first lease: renewing kept it going.
    expect(store.list(bob).undertakings[0]?.state).toBe("running");
});

test("a claimant that stops renewing is released as abandoned by the timer, with nobody asking, and the key is free again", () => {
    const { store, clock, moves } = harness();
    store.claim(ada, ADD);
    expect(clock.armed()).toBe(1);
    moves.length = 0;

    clock.pass(UNDERTAKING_LEASE_DEFAULT_MS);
    expect(moves).toEqual(["milestone"]);
    expect(store.list(bob).undertakings).toEqual([expect.objectContaining({ state: "abandoned", endedAt: clock.now(), keptUntil: clock.now() + UNDERTAKING_KEPT_MS })]);
    expect(store.list(bob).undertakings[0]?.leaseUntil).toBeUndefined();

    // Its claimant coming back too late is told its claim no longer holds; another may now claim the key.
    const late = refusal(() => store.report(ada, { key: ADD.key, lease: "whatever it held" }));
    expect(late.reason).toBe("stale");
    expect(store.claim(bob, ADD).claim).toBe("claimed");
});

test("a settle ends the claim with its answer or refusal, which every reader reads, and frees the key", () => {
    const { store, moves } = harness();
    const claimed = store.claim(ada, ADD);
    moves.length = 0;
    const settled = store.settle(ada, { key: ADD.key, lease: claimed.lease ?? "", outcome: { state: "done", value: { said: "Registered z440-worker-9." } } });
    expect(settled.undertaking).toMatchObject({ state: "done", value: { said: "Registered z440-worker-9." }, endedAt: expect.any(Number) });
    expect(settled.undertaking.leaseUntil).toBeUndefined();
    expect(moves).toEqual(["milestone"]);
    // A settle is once: the lease went with it.
    expect(refusal(() => store.settle(ada, { key: ADD.key, lease: claimed.lease ?? "", outcome: { state: "done" } })).reason).toBe("stale");

    const again = store.claim(bob, ADD);
    expect(again.claim).toBe("claimed");
    expect(again.undertaking.id).not.toBe(claimed.undertaking.id);
    const failed = store.settle(bob, {
        key: ADD.key,
        lease: again.lease ?? "",
        outcome: { state: "failed", failure: { title: "The change to z440-worker-9 on z440 failed", detail: "admin is needed on acme/shop" } },
    });
    expect(failed.undertaking).toMatchObject({ state: "failed", failure: { title: "The change to z440-worker-9 on z440 failed", detail: "admin is needed on acme/shop" } });
});

test("only the claimant's own lease reports or settles; a key nobody claimed is not found", () => {
    const { store } = harness();
    store.claim(ada, ADD);
    expect(refusal(() => store.report(bob, { key: ADD.key, lease: "guessed" })).reason).toBe("stale");
    expect(refusal(() => store.settle(bob, { key: ADD.key, lease: "guessed", outcome: { state: "done" } })).reason).toBe("stale");
    expect(refusal(() => store.report(ada, { key: "runners/omen/add", lease: "any" })).reason).toBe("missing");
    expect(store.list(bob).undertakings[0]?.state).toBe("running");
});

test("a settled record is kept for its minutes, then forgotten, and the timer disarms once nothing waits on a deadline", () => {
    const { store, clock } = harness();
    const { lease = "" } = store.claim(ada, ADD);
    store.settle(ada, { key: ADD.key, lease, outcome: { state: "done" } });
    expect(clock.armed()).toBe(1);

    clock.pass(UNDERTAKING_KEPT_MS - 1);
    expect(store.list(ada).undertakings).toHaveLength(1);
    clock.pass(1);
    expect(store.list(ada).undertakings).toEqual([]);
    expect(clock.armed()).toBe(0);
});

test("the oldest settled record makes room for a new claim past the most held, and with every one running the claim is refused", () => {
    const { store } = harness();
    const leases: string[] = [];
    for (let index = 0; index < MOST_HELD; index += 1) {
        leases.push(store.claim(ada, { key: `fan-out/${index}`, what: `Step ${index}` }).lease ?? "");
    }
    expect(refusal(() => store.claim(ada, { key: "fan-out/one-more", what: "One more" })).reason).toBe("full");

    // One settled makes room: the next new key takes its place, and the settled one is what goes.
    store.settle(ada, { key: "fan-out/7", lease: leases[7] ?? "", outcome: { state: "done" } });
    expect(store.claim(ada, { key: "fan-out/one-more", what: "One more" }).claim).toBe("claimed");
    const keys = store.list(ada).undertakings.map((record) => record.key);
    expect(keys).toHaveLength(MOST_HELD);
    expect(keys).not.toContain("fan-out/7");
});

test("an extension claims, reports, settles and reads only the keys under its own namespace", () => {
    const { store } = harness();
    const own = { key: "ext/intentic.pipelines/runners/z440/add", what: "Adding z440-worker-9" };
    const claimed = store.claim(pipelines, own);
    expect(claimed.claim).toBe("claimed");
    store.claim(ada, ADD);
    store.claim(ada, { key: "ext/intentic.deployments/deploy/web", what: "Deploying web" });

    // Another extension's keys and the editor's are out of its reach, to claim and to read.
    expect(refusal(() => store.claim(pipelines, { key: "ext/intentic.deployments/deploy/web", what: "Deploying web" })).reason).toBe("outside");
    expect(refusal(() => store.claim(pipelines, ADD)).reason).toBe("outside");
    // A key that only begins like its namespace is another's: `ext/intentic.pipelines-evil/…`.
    expect(refusal(() => store.claim(pipelines, { key: "ext/intentic.pipelines-evil/x", what: "x" })).reason).toBe("outside");
    expect(refusal(() => store.report(pipelines, { key: ADD.key, lease: "any" })).reason).toBe("outside");
    expect(store.list(pipelines).undertakings.map((record) => record.key)).toEqual([own.key]);
    expect(store.list(pipelines, "ext").undertakings.map((record) => record.key)).toEqual([own.key]);

    // A person reads every record, the extension's among them.
    expect(store.list(ada).undertakings.map((record) => record.key)).toEqual([own.key, ADD.key, "ext/intentic.deployments/deploy/web"]);
    expect(store.settle(pipelines, { key: own.key, lease: claimed.lease ?? "", outcome: { state: "done" } }).undertaking.state).toBe("done");
});

test("a reading narrowed to a scope holds the key itself and the keys below it, never a sibling that only begins alike", () => {
    const { store } = harness();
    store.claim(ada, { key: "runners", what: "All" });
    store.claim(ada, { key: "runners/z440/add", what: "Adding" });
    store.claim(ada, { key: "runners-old/x", what: "Old" });
    expect(store.list(ada, "runners").undertakings.map((record) => record.key)).toEqual(["runners", "runners/z440/add"]);
});

test("a request served for a record holds it with no lease until it ends, and its answer settles it; the claimant's late word changes nothing", () => {
    const { store, clock, moves } = harness();
    const claimed = store.claim(ada, ADD);
    const lease = claimed.lease ?? "";
    moves.length = 0;
    const serving = store.serve(ada, lease);
    expect(serving?.key).toBe(ADD.key);
    expect(store.list(bob).undertakings[0]?.leaseUntil).toBeUndefined();
    expect(moves).toEqual(["chatter"]);

    // The window that claimed it reloaded: no report comes, and the device takes minutes.
    clock.pass(UNDERTAKING_LEASE_DEFAULT_MS * 20);
    expect(store.list(bob).undertakings[0]?.state).toBe("running");
    // A report from a claimant still there renews nothing: the request holds it.
    expect(store.report(ada, { key: ADD.key, lease, progress: "still adding" }).undertaking).toMatchObject({ state: "running", progress: "still adding" });
    expect(store.list(bob).undertakings[0]?.leaseUntil).toBeUndefined();
    // Its claimant gave up waiting (a timeout, a dropped connection) and settles it: the work goes on, so the record does.
    const early = store.settle(ada, { key: ADD.key, lease, outcome: { state: "failed", failure: { title: "Timed out" } } });
    expect(early.undertaking.state).toBe("running");

    serving?.done({ said: "Registered z440-worker-9." });
    expect(store.list(bob).undertakings[0]).toMatchObject({ state: "done", value: { said: "Registered z440-worker-9." }, keptUntil: expect.any(Number) });
    expect(moves.at(-1)).toBe("milestone");

    // The claimant's own settle arrives after the daemon's, saying something else: the record stays as the request ended it.
    const late = store.settle(ada, { key: ADD.key, lease, outcome: { state: "failed", failure: { title: "Lost the answer" } } });
    expect(late.undertaking).toMatchObject({ state: "done", value: { said: "Registered z440-worker-9." } });
    expect(store.report(ada, { key: ADD.key, lease }).undertaking.state).toBe("done");
    // Nobody else's lease reaches it, and a second end changes nothing either.
    expect(refusal(() => store.settle(bob, { key: ADD.key, lease: "guessed", outcome: { state: "done" } })).reason).toBe("stale");
    serving?.failed("too late");
    expect(store.list(bob).undertakings[0]?.state).toBe("done");
});

test("a refused request settles its record failed, in the claim's own sentence with the refusal's message as the detail", () => {
    const { store } = harness();
    const failing = store.claim(ada, { ...ADD, failed: "Could not add z440-worker-9 to z440" });
    store.serve(ada, failing.lease ?? "")?.failed("admin is needed on acme/shop");
    expect(store.list(ada).undertakings[0]?.failure).toEqual({ title: "Could not add z440-worker-9 to z440", detail: "admin is needed on acme/shop" });

    // No sentence of its own: the record's `what` is said. A message that says nothing more is no detail.
    const plain = store.claim(ada, { key: "runners/omen/add", what: "Adding omen-worker-1" });
    store.serve(ada, plain.lease ?? "")?.failed("Adding omen-worker-1");
    expect(store.list(ada, "runners/omen/add").undertakings[0]?.failure).toEqual({ title: "Adding omen-worker-1" });
});

test("an answer too large to keep settles the record done without it; one with no JSON settles it done too", () => {
    const { store } = harness();
    const big = store.claim(ada, ADD);
    store.serve(ada, big.lease ?? "")?.done({ log: "x".repeat(70 * 1024) });
    expect(store.list(ada).undertakings[0]).toMatchObject({ state: "done" });
    expect(store.list(ada).undertakings[0]?.value).toBeUndefined();

    const empty = store.claim(ada, { key: "runners/omen/add", what: "Adding omen-worker-1" });
    store.serve(ada, empty.lease ?? "")?.done(undefined);
    expect(store.list(ada, "runners/omen/add").undertakings[0]).toMatchObject({ state: "done" });
});

test("a lease that holds no running record, or one beyond the caller's reach, serves nothing, and the lease keeps running", () => {
    const { store, clock } = harness();
    expect(store.serve(ada, "guessed")).toBeUndefined();
    const claimed = store.claim(ada, ADD);
    // An extension's token cannot hold a record outside its namespace, even with the lease in hand.
    expect(store.serve(pipelines, claimed.lease ?? "")).toBeUndefined();
    clock.pass(UNDERTAKING_LEASE_DEFAULT_MS);
    expect(store.list(ada).undertakings[0]?.state).toBe("abandoned");
    // Once it ended, its lease serves nothing.
    expect(store.serve(ada, claimed.lease ?? "")).toBeUndefined();

    const own = store.claim(pipelines, { key: "ext/intentic.pipelines/runners/z440/add", what: "Adding z440-worker-9" });
    expect(store.serve(pipelines, own.lease ?? "")?.key).toBe("ext/intentic.pipelines/runners/z440/add");
});
