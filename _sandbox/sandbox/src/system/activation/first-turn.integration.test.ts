import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { registerPresence } from "../presence.js";
import { firstMessageRecorder, firstTurnCounts, firstTurnDocument, firstTurnRecorder, readFirstSteps, watchFirstModel } from "./first-turn.js";

// The first turn a person started that finished without failing, recorded once on the history volume for the platform's
// funnel (first-turn.ts). Real files in a temp history root.

type Settled = DomainEventMap["run.settled"];

const PERSON = { kind: "person", email: "ada@example.com" } as const;

// A run that settled well, spoken by a person, in their own words; each case changes one thing.
const settled = (change: Partial<Settled> = {}): Settled => ({
    conversationId: "c1",
    run: "r1",
    actor: PERSON.email,
    speaker: PERSON,
    failure: undefined,
    closing: "Done.",
    ...change,
});

const historyRoot = (): string => mkdtempSync(join(tmpdir(), "first-turn-"));
const logger = () => ({ info: jest.fn(), warn: jest.fn() });

describe("which settled runs count as a person's first turn", () => {
    // A re-run the sandbox sent after a failure settles with the person who asked as its speaker, so it reads the same.
    it("counts a person's own words that finished", () => {
        expect(firstTurnCounts(settled())).toBe(true);
    });

    it("counts no program, automation, carry-on, child or peer", () => {
        expect(firstTurnCounts(settled({ speaker: { kind: "program", token: "ci" }, actor: "token:ci" }))).toBe(false);
        expect(firstTurnCounts(settled({ speaker: { kind: "sandbox", source: "automation:a1" }, actor: undefined }))).toBe(false);
        expect(firstTurnCounts(settled({ speaker: { kind: "sandbox", source: "turn-cap" }, actor: undefined }))).toBe(false);
        expect(firstTurnCounts(settled({ speaker: { kind: "agent", conversationId: "parent" }, actor: "agent:parent" }))).toBe(false);
        // A run the daemon started itself names nobody.
        expect(firstTurnCounts(settled({ speaker: undefined, actor: undefined }))).toBe(false);
    });

    it("counts no words the app composed under the person's name, nor a run that failed or was stopped", () => {
        expect(firstTurnCounts(settled({ errand: "land-conflict" }))).toBe(false);
        expect(firstTurnCounts(settled({ failure: "the provider refused" }))).toBe(false);
        expect(firstTurnCounts(settled({ failure: "spent", rerun: { at: 1_764_150_000 } }))).toBe(false);
        expect(firstTurnCounts(settled({ stopped: true }))).toBe(false);
    });
});

describe("the first-turn recorder", () => {
    it("records the first run that counts once, tells the announcer once, and never moves it", async () => {
        const root = historyRoot();
        const recorded = jest.fn();
        let now = 1_764_150_000_000;
        const note = firstTurnRecorder({ historyRoot: root, logger: logger(), recorded, now: () => now });

        await note(settled({ speaker: { kind: "sandbox" }, actor: undefined }));
        await note(settled({ failure: "boom" }));
        expect((await readFirstSteps(root)).at).toBeUndefined();
        expect(recorded).not.toHaveBeenCalled();

        await note(settled());
        now += 60_000;
        await note(settled({ conversationId: "c2" }));
        expect(JSON.parse(readFileSync(join(root, firstTurnDocument.path), "utf8"))).toEqual({ at: 1_764_150_000_000 });
        expect((await readFirstSteps(root)).at).toBe(1_764_150_000_000);
        expect(recorded).toHaveBeenCalledTimes(1);
    });

    it("keeps what an earlier life recorded: a recorder after a restart neither writes nor tells", async () => {
        const root = historyRoot();
        writeFileSync(join(root, firstTurnDocument.path), JSON.stringify({ at: 1_700_000_000_000 }));
        const recorded = jest.fn();
        const note = firstTurnRecorder({ historyRoot: root, logger: logger(), recorded, now: () => 1_764_150_000_000 });
        await note(settled());
        expect((await readFirstSteps(root)).at).toBe(1_700_000_000_000);
        expect(recorded).not.toHaveBeenCalled();
    });

});

describe("the steps before it", () => {
    type Started = DomainEventMap["run.started"];
    const started = (change: Partial<Started> = {}): Started => ({ conversationId: "c1", speaker: PERSON, prompt: "hello", resume: undefined, errand: undefined, ...change });

    it("records a person's first message whatever becomes of it, beside the turn that finished", async () => {
        const root = historyRoot();
        const recorded = jest.fn();
        let now = 1_000;
        const deps = { historyRoot: root, logger: logger(), recorded, now: () => now };
        const message = firstMessageRecorder(deps);
        await message(started({ speaker: { kind: "sandbox", source: "automation:a1" } }));
        await message(started({ errand: "land-conflict" }));
        await message(started({ resume: "restart" }));
        expect(await readFirstSteps(root)).toEqual({});
        await message(started());
        now = 2_000;
        await message(started());
        await firstTurnRecorder(deps)(settled());
        expect(await readFirstSteps(root)).toEqual({ messageAt: 1_000, at: 2_000 });
        expect(recorded).toHaveBeenCalledTimes(2);
    });

    it("asks for a connected model only with the editor open, and never again once one is", async () => {
        jest.useFakeTimers();
        const root = historyRoot();
        const state = { connected: false };
        const connected = jest.fn(async () => state.connected);
        const recorded = jest.fn();
        const stop = watchFirstModel({ historyRoot: root, logger: logger(), recorded, connected });
        await advanceTimersByTimeAsync(3 * 60_000);
        expect(connected).not.toHaveBeenCalled();
        const leave = registerPresence("first-steps", { email: PERSON.email, tier: "owner" });
        await advanceTimersByTimeAsync(60_000);
        expect(connected).toHaveBeenCalledTimes(2);
        leave();
        await advanceTimersByTimeAsync(3 * 60_000);
        expect(connected).toHaveBeenCalledTimes(2);
        expect(recorded).not.toHaveBeenCalled();
        state.connected = true;
        const leaveAgain = registerPresence("first-steps", { email: PERSON.email, tier: "owner" });
        jest.useRealTimers();
        while (recorded.mock.calls.length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect((await readFirstSteps(root)).modelAt).toEqual(expect.any(Number));
        leaveAgain();
        stop();
    });
});
