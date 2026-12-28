import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { RunnerEditorPresence } from "@intentic/sandbox-contract/protocol/doors/runner-approvals";
import type { Caller } from "../auth/auth.js";
import type { GuardrailsService } from "../guardrails/guardrails-service.js";
import type { AwayCard } from "../conversations/actor/parked-cards.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { registerPresence } from "../system/presence.js";
import { sandboxAwayAnswers } from "../agent/away/away-answers.js";
import { awayNow } from "../agent/away/away.js";
import type { RunnerClient } from "./runner-peer.js";
import type { ParentCredentials } from "./runner-credentials.js";
import { awayEditorPresence, createParentEditorPresence, shareParentEditorPresence } from "./parent-editor-presence.js";
import type { Services } from "../composition.js";

// Parent editor presence is the single source for both planning and cards on a runner. Unknown is not away.

test("a runner fails closed before its first parent report, then reads the parent's activity and quiet time", () => {
    const parentPresence = createParentEditorPresence();
    const runnerParent = { current: unstubbed<ParentCredentials>("parent", {}) };
    const presence = awayEditorPresence({ runnerParent, parentPresence });
    expect(presence.atEditor()).toEqual(["parent presence not reported yet"]);
    expect(presence.quietMs()).toBe(0);
    const away = { whenAway: { carryOn: true, afterMinutes: 30, questions: "decide" as const } };
    expect(awayNow(away, presence.atEditor(), presence.quietMs())).toBeUndefined();

    parentPresence.update({ people: ["Owner"], quietMs: 0, at: Date.now() });
    expect(awayNow(away, presence.atEditor(), presence.quietMs())).toBeUndefined();
    parentPresence.update({ people: [], quietMs: 30 * 60_000, at: Date.now() });
    expect(awayNow(away, presence.atEditor(), presence.quietMs())).toEqual({ questions: "decide", minutes: 30 });
});

test("quiet time ages on the runner's clock, and a late older report cannot repaint it", () => {
    jest.useFakeTimers();
    try {
        jest.setSystemTime(10_000);
        const parentPresence = createParentEditorPresence();
        const presence = awayEditorPresence({ runnerParent: { current: unstubbed<ParentCredentials>("parent", {}) }, parentPresence });
        parentPresence.update({ people: [], quietMs: 1_000, at: 1_000 });
        parentPresence.update({ people: ["Late stale report"], quietMs: 0, at: 999 });
        jest.setSystemTime(14_000);
        expect(presence.atEditor()).toEqual([]);
        expect(presence.quietMs()).toBe(5_000);
    } finally {
        jest.useRealTimers();
    }
});

test("sequence numbers survive a clock rollback and an old boot cannot repaint a reset", () => {
    const parentPresence = createParentEditorPresence();
    parentPresence.update({ people: ["first"], quietMs: 0, at: 10_000, epoch: "boot-a", sequence: 1 });
    parentPresence.update({ people: ["after rollback"], quietMs: 0, at: 10, epoch: "boot-a", sequence: 2 });
    expect(parentPresence.current()?.people).toEqual(["after rollback"]);
    parentPresence.update({ people: ["delayed"], quietMs: 0, at: 20_000, epoch: "boot-a", sequence: 1 });
    parentPresence.update({ people: ["old boot"], quietMs: 0, at: 20_000, epoch: "boot-z", sequence: 0 });
    expect(parentPresence.current()?.people).toEqual(["after rollback"]);
    parentPresence.update({ people: ["new boot"], quietMs: 0, at: 5, epoch: "boot-b", sequence: 0, reset: true });
    parentPresence.update({ people: ["late old boot"], quietMs: 0, at: 30_000, epoch: "boot-a", sequence: 3 });
    expect(parentPresence.current()?.people).toEqual(["new boot"]);
});

test("away questions and plans answer from the parent's report, and wait again when the owner returns", async () => {
    const parentPresence = createParentEditorPresence();
    const answers = sandboxAwayAnswers(() => ({
        sandboxSettings: memorySettingsStore({ whenAway: { leftAt: 1 } }),
        guardrails: unstubbed<GuardrailsService>("guardrails", {
            resolve: async () => ({ rule: "allow", source: "posture" }),
            onSet: () => () => undefined,
        }),
        runnerParent: { current: unstubbed<ParentCredentials>("parent", {}) },
        parentPresence,
    }));
    const card: AwayCard = {
        questions: [
            {
                question: "Which approach?",
                header: "Approach",
                multiSelect: false,
                options: [{ label: "Recommended approach (Recommended)", description: "The agent's pick" }],
            },
        ],
    };
    // The first answer starts the settings read; no presence report still means no answer, even with leftAt set.
    expect(answers.answer("q1", card)).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(answers.answer("q1", card)).toBeUndefined();
    expect(answers.answer("p1", { plan: true })).toBeUndefined();

    parentPresence.update({ people: [], quietMs: 0, at: Date.now() });
    expect(answers.answer("q1", card)).toMatchObject({ kind: "question", night: { outcome: "picked", away: true } });
    expect(answers.answer("p1", { plan: true })).toMatchObject({ kind: "plan", approve: true, night: { outcome: "approved", away: true } });

    parentPresence.update({ people: ["Owner"], quietMs: 0, at: Date.now() });
    expect(answers.answer("q1", card)).toBeUndefined();
    expect(answers.answer("p1", { plan: true })).toBeUndefined();
});

test("the parent pushes its editor presence on connection and as a person arrives", async () => {
    const sent: RunnerEditorPresence[] = [];
    const client = unstubbed<RunnerClient>("runner", {
        editorPresence: async (presence) => {
            sent.push(presence);
            return { ok: true };
        },
    });
    let connected: (() => void) | undefined;
    const runnerHub = unstubbed<Services["runnerHub"]>("runnerHub", {
        client: () => client,
        connected: () => ["r1"],
        watch: (listener) => {
            connected = () => listener({ kind: "connected", id: "r1", replaced: false });
            return () => undefined;
        },
    });
    const stop = shareParentEditorPresence({ runnerHub });
    const caller: Caller = { email: "owner@acme.dev", name: "Owner", tier: "owner" };
    const leave = registerPresence("parent-presence-test", caller);
    try {
        await waitFor(() => expect(sent.some((presence) => presence.people.includes("Owner"))).toBe(true), SETTLES);
        const before = sent.length;
        connected?.();
        await waitFor(() => expect(sent.length).toBeGreaterThan(before), SETTLES);
    } finally {
        leave();
        stop();
    }
});
