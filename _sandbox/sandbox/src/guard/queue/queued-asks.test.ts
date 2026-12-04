import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_TEXT_MAX, QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import { waitFor } from "@intentic/testing/bun";
import { createQueuedAsks, type QueuedCall, type QueuedRaise } from "./queued-asks.js";
import { queuedNeedsHarness } from "./queued-needs.testing.js";
import { callWords, queuedWake, queuedWords } from "./queued-words.js";

// The queue every gate shares, over real needs: a call the owner's guardrails queue answers at once, and what waits for
// the owner is a need. The gates' own suites run the same cases against each gate (queued-needs.testing.ts).

const h = queuedNeedsHarness();
beforeEach(() => h.reset());

const COMMAND = "rm -rf ~/old-builds";
const callOf = (key = COMMAND): QueuedCall<string> => ({
    conversationId: "c",
    gate: "device-command",
    key,
    standing: "any",
    refuse: (text, why) => `${why}: ${text}`,
    go: (yes) => (yes.by === "owner" ? `ran on ${yes.answeredBy ?? "nobody"}'s yes` : "ran on the standing yes"),
});
const raise = (program = COMMAND): QueuedRaise => ({
    title: 'Run this on "rog"?',
    subject: {
        call: { gate: "device-command", device: "rog", program, how: "command" },
        useCase: "devices.commands",
        item: "rog",
        source: "outside",
        because: "this turn took in outside content (a fetched web page)",
    },
});

test("two of the same call at once find one need, and answer queued alike", async () => {
    const asks = createQueuedAsks(h.queue);
    const [one, two] = await Promise.all([asks.queue(callOf(), () => raise()), asks.queue(callOf(), () => raise())]);
    expect(one).toBe(two);
    expect(one).toMatch(/^queued: Queued for the owner/);
    expect(await h.all()).toHaveLength(1);
});

test("two of the same yes at once run the call once", async () => {
    const asks = createQueuedAsks(h.queue);
    await asks.queue(callOf(), () => raise());
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    const answers = await Promise.all([asks.reattach(callOf()), asks.reattach(callOf())]);
    expect(answers.map((stands) => stands?.answer)).toEqual(["ran on owner@corp.com's yes", undefined]);
});

test("a different call is decided afresh: the yes is the exact call's alone", async () => {
    const asks = createQueuedAsks(h.queue);
    await asks.queue(callOf(), () => raise());
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    expect(await asks.reattach(callOf(`${COMMAND} ~/more`))).toBeUndefined();
});

test("a standing yes that comes while the need waits runs the same call once and withdraws its need; a payment's never reaches it", async () => {
    const asks = createQueuedAsks(h.queue);
    await asks.queue({ ...callOf(), standing: "none" }, () => raise());
    h.standing = true;
    // A payment's standing is none: only the owner answers it, and its need stays up for them.
    expect(await asks.reattach({ ...callOf(), standing: "none" })).toMatchObject({ answer: expect.stringMatching(/^queued: /) });
    expect(await asks.reattach(callOf())).toEqual({ answer: "ran on the standing yes" });
    const [need] = await h.all();
    expect(need).toMatchObject({ status: "cancelled", outcome: "It went through on this conversation's standing yes before anyone answered, so there is nothing left to allow." });
    // Nothing is left for the owner to allow, so nothing wakes the conversation to run it again.
    await expect(h.approve(need?.id ?? "")).rejects.toThrow(/already cancelled/);
    expect(h.woken).toEqual([]);
});

test("a need the owner answered just as a standing yes came is answered as they said, not withdrawn", async () => {
    const asks = createQueuedAsks(h.queue);
    await asks.queue(callOf(), () => raise());
    const [need] = await h.all();
    // The owner's no lands between the call reading its need open and the standing yes closing it.
    const close = h.queue.needs().close;
    const declineFirst = async (open: Need): Promise<Need> => {
        await h.decline(open.id, "not that one");
        return close(open);
    };
    const raced = { ...h.queue, needs: () => ({ ...h.queue.needs(), close: declineFirst }) };
    h.standing = true;
    expect(await createQueuedAsks(raced).reattach(callOf())).toMatchObject({ answer: expect.stringMatching(/^declined: The owner declined/) });
    expect(await h.all()).toEqual([expect.objectContaining({ id: need?.id, status: "declined" })]);
});

test("a restart between the owner's answer and its wake: the boot says it then, a yes and a noted no alike, and a bare no still to nobody", async () => {
    const asks = createQueuedAsks(h.queue);
    for (const command of [COMMAND, `${COMMAND}/2`, `${COMMAND}/3`]) {
        await asks.queue(callOf(command), () => raise(command));
    }
    const [bare, noted, allowed] = await h.all();
    h.deaf = true;
    await h.approve(allowed?.id ?? "");
    await h.decline(noted?.id ?? "", "use the staging box");
    await h.decline(bare?.id ?? "");
    expect(h.woken).toEqual([]);
    h.deaf = false;
    const stop = h.boot();
    try {
        await waitFor(() => expect(h.woken).toHaveLength(2));
        expect(h.woken.map((wake) => wake.prompt)).toEqual(
            expect.arrayContaining([expect.stringContaining("The owner allowed running this"), expect.stringContaining("Their note: use the staging box")]),
        );
        // Told once: a second boot says nothing again.
        stop();
        h.boot()();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(h.woken).toHaveLength(2);
    } finally {
        stop();
    }
});

test("a call longer than a need holds is clipped for the card, and still found again by its whole text", async () => {
    const asks = createQueuedAsks(h.queue);
    const long = `echo ${"x".repeat(QUEUED_TEXT_MAX)}`;
    await asks.queue(callOf(long), () => raise(long));
    const [need] = await h.all();
    expect(need?.subject).toMatchObject({ kind: "queued", clipped: true });
    expect(need?.subject.kind === "queued" && need.subject.call.gate === "device-command" ? need.subject.call.program.length : 0).toBe(QUEUED_TEXT_MAX);
    expect(await asks.queue(callOf(long), () => raise(long))).toMatch(/^queued: /);
    expect(await h.all()).toHaveLength(1);
});

test("a folder longer than a need holds is clipped for the card, which says so", async () => {
    const asks = createQueuedAsks(h.queue);
    const deep = `/${"d".repeat(QUEUED_WHERE_MAX)}`;
    await asks.queue(callOf(), () => ({ ...raise(), subject: { ...raise().subject, call: { gate: "device-command", device: "rog", program: COMMAND, how: "command", cwd: deep } } }));
    const [need] = await h.all();
    expect(need?.subject).toMatchObject({ kind: "queued", clipped: true });
    expect(need?.subject.kind === "queued" && need.subject.call.gate === "device-command" ? need.subject.call.cwd?.length : 0).toBe(QUEUED_WHERE_MAX);
});

test("the yes's wake names the folder and environment beside the command, so the same call can be made again", () => {
    const words = callWords({ gate: "device-command", device: "rog", program: COMMAND, how: "command", admin: true, cwd: "C:\\Users\\me", in: "windows" });
    expect(words.again).toBe(
        'Run it now with exactly the same call: the same tool, the same command and the same arguments, admin: true, cwd: "C:\\Users\\me" and in: "windows" included.',
    );
});

test("words the agent reads: queued as a need, nothing ran, not to retry or go around it, and that the turn may end", () => {
    const words = callWords({ gate: "device-command", device: "rog", program: COMMAND, how: "command" });
    expect(queuedWords("this turn took in outside content (a fetched web page)", words, "need-q1")).toBe(
        'Queued for the owner: this turn took in outside content (a fetched web page), so running this on "rog" waits for their yes. ' +
            "It has not run yet. It waits for them as a need (need-q1) with no time limit, and this turn may end while it does: if they " +
            "allow it, this conversation is woken to make this exact call again, and it goes through then, once. Do not retry it now, and do not " +
            "run a different command to do the same thing. Nothing is broken and nothing refused it, so do not report it as refused or " +
            "blocked: carry on with the rest of your work or end your turn, and say in your summary what waits for the owner. Only the owner " +
            "changes what their guardrails queue, on Sandbox ▸ Guardrails; `guardrails` prints them.",
    );
    expect(queuedWake(words, { decision: "approved" })).toBe(
        'The owner allowed running this on "rog", which the owner\'s guardrails had queued for them. It has not run yet:\n\n' +
            "```\nrm -rf ~/old-builds\n```\n\n" +
            "Run it now with exactly the same call: the same tool, the same command and the same arguments. The yes is kept for that " +
            "exact call and used once; anything different is decided afresh.\n\nThen continue the task.",
    );
    expect(queuedWake(words, { decision: "declined", note: undefined })).toBeUndefined();
});
