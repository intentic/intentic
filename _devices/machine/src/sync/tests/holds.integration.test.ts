import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { Pairing } from "../config.js";

/* FILE SYNC RUNS OR HOLDS STILL BY ONE RULE (holds.ts): what holds it is read off the pairing's facts, and every pass
   makes Mutagen agree. Each case here is a way sync was found paused with nothing left to lift it, or resumed under a
   pause somebody still meant, before a pause was a fact rather than a marker beside Mutagen's own state. On a throwaway
   home, since config.ts fixes its paths at import time; Mutagen is a shell script that keeps each session's state. */
process.env["HOME"] = mkdtempSync(join(tmpdir(), "holds-"));
process.env["USERPROFILE"] = process.env["HOME"];
const { baseDir } = await import("../../config.js");
const { pairingSlugs, readState, setOwnerPaused, setTransferSince, setUnreachableSince, upsertPairing } = await import("../config.js");
const {
    holdSessions,
    holdsSync,
    holdWhenMoved,
    markOwnerPausesAdopted,
    PROBATION_SILENCE_MS,
    recordOf,
    RELEASE_FORWARDS_MS,
    settledFromStep,
    shouldReleaseForwards,
    swapBegan,
    swapStep,
    syncHeld,
    syncHolds,
    UNREACHABLE_HOLD_MS,
} = await import("../holds.js");
const { passListing, readAllSessions, resumeSessions, sessionName } = await import("../mutagen.js");
const { mutagenSession, realProjectRunner } = await import("../project/project-remote.js");
const { exclusively, transferHold, whileHeld } = await import("../project/project-transfer.js");
const { holdSyncDuringSwaps } = await import("../mirror.js");
const { sandboxAnswered, sandboxSaidGone } = await import("../gone-watch.js");

// (2026-10-19) A RESUME HAS TO TAKE. After a rebuild the owner kept finding a sandbox's file sync
// paused, the log saying the swap was settled and file sync resumed. Mutagen's `sync resume a b` stops at the first
// session that cannot connect, which right after a swap is the usual case, and leaves the rest paused; the watcher took
// its exit code for the answer and dropped its mark either way. Here Mutagen is a shell script that behaves as 0.18.1's
// does: a resume marks its session unpaused first and fails afterwards when it cannot connect, and one call over several
// sessions stops at the first that failed.
const SANDBOX = "sandbox-82789f4106b4-example-com";
const RESUMING_URL = "https://sandbox-82789f4106b4.example.com";
const MAIN = `intentic-${SANDBOX}`;
const STATE = `intentic-${SANDBOX}-state`;

interface StatefulMutagen {
    readonly path: string;
    // Every resume and pause it was asked for, one line per call, its sessions after the verb.
    readonly calls: () => Promise<string[]>;
    readonly paused: (name: string) => Promise<boolean>;
    // How the next resumes go: `unreachable` sessions are unpaused and then fail to connect, as against a sandbox still
    // coming up; `untaken` ones are never reached at all (a daemon that did not answer in time) and stay paused.
    readonly set: (behaviour: { readonly unreachable?: readonly string[]; readonly untaken?: readonly string[] }) => Promise<void>;
}

const statefulMutagen = async (sessions: readonly string[], paused: readonly string[] = []): Promise<StatefulMutagen> => {
    const dir = mkdtempSync(join(tmpdir(), "fake-mutagen-"));
    const state = join(dir, "state");
    await mkdir(state);
    for (const name of sessions) {
        await writeFile(join(state, name), paused.includes(name) ? "paused" : "running");
    }
    await writeFile(join(dir, "unreachable"), "");
    await writeFile(join(dir, "untaken"), "");
    const path = join(dir, "mutagen");
    await writeFile(
        path,
        `#!/bin/sh
S=${state}
if [ "$2" = "list" ]; then
  if [ "$4" = "{{json .}}" ]; then
    out="["; sep=""
    for f in "$S"/*; do n=$(basename "$f"); p=false; [ "$(cat "$f")" = paused ] && p=true; out="$out$sep{\\"name\\":\\"$n\\",\\"paused\\":$p}"; sep=","; done
    echo "$out]"
  else
    ls "$S" | tr '\\n' ' '; echo
  fi
  exit 0
fi
verb=$2; shift 2
echo "$verb $*" >> ${dir}/calls
for n in "$@"; do
  if [ "$verb" = pause ]; then echo paused > "$S/$n"; continue; fi
  grep -qx "$n" ${dir}/untaken && { echo "unable to resume session: timed out" >&2; exit 1; }
  echo running > "$S/$n"
  grep -qx "$n" ${dir}/unreachable && { echo "unable to resume session: unable to connect to beta" >&2; exit 1; }
done
exit 0
`,
        { mode: 0o755 },
    );
    return {
        path,
        calls: async () => (await readFile(join(dir, "calls"), "utf8").catch(() => "")).split("\n").filter((line) => line !== ""),
        paused: async (name) => (await readFile(join(state, name), "utf8")).trim() === "paused",
        set: async ({ unreachable = [], untaken = [] }) => {
            await writeFile(join(dir, "unreachable"), unreachable.map((name) => `${name}\n`).join(""));
            await writeFile(join(dir, "untaken"), untaken.map((name) => `${name}\n`).join(""));
        },
    };
};

const pairingNow = async () => (await readState()).pairings.find((pairing) => pairing.sandboxId === SANDBOX);
const pairings = async () => (await readState()).pairings;
const quiet = (): undefined => undefined;
const adopted = join(baseDir, "sync-owner-pauses-adopted");

const pairResuming = async (): Promise<void> => {
    await upsertPairing({ sandboxUrl: RESUMING_URL, sandboxId: SANDBOX, mode: "sync", syncToken: "ist_x", localDir: join(tmpdir(), "folder") });
};

beforeEach(async () => {
    await rm(join(baseDir, "sync.json"), { force: true });
    await pairResuming();
    // Every case but the adoption's runs on a machine past it: a paused session nothing holds is one to resume.
    await markOwnerPausesAdopted();
});

describe("resumeSessions", () => {

    it("resumes each session in a call of its own, so one that cannot reach the sandbox leaves the other's resume alone", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE], [MAIN, STATE]);
        await mutagen.set({ unreachable: [STATE, MAIN] });
        expect(await resumeSessions(mutagen.path, [STATE, MAIN])).toBe(true);
        expect(await mutagen.calls()).toEqual([`resume ${STATE}`, `resume ${MAIN}`]);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });

    it("reads the pause back rather than trusting the exit code: a resume Mutagen never took is no resume", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE], [MAIN, STATE]);
        await mutagen.set({ untaken: [MAIN] });
        expect(await resumeSessions(mutagen.path, [MAIN, STATE])).toBe(false);
        expect(await mutagen.paused(STATE)).toBe(false);
    });
});

describe("a swap", () => {
    // The record ic keeps while it swaps the sandbox on this machine, by the slug its hostname gives it.
    const cutover = async () => await Promise.resolve([{ slug: "sandbox-82789f4106b4", phase: "cutover", at: Date.now() - 1000 }]);
    const settled = async () => await Promise.resolve([]);
    const watch = () => ({ answeredAt: new Map<string, number>(), settledFrom: new Map<string, number>() });
    // The watcher's poll of the sandbox getting an answer, as a pass records it (mirror.ts runPairingPass).
    const answer = async (seen: ReturnType<typeof watch>): Promise<void> => {
        await new Promise((done) => setTimeout(done, 2));
        seen.answeredAt.set(SANDBOX, Date.now());
    };

    // 2026-10-20: a dev-loop swap's record is gone seconds after its cutover; the hold is not, until the sandbox answers.
    it("keeps holding once ic's record of the cutover is gone, until the new version answers", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        const seen = watch();
        // An answer from before the cutover ended (the old daemon) does not count.
        seen.answeredAt.set(SANDBOX, Date.now());
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, cutover);
        await holdSessions(mutagen.path, await pairings(), quiet);
        const held = await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled);
        expect([...held]).toHaveLength(1);
        expect((await pairingNow())?.swapSince).toBeTypeOf("number");
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);

        // 2026-10-26: the next answer lets it go, with no quarter hour to sit out.
        await answer(seen);
        expect([...(await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled))]).toEqual([]);
        expect((await pairingNow())?.swapSince).toBeUndefined();
    });

    // A day-long probation record must not hold again every pass after the release.
    it("stays released through ic's probation while the new version keeps answering, and holds again when it goes silent", async () => {
        const seen = watch();
        const probation = async () => await Promise.resolve([{ slug: "sandbox-82789f4106b4", phase: "probation", at: Date.now() - 60_000 }]);
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, cutover);
        expect([...(await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, probation))]).toHaveLength(1);
        await answer(seen);
        for (let pass = 0; pass < 3; pass++) {
            expect([...(await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, probation))]).toEqual([]);
            await answer(seen);
        }
        // A poll that just failed is a blip; a minute of them is the crash loop the probation watch answers.
        const blip = new Map([[SANDBOX, { since: Date.now(), lastTried: Date.now() }]]);
        expect([...(await holdSyncDuringSwaps(await pairings(), blip, seen, quiet, probation))]).toEqual([]);
        const silent = new Map([[SANDBOX, { since: Date.now() - PROBATION_SILENCE_MS, lastTried: Date.now() }]]);
        expect([...(await holdSyncDuringSwaps(await pairings(), silent, seen, quiet, probation))]).toHaveLength(1);
        await answer(seen);
        expect([...(await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, probation))]).toEqual([]);
    });

    // fair-moth (2026-10-19): after a rebuild sync stayed paused, the log saying it had resumed.
    it("holds file sync still, and once settled resumes it pass after pass until Mutagen takes it", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        const said: string[] = [];
        const say = (line: string): void => void said.push(line);
        const seen = watch();

        await holdSyncDuringSwaps(await pairings(), new Map(), seen, say, cutover);
        expect((await pairingNow())?.swapSince).toBeTypeOf("number");
        await holdSessions(mutagen.path, await pairings(), say);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);

        await holdSyncDuringSwaps(await pairings(), new Map(), seen, say, settled);
        await answer(seen);
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, say, settled);
        expect((await pairingNow())?.swapSince).toBeUndefined();
        // Mutagen does not take the resume of the workspace session this pass: the next pass tries again.
        await mutagen.set({ untaken: [MAIN] });
        expect([...(await holdSessions(mutagen.path, await pairings(), say))]).toEqual([SANDBOX]);
        expect(said.at(-1)).toContain("did not take the resume");
        expect(await mutagen.paused(MAIN)).toBe(true);

        await mutagen.set({});
        expect([...(await holdSessions(mutagen.path, await pairings(), say))]).toEqual([]);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });

    it("resumes both sessions once the new version answered, even when Mutagen cannot connect yet", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        const seen = watch();
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, cutover);
        await holdSessions(mutagen.path, await pairings(), quiet);
        await mutagen.set({ unreachable: [MAIN, STATE] });
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled);
        await answer(seen);
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });

    // A rebuild must not flip a pause the owner made: the swap's settling lifts the swap's hold, not the owner's.
    it("never resumes what the owner paused, before it or during it", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        await setOwnerPaused(SANDBOX, 1);
        await holdSessions(mutagen.path, await pairings(), quiet);
        const seen = watch();
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, cutover);
        await holdSessions(mutagen.path, await pairings(), quiet);
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled);
        await answer(seen);
        await holdSyncDuringSwaps(await pairings(), new Map(), seen, quiet, settled);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);

        await setOwnerPaused(SANDBOX, undefined);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });
});

describe("a sandbox said to be gone", () => {
    const fate = { releaseForwards: async () => await Promise.resolve(), say: quiet };

    // Before, the pause outlived the mark while Mutagen had not taken its resume, with a marker of its own to lift it.
    it("is held while marked, and its own answer lets it go even when Mutagen takes the resume a pass late", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        await sandboxSaidGone(fate, SANDBOX, "edge", 1_000);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.paused(MAIN)).toBe(true);

        await sandboxAnswered(fate, SANDBOX);
        await mutagen.set({ untaken: [MAIN] });
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.paused(MAIN)).toBe(true);
        await mutagen.set({});
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });
});

describe("a sandbox that stops answering", () => {
    it("holds file sync still past an hour, not before, and lets it go once the clock clears", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        await setUnreachableSince(SANDBOX, Date.now() - UNREACHABLE_HOLD_MS / 2);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.paused(MAIN)).toBe(false);

        await setUnreachableSince(SANDBOX, Date.now() - UNREACHABLE_HOLD_MS);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);

        await setUnreachableSince(SANDBOX, undefined);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });
});

describe("a pass", () => {
    // The watcher's passes, five seconds apart, each with a listing of its own as mirror.ts gives it; `lists` counts how
    // often Mutagen was started for one.
    const passing = (path: string) => {
        const memory = { agreed: undefined };
        const seen = { lists: 0, answers: true };
        const pass = async (due = false): Promise<void> => {
            const listing = passListing(() => {
                seen.lists += 1;
                return seen.answers ? readAllSessions(path) : undefined;
            });
            await holdWhenMoved(path, await pairings(), quiet, memory, { due, listing });
        };
        return { seen, pass };
    };

    it("starts Mutagen while the holds stand as it last agreed only when a report is due", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        const { seen, pass } = passing(mutagen.path);
        for (let tick = 0; tick < 12; tick += 1) {
            await pass(tick % 3 === 0);
        }
        expect(seen.lists).toBe(4);
        expect(await mutagen.calls()).toEqual([]);
    });

    it("acts on a hold the moment it is kept or let go, and again every pass until Mutagen took it", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        const { seen, pass } = passing(mutagen.path);
        await pass();
        await setOwnerPaused(SANDBOX, 1);
        await pass();
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);

        await setOwnerPaused(SANDBOX, undefined);
        await mutagen.set({ untaken: [MAIN] });
        await pass();
        await pass();
        expect(await mutagen.paused(MAIN)).toBe(true);
        await mutagen.set({});
        await pass();
        expect(await mutagen.paused(MAIN)).toBe(false);
        const settled = seen.lists;
        await pass();
        expect(seen.lists).toBe(settled);
    });

    it("asks again after a listing that did not answer, and finds a pause made in Mutagen itself on the next due pass", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE], [MAIN]);
        const { seen, pass } = passing(mutagen.path);
        seen.answers = false;
        await pass();
        await pass();
        expect(seen.lists).toBe(2);
        seen.answers = true;
        await pass();
        expect(await mutagen.paused(MAIN)).toBe(false);

        await writeFile(join(mutagen.path, "..", "state", MAIN), "paused");
        await pass();
        expect(await mutagen.paused(MAIN)).toBe(true);
        await pass(true);
        expect(await mutagen.paused(MAIN)).toBe(false);
    });
});

describe("a paused session nothing holds", () => {
    // swift-cedar (2026-10-17): a reattach rewrote the pairing without the watcher's marker, and the first copy stayed
    // paused for good. With nothing to lose but a fact, nothing can be left paused without one.
    it("is resumed, once pauses from before holds were adopted", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE], [MAIN, STATE]);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });

    // A person's `sync pause` kept no record before holds: the first pass of this build takes it as theirs, once.
    it("is the owner's on the first pass of this build, and only then", async () => {
        await rm(adopted, { force: true });
        const mutagen = await statefulMutagen([MAIN, STATE], [MAIN, STATE]);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect((await pairingNow())?.ownerPausedAt).toBeTypeOf("number");
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([true, true]);
        expect(await readFile(adopted, "utf8")).not.toBe("");

        // A resume the owner asks for afterwards is theirs to make, and nothing takes it back.
        await setOwnerPaused(SANDBOX, undefined);
        await holdSessions(mutagen.path, await pairings(), quiet);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect([await mutagen.paused(MAIN), await mutagen.paused(STATE)]).toEqual([false, false]);
    });
});

// (2026-10-21) A BRING-BACK, RESTORE OR DELIVERY HOLDS ITS FOLDER STILL BY A FACT TOO. It paused Mutagen itself, and the
// watcher's next pass resumed the session no fact explained, in the middle of writing the sandbox's files into the folder.
describe("a folder a bring-back, restore or delivery writes into", () => {
    // A project folder with a sandbox of its own, beside the workspace pairing every case here starts from.
    const attach = async () => {
        const key = "sandbox-5a1b2c3d4e5f-example-com";
        const localDir = mkdtempSync(join(tmpdir(), "shop-"));
        await upsertPairing({ sandboxUrl: "https://sandbox-5a1b2c3d4e5f.example.com", sandboxId: key, mode: "sync", localDir, remoteDir: `${WORKSPACE_ROOT}/shop`, project: true });
        const pairing = (await pairings()).find((held) => held.sandboxId === key);
        return { key, session: sessionName(key), pairing: { ...pairing!, localDir } };
    };
    const transferOf = async (key: string) => (await pairings()).find((held) => held.sandboxId === key)?.transferSince;

    it("stays paused through the watcher's passes until the transfer lets go of it", async () => {
        const { key, session, pairing } = await attach();
        const mutagen = await statefulMutagen([MAIN, STATE, session]);
        const context = { pairing, stateDir: baseDir, session: mutagenSession(realProjectRunner, mutagen.path, session), recordHold: transferHold(pairing) };
        // What the transfer sees of its session while it writes, across a pass of the watcher.
        const writing = async (): Promise<boolean[]> => {
            const before = await mutagen.paused(session);
            await holdSessions(mutagen.path, await pairings(), quiet);
            return [before, await mutagen.paused(session)];
        };
        const seen = await exclusively(context, async () => await whileHeld(context, false, writing, () => "done"));
        expect(seen).toEqual([true, true]);
        expect(await transferOf(key)).toBeUndefined();
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.paused(session)).toBe(false);
    });

    // Killed between its pause and its resume, a transfer leaves its fact behind with nothing to lift it: the folder's lock
    // no longer names a live process, so the watcher lets go of it rather than holding the folder until the next command.
    it("is let go by the watcher once the transfer that held it is gone", async () => {
        const { key, session } = await attach();
        const mutagen = await statefulMutagen([MAIN, STATE, session], [session]);
        await setTransferSince(key, Date.now() - 1000);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.paused(session)).toBe(false);
        expect(await transferOf(key)).toBeUndefined();
    });
});

describe("a session that disagrees with nothing", () => {
    it("is left alone: a pass that has nothing to change runs no pause or resume", async () => {
        const mutagen = await statefulMutagen([MAIN, STATE]);
        await holdSessions(mutagen.path, await pairings(), quiet);
        expect(await mutagen.calls()).toEqual([]);
    });
});

// ---- The rules, pure: no Mutagen, no disk. ----

/* What holds a pairing's file sync still is read off its facts alone, in one order: the owner's word first. */

const NOW = 1_800_000_000_000;
const pairing = (facts: Partial<Pairing> = {}): Pairing => ({
    sandboxUrl: "https://sandbox-0123456789ab.intentic.dev",
    sandboxId: "sandbox-0123456789ab-intentic-dev",
    mode: "sync",
    localDir: "/home/ada/intentic/work",
    ...facts,
});

test("a pairing with no fact that holds it runs", () => {
    expect(syncHolds(pairing(), NOW)).toEqual([]);
    expect(syncHeld(pairing(), NOW)).toBe(false);
});

test("every fact that holds it is named, by whose word first", () => {
    const all = pairing({
        lowDisk: { since: 1, freeBytes: 1, totalBytes: 2 },
        unreachableSince: NOW - UNREACHABLE_HOLD_MS,
        swapSince: 1,
        containerAway: "trashed",
        goneSince: 1,
        ownerPausedAt: 1,
        transferSince: 1,
    });
    expect(syncHolds(all, NOW)).toEqual(["owner", "gone", "container-trashed", "swap", "unreachable", "low-disk", "transfer"]);
    expect(syncHolds(pairing({ containerAway: "missing" }), NOW)).toEqual(["container-missing"]);
});

test("an outage holds it only once it has lasted an hour", () => {
    expect(syncHolds(pairing({ unreachableSince: NOW - UNREACHABLE_HOLD_MS + 1 }), NOW)).toEqual([]);
    expect(syncHolds(pairing({ unreachableSince: NOW - UNREACHABLE_HOLD_MS }), NOW)).toEqual(["unreachable"]);
});

// Only file sync is ever held: a mirror-only pairing has none.
test("nothing holds a pairing that syncs no files", () => {
    expect(syncHolds(pairing({ mode: "mirror", ownerPausedAt: 1, swapSince: 1 }), NOW)).toEqual([]);
});


/* When a pairing's file sync is held still for a swap of its sandbox on this machine, and when it is given back. */

// ic names a sandbox with a public hostname by its first label, and one without by the id its connect token derives,
// which is the id that hostname carries: a pairing's URL is that hostname, so either spelling finds its record.
test("a pairing is known to this machine's ic by its hostname's first label, or by the id in it", () => {
    expect(pairingSlugs("https://sandbox-0123456789ab.intentic.dev")).toEqual(["sandbox-0123456789ab", "0123456789ab"]);
    // The own-Cloudflare path: the owner's own subdomain is the label and the id alike.
    expect(pairingSlugs("https://work.example.com")).toEqual(["work"]);
    // A URL that does not parse names no sandbox, so nothing is ever paused on its account.
    expect(pairingSlugs("not a url")).toEqual([]);
    expect(
        recordOf(pairing(), [
            { slug: "other", phase: "cutover" },
            { slug: "0123456789ab", phase: "probation", at: NOW },
        ]),
    ).toEqual({
        slug: "0123456789ab",
        phase: "probation",
        at: NOW,
    });
    expect(recordOf(pairing(), [{ slug: "other", phase: "cutover" }])).toBeUndefined();
});

test("sync holds through the cutover, then until an answer after the cutover was seen done, and while ic watches a silent sandbox", () => {
    const sight = (settledFrom?: number, answeredAt?: number, silentSince?: number) => ({ settledFrom, answeredAt, silentSince });
    expect(holdsSync(undefined, undefined, NOW, sight())).toBe(false);
    expect(holdsSync({ slug: "s" }, undefined, NOW, sight())).toBe(false);
    // The cutover holds whatever was answered.
    expect(holdsSync({ slug: "s", phase: "cutover", at: NOW - 1000 }, undefined, NOW, sight(NOW - 10, NOW))).toBe(true);
    const proving = { slug: "s", phase: "probation", at: NOW - 60_000 };
    expect(holdsSync(proving, undefined, NOW, sight(NOW - 10))).toBe(true);
    // An answer from before the cutover was seen done is the old version's.
    expect(holdsSync(proving, undefined, NOW, sight(NOW - 10, NOW - 20))).toBe(true);
    expect(holdsSync(proving, undefined, NOW, sight(NOW - 10, NOW - 5))).toBe(false);
    expect(holdsSync(proving, undefined, NOW, sight(NOW - 10, NOW - 5, NOW - PROBATION_SILENCE_MS))).toBe(true);
    // A phase a newer ic adds is read as probation.
    expect(holdsSync({ slug: "s", phase: "verifying", at: NOW - 60_000 }, undefined, NOW, sight(NOW - 10, NOW - 5))).toBe(false);
});

// 2026-10-20: a swap with no probation (the dev loop) leaves ic's record seconds after its cutover; the pairing's own
// start keeps the hold until the answer. Silence with no record is the outage rule's (an hour), not this one's.
test("the hold outlives ic's record of the swap until the sandbox answers", () => {
    const began = NOW - 40_000;
    expect(holdsSync(undefined, began, NOW, { settledFrom: NOW - 10 })).toBe(true);
    expect(holdsSync(undefined, began, NOW, { settledFrom: NOW - 10, answeredAt: NOW - 5 })).toBe(false);
    expect(holdsSync(undefined, began, NOW, { settledFrom: NOW - 10, answeredAt: NOW - 5, silentSince: NOW - 3_600_000 })).toBe(false);
});

// shinobi-society on rog (2026-10-30): one ports read that timed out, with ic's record of a day-old swap still standing,
// logged "being swapped" and paused file sync five times in a day. A probation sandbox reads as down only once it has
// been silent for a while, and only while its probation runs.
test("on probation, a failed poll or two is no swap, and a probation that is over holds nothing", () => {
    const settled = { settledFrom: NOW - 3_600_000, answeredAt: NOW - 6_000 };
    const proving = { slug: "s", phase: "probation", at: NOW - 3_600_000, probationUntil: NOW + 3_600_000 };
    expect(holdsSync(proving, undefined, NOW, { ...settled, silentSince: NOW - 1_000 })).toBe(false);
    expect(holdsSync(proving, undefined, NOW, { ...settled, silentSince: NOW - PROBATION_SILENCE_MS + 1 })).toBe(false);
    expect(holdsSync(proving, undefined, NOW, { ...settled, silentSince: NOW - PROBATION_SILENCE_MS })).toBe(true);
    // ic's watch could not settle it, so the record outlived its day: silence of any length is the outage rule's.
    const lapsed = { ...proving, probationUntil: NOW - 1 };
    expect(holdsSync(lapsed, undefined, NOW, { ...settled, silentSince: NOW - 10 * PROBATION_SILENCE_MS })).toBe(false);
    // The cutover itself holds whatever the clock says.
    expect(holdsSync({ ...lapsed, phase: "cutover" }, undefined, NOW, settled)).toBe(true);
});

test("the cutover is seen done once, and seen again only after another cutover", () => {
    expect(settledFromStep({ slug: "s", phase: "cutover" }, NOW - 9, NOW)).toBeUndefined();
    expect(settledFromStep(undefined, undefined, NOW)).toBe(NOW);
    expect(settledFromStep({ slug: "s", phase: "probation" }, NOW - 9, NOW)).toBe(NOW - 9);
});

test("the start a hold measures from is the cutover ic recorded, kept on the pairing once the record goes", () => {
    expect(swapBegan({ slug: "s", phase: "cutover", at: NOW - 5 }, undefined, NOW)).toBe(NOW - 5);
    expect(swapBegan(undefined, NOW - 5, NOW)).toBe(NOW - 5);
    expect(swapBegan(undefined, undefined, NOW)).toBeUndefined();
    // A record with no time begins when it is first seen, and keeps that start on later passes.
    expect(swapBegan({ slug: "s", phase: "cutover" }, undefined, NOW)).toBe(NOW);
    expect(swapBegan({ slug: "s", phase: "cutover" }, NOW - 9, NOW)).toBe(NOW - 9);
});

// The swap keeps one fact, written as it begins (and again for a later swap) and cleared once it settles; whom that
// holds, and whether a person's own pause still holds it afterwards, is `syncHolds`'s to read (above).
test("a swap's fact is written as it begins, again for a later swap, and cleared once it settles", () => {
    expect(swapStep(pairing(), true, NOW)).toBe("began");
    expect(swapStep(pairing({ swapSince: NOW }), true, NOW)).toBeUndefined();
    expect(swapStep(pairing({ swapSince: NOW - 60_000 }), true, NOW)).toBe("began");
    expect(swapStep(pairing({ swapSince: NOW }), false, NOW)).toBe("settled");
    expect(swapStep(pairing(), false, undefined)).toBeUndefined();
});

test("forwarded ports come off localhost once the sandbox has been silent ten minutes, if it holds any", () => {
    expect(shouldReleaseForwards(RELEASE_FORWARDS_MS - 1, 2)).toBe(false);
    expect(shouldReleaseForwards(RELEASE_FORWARDS_MS, 2)).toBe(true);
    expect(shouldReleaseForwards(RELEASE_FORWARDS_MS, 0)).toBe(false);
});

// (2026-10-20) THE MOVE OFF MUTAGEN'S SHARED DIRECTORY KEEPS ITS FIRST LOOK. Which sessions were paused before the move
// touched anything is written once, before the move's own pause, and every later try reads that record rather than a
// listing in which the move's pauses look like the owner's (mutagen-move.ts `moveSessions`).
describe("firstSighting", () => {
    it("keeps the first try's paused sessions for every later try, and looks afresh at a record it cannot read", async () => {
        const { firstSighting } = await import("../mutagen-move.js");
        const path = join(baseDir, "sighting.json");
        expect(await firstSighting(path, ["intentic-a-state"])).toEqual(["intentic-a-state"]);
        expect(await firstSighting(path, ["intentic-a", "intentic-a-state"])).toEqual(["intentic-a-state"]);
        expect(JSON.parse(await readFile(path, "utf8"))).toEqual(["intentic-a-state"]);
        await writeFile(path, "{ cut short");
        expect(await firstSighting(path, ["intentic-b"])).toEqual(["intentic-b"]);
    });
});
