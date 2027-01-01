import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { SyncChanges } from "@intentic/sandbox-contract/schemas/devices";
import type { SyncStateCopy } from "@intentic/sandbox-contract/sync/state-copy";
import type { Pairing } from "../config.js";
import { flushTarget, followedSandboxes } from "./change-follow.js";
import { passListing, type LiveSession } from "../mutagen.js";
import { type ChangesAnswer, createFlusher, fetchSyncChanges, type FollowSeams, followSyncChanges } from "./sync-changes.js";

describe("createFlusher", () => {
    // Drives a flusher whose flush takes `flushMs`, noting when each one started and how many ever ran at once.
    const flushing = (flushMs: number, timing: { readonly debounceMs: number; readonly minGapMs: number }) => {
        const seen = { starts: [] as number[], most: 0 };
        const began = Date.now();
        let inFlight = 0;
        const flusher = createFlusher(async () => {
            seen.starts.push(Date.now() - began);
            inFlight += 1;
            seen.most = Math.max(seen.most, inFlight);
            await new Promise((resolve) => setTimeout(resolve, flushMs));
            inFlight -= 1;
        }, timing);
        return { seen, flusher };
    };

    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    it("turns a burst of signals into one flush, after the debounce", async () => {
        const { seen, flusher } = flushing(1, { debounceMs: 20, minGapMs: 0 });
        for (let index = 0; index < 50; index += 1) {
            flusher.request();
        }
        await advanceTimersByTimeAsync(100);
        expect(seen.starts).toEqual([20]);
    });

    it("runs one flush at a time, and once more after it for everything asked meanwhile", async () => {
        const { seen, flusher } = flushing(60, { debounceMs: 1, minGapMs: 0 });
        flusher.request();
        await advanceTimersByTimeAsync(15);
        flusher.request();
        flusher.request();
        await advanceTimersByTimeAsync(500);
        expect(seen.starts).toHaveLength(2);
        expect(seen.most).toBe(1);
    });

    it("spaces flushes by the gap, so a file written without pause costs no more than the old scan", async () => {
        const { seen, flusher } = flushing(0, { debounceMs: 1, minGapMs: 80 });
        flusher.request();
        await advanceTimersByTimeAsync(10);
        flusher.request();
        await advanceTimersByTimeAsync(500);
        expect(seen.starts).toEqual([1, 81]);
    });

    it("runs nothing once stopped", async () => {
        const { seen, flusher } = flushing(1, { debounceMs: 10, minGapMs: 0 });
        flusher.request();
        flusher.stop();
        await advanceTimersByTimeAsync(100);
        expect(seen.starts).toEqual([]);
    });
});

describe("fetchSyncChanges", () => {
    const answering = (status: number, body: unknown = {}) => jest.fn<(url: string, init: RequestInit) => Promise<Response>>().mockResolvedValue(new Response(JSON.stringify(body), { status }));

    it("asks with the generation and epoch it last saw, on the sync token", async () => {
        const fetchImpl = answering(200, { epoch: "run", generation: 4 });
        const answer = await fetchSyncChanges("https://s.example/", "tok", { epoch: "r un", generation: 3 }, new AbortController().signal, fetchImpl);
        expect(answer).toEqual({ kind: "changes", changes: { epoch: "run", generation: 4 } });
        const [url, init] = fetchImpl.mock.calls[0] ?? [];
        expect(url).toBe("https://s.example/system/sync/changes?after=3&epoch=r%20un&copy=unsaid");
        expect(init?.headers).toEqual({ "x-intentic-sync": "tok" });
    });

    // An older daemon's answer: its sync token reaches no route it never declared (403), or no such route at all (404).
    it.each([403, 404])("reads %i as a sandbox that does not push", async (status) => {
        expect(await fetchSyncChanges("https://s.example", "tok", undefined, new AbortController().signal, answering(status))).toEqual({ kind: "unsupported" });
    });

    it("throws on anything else, which is an outage and records nothing", async () => {
        await expect(fetchSyncChanges("https://s.example", "tok", undefined, new AbortController().signal, answering(502))).rejects.toThrow("502");
    });
});

const changes = (generation: number, epoch = "run"): ChangesAnswer => ({ kind: "changes", changes: { epoch, generation } });

// Drives the follow through a script of answers; it stops once the script runs out.
const follow = async (script: readonly (ChangesAnswer | Error)[]) => {
    const abort = new AbortController();
    const supported: boolean[] = [];
    const waits: number[] = [];
    const asked: (SyncChanges | undefined)[] = [];
    const copies: (SyncStateCopy | "nothing" | "lost")[] = [];
    const seen = { changed: 0, supported, waits, asked, copies };
    let index = 0;
    const seams: FollowSeams = {
        target: () => ({ base: "https://s.example", syncToken: "tok" }),
        ask: async (_base, _token, last) => {
            seen.asked.push(last);
            const next = script[index];
            index += 1;
            if (next === undefined) {
                abort.abort();
                throw new Error("done");
            }
            if (next instanceof Error) {
                throw next;
            }
            return next;
        },
        changed: () => {
            seen.changed += 1;
        },
        supported: (pushes) => seen.supported.push(pushes),
        stateCopy: (said) => void seen.copies.push(said ?? "nothing"),
        lost: () => void seen.copies.push("lost"),
        wait: async (ms) => {
            seen.waits.push(ms);
        },
    };
    await followSyncChanges(seams, abort.signal);
    return seen;
};

describe("followSyncChanges", () => {
    it("flushes on the first answer, on every move, and not on a hold that ran out", async () => {
        const seen = await follow([changes(0), changes(0), changes(1), changes(3), changes(3)]);
        expect(seen.changed).toBe(3);
        expect(seen.supported).toEqual([true, true, true, true, true]);
        expect(seen.asked.slice(0, 3)).toEqual([undefined, { epoch: "run", generation: 0 }, { epoch: "run", generation: 0 }]);
    });

    it("reads a daemon restart as a move", async () => {
        const seen = await follow([changes(5, "one"), changes(0, "two")]);
        expect(seen.changed).toBe(2);
    });

    it("after a failed ask, retries on a short ladder and catches up with a flush", async () => {
        const seen = await follow([changes(2), new Error("reset"), new Error("reset"), changes(2)]);
        expect(seen.waits).toEqual([1_000, 2_000]);
        expect(seen.changed).toBe(2);
        // the ask after an outage names no generation: anything missed meanwhile is answered at once
        expect(seen.asked[3]).toBeUndefined();
    });

    it("says an older sandbox does not push, and asks it again only after a long wait", async () => {
        const seen = await follow([{ kind: "unsupported" }, changes(0)]);
        expect(seen.supported).toEqual([false, true]);
        expect(seen.waits).toEqual([10 * 60_000]);
        expect(seen.changed).toBe(1);
    });
});

describe("what an answer says of the state copy", () => {
    it("is handed on with every answer, and is no change of the workspace's files", async () => {
        const said = (stateCopy: SyncStateCopy): ChangesAnswer => ({ kind: "changes", changes: { epoch: "run", generation: 1, stateCopy } });
        const seen = await follow([said({ wanted: true }), said({ wanted: true, run: 5 }), said({ wanted: false })]);
        expect(seen.copies.slice(0, 3)).toEqual([{ wanted: true }, { wanted: true, run: 5 }, { wanted: false }]);
        expect(seen.changed).toBe(1);
    });

    it("is nothing from an older sandbox, and lost while one does not answer, which are two different things", async () => {
        const seen = await follow([changes(0), new Error("reset"), { kind: "unsupported" }]);
        expect(seen.copies.slice(0, 3)).toEqual(["nothing", "lost", "lost"]);
    });
});

describe("what a change flushes", () => {
    const pairing = (over: Partial<Pairing>): Pairing => ({ sandboxUrl: "https://a.example/", sandboxId: "a", mode: "sync", localDir: "/w/a", syncToken: "tok", ...over });
    // The same pairing without its folder, or without its token: exactOptionalPropertyTypes will not spell either as undefined.
    const folderless = ({ localDir: _dropped, ...rest }: Pairing): Pairing => rest;
    const tokenless = ({ syncToken: _dropped, ...rest }: Pairing): Pairing => rest;

    it("flushes the workspace session unless something holds it, and never a mirror-only pairing's", () => {
        expect(flushTarget(pairing({}), Date.now())).toBe("intentic-a");
        expect(flushTarget(pairing({ ownerPausedAt: 1 }), Date.now())).toBeUndefined();
        expect(flushTarget(folderless(pairing({ mode: "mirror" })), Date.now())).toBeUndefined();
    });

    it("follows each syncing sandbox it has a token for, and none said to be gone", () => {
        const followed = followedSandboxes(
            [pairing({}), pairing({ sandboxId: "b", goneSince: 1 }), pairing({ sandboxId: "c", mode: "mirror" }), tokenless(pairing({ sandboxId: "d" }))].map((held) => ({
                pairing: held,
                base: "http://127.0.0.1:1",
            })),
        );
        expect([...followed.keys()]).toEqual(["a"]);
    });
});

describe("passListing", () => {
    it("reads once for every reader of a pass, and again once dropped", async () => {
        let reads = 0;
        const listing = passListing((): LiveSession[] => {
            reads += 1;
            return [];
        });
        await listing.read();
        await listing.read();
        expect(reads).toBe(1);
        listing.invalidate();
        await listing.read();
        expect(reads).toBe(2);
    });

    it("keeps no listing that did not answer", async () => {
        let reads = 0;
        const listing = passListing(() => {
            reads += 1;
            return undefined;
        });
        await listing.read();
        await listing.read();
        expect(reads).toBe(2);
    });
});
