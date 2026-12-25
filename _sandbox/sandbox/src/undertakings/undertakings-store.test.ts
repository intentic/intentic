import { UNDERTAKING_LEASE_DEFAULT_MS } from "@intentic/sandbox-contract/schemas/undertakings";
import { createUndertakingStore, MOST_HELD, UNDERTAKING_KEPT_MS, type UndertakingCaller, UndertakingRefused } from "./undertakings-store.js";

// The record of long work a client started: a key is claimed by one caller at a time, a claimant that stops renewing is
// let go with nobody asking, a settled record is kept for its minutes and then forgotten, a served request's end decides
// its record, and an extension reaches only the keys under its own namespace.

const pass = (ms: number): void => void jest.advanceTimersByTime(ms);
beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

const harness = () => {
    const moves: ("milestone" | "chatter")[] = [];
    const store = createUndertakingStore((milestone) => moves.push(milestone ? "milestone" : "chatter"));
    return { moves, store, keys: (caller: UndertakingCaller, under?: string) => store.list(caller, under).undertakings.map((record) => record.key) };
};

const ada: UndertakingCaller = { actor: "ada@example.com", extension: undefined };
const bob: UndertakingCaller = { actor: "bob@example.com", extension: undefined };
const pipelines: UndertakingCaller = { actor: undefined, extension: "intentic.pipelines" };

const ADD = { key: "runners/z440/add", what: "Adding z440-worker-9" };
const DONE = { state: "done" } as const;

const refusal = (work: () => void): UndertakingRefused["reason"] | undefined => {
    try {
        work();
        return undefined;
    } catch (error) {
        if (error instanceof UndertakingRefused) {
            return error.reason;
        }
        throw error;
    }
};

test("a running key is one claimant's: a second claim is refused or joins it, and neither is handed the lease", () => {
    const { store, moves } = harness();
    const first = store.claim(ada, ADD);
    expect(first).toMatchObject({ claim: "claimed", lease: expect.any(String), undertaking: { state: "running", mine: true } });
    const running = expect.objectContaining({ id: first.undertaking.id, what: ADD.what, mine: false });
    expect(store.claim(bob, { ...ADD, what: "Adding another" })).toEqual({ claim: "refused", undertaking: running });
    expect(store.claim(bob, { ...ADD, join: true })).toEqual({ claim: "joined", undertaking: running });
    expect(store.list(bob).undertakings).toEqual([running]);
    expect(moves).toEqual(["milestone"]);

    expect(refusal(() => store.report(bob, { key: ADD.key, lease: "guessed" }))).toBe("stale");
    expect(refusal(() => store.settle(bob, { key: ADD.key, lease: "guessed", outcome: DONE }))).toBe("stale");
    expect(refusal(() => store.report(ada, { key: "runners/omen/add", lease: "any" }))).toBe("missing");
});

test("a claimant holds its key while it renews; once it stops the timer lets the key go, told to readers unasked", () => {
    const { store, moves } = harness();
    const { lease = "" } = store.claim(ada, { ...ADD, leaseMs: 10_000 });
    pass(8_000);
    expect(store.report(ada, { key: ADD.key, lease, progress: "downloading", lines: ["fetching"] }).undertaking).toMatchObject({ progress: "downloading", lines: ["fetching"] });
    pass(8_000);
    // A bare renewal keeps what was said and is no news.
    expect(store.report(ada, { key: ADD.key, lease }).undertaking).toMatchObject({ state: "running", progress: "downloading", leaseUntil: Date.now() + 10_000 });
    expect(moves).toEqual(["milestone", "chatter"]);

    pass(10_000);
    expect(moves).toEqual(["milestone", "chatter", "milestone"]);
    expect(store.list(bob).undertakings).toEqual([expect.objectContaining({ state: "abandoned", endedAt: Date.now() })]);
    expect(refusal(() => store.report(ada, { key: ADD.key, lease }))).toBe("stale");
    expect(store.claim(bob, ADD).claim).toBe("claimed");
});

test("a settled record frees its key, keeps its outcome for its minutes, and is then forgotten", () => {
    const { store } = harness();
    const { lease = "", undertaking } = store.claim(ada, ADD);
    const failure = { title: "The change failed", detail: "admin is needed" };
    expect(store.settle(ada, { key: ADD.key, lease, outcome: { state: "failed", failure } }).undertaking).toMatchObject({ state: "failed", failure });
    expect(refusal(() => store.settle(ada, { key: ADD.key, lease, outcome: DONE }))).toBe("stale");

    const again = store.claim(bob, ADD);
    expect(again.undertaking.id).not.toBe(undertaking.id);
    store.settle(bob, { key: ADD.key, lease: again.lease ?? "", outcome: { ...DONE, value: { said: "Registered." } } });
    pass(UNDERTAKING_KEPT_MS - 1);
    expect(store.list(ada).undertakings).toEqual([expect.objectContaining({ state: "done", value: { said: "Registered." } })]);
    pass(1);
    expect(store.list(ada).undertakings).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
});

test("past the most held, the oldest settled record makes room; with every one running the claim is refused", () => {
    const { store, keys } = harness();
    const leases = Array.from({ length: MOST_HELD }, (_, index) => store.claim(ada, { key: `fan-out/${index}`, what: "Step" }).lease ?? "");
    const more = { key: "fan-out/one-more", what: "One more" };
    expect(refusal(() => store.claim(ada, more))).toBe("full");
    for (const index of [7, 3]) {
        store.settle(ada, { key: `fan-out/${index}`, lease: leases[index] ?? "", outcome: DONE });
        pass(1);
    }
    store.claim(ada, more);
    expect(keys(ada)).toHaveLength(MOST_HELD);
    expect(keys(ada)).toContain("fan-out/3");
    expect(keys(ada)).not.toContain("fan-out/7");
});

test("an extension reaches only the keys under its own namespace, and a scope never a sibling that only begins alike", () => {
    const { store, keys } = harness();
    const own = "ext/intentic.pipelines/add";
    const outside = [ADD.key, "ext/intentic.deployments/web", "ext/intentic.pipelines-evil/x"];
    const { lease = "" } = store.claim(pipelines, { key: own, what: "Adding" });
    for (const key of outside) {
        expect(refusal(() => store.claim(pipelines, { key, what: "x" }))).toBe("outside");
        const held = store.claim(ada, { key, what: "x" }).lease ?? "";
        expect(refusal(() => store.report(pipelines, { key, lease: held }))).toBe("outside");
        // Even with the lease in hand, its request does not hold the record.
        expect(store.serve(pipelines, held)).toBeUndefined();
    }
    expect(keys(pipelines)).toEqual([own]);
    expect(keys(pipelines, "ext")).toEqual([own]);
    expect(keys(ada)).toEqual([own, ...outside]);
    expect(keys(ada, "ext/intentic.pipelines")).toEqual([own]);
    expect(store.serve(pipelines, lease)?.key).toBe(own);
});

test("a served request holds its record with no lease until it ends, and its end stands over the claimant's own word", () => {
    const { store, moves } = harness();
    const { lease = "" } = store.claim(ada, ADD);
    const serving = store.serve(ada, lease);
    // The window that claimed it reloaded: no report comes, and the device takes minutes.
    pass(UNDERTAKING_LEASE_DEFAULT_MS * 20);
    expect(store.report(ada, { key: ADD.key, lease, progress: "still adding" }).undertaking).toMatchObject({ state: "running", progress: "still adding" });
    expect(store.list(bob).undertakings[0]?.leaseUntil).toBeUndefined();
    // A claimant that gave up waiting (a timeout, a dropped connection) says nothing of the work the daemon still does.
    const lost = { key: ADD.key, lease, outcome: { state: "failed", failure: { title: "Timed out" } } } as const;
    expect(store.settle(ada, lost).undertaking.state).toBe("running");

    serving?.done({ said: "Registered." });
    expect(moves.at(-1)).toBe("milestone");
    serving?.failed("too late");
    expect(store.settle(ada, lost).undertaking).toMatchObject({ state: "done", value: { said: "Registered." } });
    expect(refusal(() => store.settle(bob, { key: ADD.key, lease: "guessed", outcome: DONE }))).toBe("stale");
    expect(store.serve(ada, lease)).toBeUndefined();
});

test("a served answer too large to keep, or with no JSON, still settles its record done, without a value", () => {
    const { store } = harness();
    for (const answer of [{ log: "x".repeat(70 * 1024) }, undefined, { big: 1n }]) {
        store.serve(ada, store.claim(ada, ADD).lease ?? "")?.done(answer);
        const [record] = store.list(ada).undertakings;
        expect(record).toMatchObject(DONE);
        expect(record?.value).toBeUndefined();
    }
});
