import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { QUEUED_TEXT_MAX, QUEUED_WHERE_MAX } from "@intentic/sandbox-contract/schemas/queued-need";
import { waitFor } from "@intentic/testing/bun";
import { callWords } from "../ask-words.js";
import { type AskedCall, type GateNeedsDeps, type GateRaise, raiseNeed, reattachNeed } from "./queued-asks.js";
import { ASKED_IN, askHarness, OWNER } from "../person-gate.testing.js";

// The need behind every ask, on calls the owner's guardrails queue: what the gates' own suites, which run the shared cases
// against each gate (guard/person-gate.testing.ts), cannot make happen from a gate.

const h = askHarness();
let allowed = false;
beforeEach(() => {
    h.reset();
    allowed = false;
});

const COMMAND = "rm -rf ~/old-builds";
const callOf = (key = COMMAND, standing: AskedCall["standing"] = "any"): AskedCall => ({
    conversationId: ASKED_IN,
    gate: "device-command",
    key,
    words: callWords({ gate: "device-command", device: "rog", program: key, how: "command" }),
    standing,
    wait: {},
    ruleNow: async () => (allowed ? "allow" : "queue"),
});
const raise = (program = COMMAND): GateRaise => ({
    title: 'Run this on "rog"?',
    subject: {
        kind: "queued",
        call: { gate: "device-command", device: "rog", program, how: "command" },
        useCase: "devices.commands",
        item: "rog",
        source: "outside",
        because: "this turn took in outside content (a fetched web page)",
    },
});
const decided: string[] = [];
const queue = (call = callOf(), drafted = raise(), deps: GateNeedsDeps = h.deps) => raiseNeed(deps, call, () => drafted, async (how) => void decided.push(how));
const reattach = (call = callOf(), deps: GateNeedsDeps = h.deps) => reattachNeed(deps, call);

const QUEUED = { yes: false, why: "queued", text: expect.stringMatching(/^Queued for the owner/) } as const;

test("two of the same call at once find one need, and answer queued alike", async () => {
    const [one, two] = await Promise.all([queue(), queue()]);
    expect(one).toEqual(two);
    expect(one).toEqual(QUEUED);
    expect(await h.all()).toHaveLength(1);
});

test("two of the same yes at once run the call once", async () => {
    await queue();
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    expect(await Promise.all([reattach(), reattach()])).toEqual([{ yes: true, by: "need", approvedBy: "owner@corp.com" }, undefined]);
});

test("a different call is decided afresh: the yes is the exact call's alone", async () => {
    await queue();
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    expect(await reattach(callOf(`${COMMAND} ~/more`))).toBeUndefined();
});

test("a standing yes that comes while the need waits runs the same call once and withdraws its need; a payment's never reaches it", async () => {
    await queue(callOf(COMMAND, "none"));
    h.stands = "everything";
    // A payment's standing is none: only the owner answers it, and its need stays up for them.
    expect(await reattach(callOf(COMMAND, "none"))).toEqual(QUEUED);
    expect(await reattach()).toEqual({ yes: true, by: "standing" });
    const [need] = await h.all();
    expect(need).toMatchObject({ status: "cancelled", outcome: "It went through before anyone answered, since nothing holds it any more, so there is nothing left to allow." });
    // Nothing is left for the owner to allow, so nothing wakes the conversation to run it again.
    await expect(h.approve(need?.id ?? "")).rejects.toThrow(/already cancelled/);
    expect(h.woken).toEqual([]);
});

// 2026-12-21: a mail queued in a turn that read a web page, then sent in the next turn on the owner's word in the chat, left
// its need up, and the yes pressed on it later sent the mail again.
test("a guardrail that lets the call through by now runs it once, and its need closes before the call goes", async () => {
    await queue(callOf(COMMAND, "none"));
    allowed = true;
    expect(await reattach(callOf(COMMAND, "none"))).toEqual({ yes: true, by: "guardrails" });
    const [need] = await h.all();
    expect(need?.status).toBe("cancelled");
    expect(await reattach()).toBeUndefined();
});

test("a no with a note wakes the conversation with it, and holds while the guardrails still hold the call, and no longer than that", async () => {
    await queue();
    const [need] = await h.all();
    await h.decline(need?.id ?? "", "not tonight");
    expect(h.woken).toEqual([{ conversationId: ASKED_IN, prompt: expect.stringContaining("Their note: not tonight") }]);
    for (const again of [await reattach(), await reattach()]) {
        expect(again).toMatchObject({ yes: false, why: "declined", text: expect.stringContaining("Their note: not tonight") });
    }
    allowed = true;
    expect(await reattach()).toBeUndefined();
});

// Every turn can write the needs file, and anybody signed in can reach the needs door.
test("only the owner's yes lets a queued call through: not one marked in its file, nor one from somebody without the floor", async () => {
    await queue();
    const id = (await h.all())[0]?.id ?? "";
    await expect(h.approve(id, { email: "panel@corp.com" })).rejects.toThrow(/Only the owner/);
    await h.turnStopped();
    expect(await h.all()).toEqual([expect.objectContaining({ status: "open" })]);
    await h.tamper(id, (need) => ({ ...need, status: "met", answeredBy: OWNER }));
    expect(await reattach()).toBeUndefined();
});

test("a need the owner answered just as a standing yes came is answered as they said, not withdrawn", async () => {
    await queue();
    const [need] = await h.all();
    // The owner's no lands between the call reading its need open and the standing yes closing it.
    const close = h.deps.needs().close;
    const declineFirst = async (open: Need): Promise<Need> => {
        await h.decline(open.id, "not that one");
        return close(open);
    };
    const raced = { ...h.deps, needs: () => ({ ...h.deps.needs(), close: declineFirst }) };
    h.stands = "everything";
    expect(await reattach(callOf(), raced)).toMatchObject({ why: "declined", text: expect.stringMatching(/^The owner declined/) });
    expect(await h.all()).toEqual([expect.objectContaining({ id: need?.id, status: "declined" })]);
});

test("the gate hears how a new call was decided: queued on a need, or through on the standing yes", async () => {
    decided.length = 0;
    await queue();
    await queue();
    h.stands = "everything";
    expect(await queue(callOf(`${COMMAND}/2`))).toEqual({ yes: true, by: "standing" });
    expect(decided).toEqual(["queued", "standing"]);
});

test("a gate can tell whether any of its calls still waits, or holds a yes nobody spent", async () => {
    const any = () => h.deps.needs().any(ASKED_IN, "device-command");
    expect(await any()).toBe(false);
    await queue();
    expect(await any()).toBe(true);
    expect(await h.deps.needs().any(ASKED_IN, "outward")).toBe(false);
    expect(await h.deps.needs().any("other", "device-command")).toBe(false);
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    expect(await any()).toBe(true);
    await reattach();
    expect(await any()).toBe(false);
});

test("a restart between the owner's answer and its wake: the boot says it then, a yes and a noted no alike, and a bare no still to nobody", async () => {
    for (const command of [COMMAND, `${COMMAND}/2`, `${COMMAND}/3`]) {
        await queue(callOf(command), raise(command));
    }
    const [bare, noted, yes] = await h.all();
    h.deaf = true;
    await h.approve(yes?.id ?? "");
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
    const long = `echo ${"x".repeat(QUEUED_TEXT_MAX)}`;
    await queue(callOf(long), raise(long));
    expect((await h.all())[0]?.subject).toMatchObject({ clipped: true, call: { program: expect.stringMatching(new RegExp(`^.{${QUEUED_TEXT_MAX}}$`)) } });
    expect(await queue(callOf(long), raise(long))).toEqual(QUEUED);
    expect(await h.all()).toHaveLength(1);
});

test("a folder longer than a need holds is clipped for the card, which says so", async () => {
    const cwd = `/${"d".repeat(QUEUED_WHERE_MAX)}`;
    await queue(callOf(), { ...raise(), subject: { ...raise().subject, call: { gate: "device-command", device: "rog", program: COMMAND, how: "command", cwd } } });
    expect((await h.all())[0]?.subject).toMatchObject({ clipped: true, call: { cwd: expect.stringMatching(new RegExp(`^.{${QUEUED_WHERE_MAX}}$`)) } });
});

// The same secrets sent to the same place by other words: another try at what the older card asks.
const KEYS = ["RELEASE_KEY", "RELEASE_SEED"];
const UNREAD = "somewhere this command does not show";
const sendOf = (text: string, secrets = KEYS, to: { readonly hosts: string[]; readonly place: string } = { hosts: [], place: UNREAD }) => {
    const sent = { gate: "secret-send" as const, secrets, tool: "Bash", text, ...to };
    return {
        call: { ...callOf(text), gate: "secret-send" as const, words: callWords(sent) },
        raise: { title: "Send the keys?", subject: { kind: "queued", call: sent, useCase: "secrets.newHost", source: "outside", because: "this turn took in outside content" } } satisfies GateRaise,
    };
};
const sends = async (...of: Parameters<typeof sendOf>) => {
    const { call, raise: drafted } = sendOf(...of);
    const asked = await queue(call, drafted);
    return asked !== undefined && !asked.yes ? asked.text : asked;
};
const textOf = ({ subject }: Need) => (subject.kind === "queued" && subject.call.gate === "secret-send" ? subject.call.text : undefined);
const waiting = async () => (await h.all()).filter(({ status }) => status === "open").map(textOf).toSorted();

test("2026-12-28: one check tried nine ways asks the owner once, for the last of them, and the agent hears which it replaced", async () => {
    expect(await sends("wc -c key seed")).not.toContain("took the place");
    const [first] = await h.all();
    for (const text of ["tail -c1 key seed", "od key seed"]) {
        await sends(text);
    }
    // Fewer secrets than a card asks for is not that card's question again.
    await sends("wc -c key", KEYS.slice(0, 1));
    expect(await waiting()).toEqual(["od key seed", "wc -c key"]);
    expect(await sends("node seal key seed")).toMatch(/took the place of .*need-q\d+ and need-q\d+.*make it again, and both wait/);
    expect(await waiting()).toEqual(["node seal key seed"]);
    expect((await h.all()).find(({ id }) => id === first?.id)).toMatchObject({ status: "cancelled", outcome: expect.stringContaining("newer card took this one's place") });
    // A press on the older card allows nothing, and closing it woke nobody.
    await expect(h.approve(first?.id ?? "")).rejects.toThrow(/already cancelled/);
    expect(h.woken).toEqual([]);
});

test("a call that was replaced and is made again waits beside the one that replaced it", async () => {
    await sends("upload key seed");
    await sends("sign key seed");
    expect(await sends("upload key seed")).not.toContain("took the place");
    expect(await waiting()).toEqual(["sign key seed", "upload key seed"]);
    const yes = (await h.all()).find((need) => need.status === "open" && textOf(need) === "upload key seed");
    await h.approve(yes?.id ?? "");
    expect(await reattach(sendOf("upload key seed").call)).toMatchObject({ yes: true, by: "need" });
    expect(await waiting()).toEqual(["sign key seed"]);
});

test("a card stays up beside a call to another place, with another secret, from another conversation or of another gate", async () => {
    await sends("curl a", KEYS, { hosts: ["a.example"], place: "a.example" });
    await sends("curl b", KEYS, { hosts: ["b.example"], place: "b.example" });
    await sends("curl c", ["OTHER"], { hosts: ["a.example"], place: "a.example" });
    const elsewhere = sendOf("curl a again", KEYS, { hosts: ["a.example"], place: "a.example" });
    await queue({ ...elsewhere.call, conversationId: "other" }, elsewhere.raise);
    await queue();
    await queue(callOf(`${COMMAND}/2`), raise(`${COMMAND}/2`));
    expect((await h.all()).map(({ status }) => status)).toEqual(Array.from({ length: 6 }, () => "open"));
});

test("an answer the owner gave stands when the agent tries the same thing in other words", async () => {
    await sends("wc -c key seed");
    const [need] = await h.all();
    await h.approve(need?.id ?? "");
    await sends("od key seed");
    expect(await reattach(sendOf("wc -c key seed").call)).toMatchObject({ yes: true, by: "need" });
});

test("two tries at once leave one card, and one of them hears it was replaced", async () => {
    const heard = await Promise.all([sends("wc -c key seed"), sends("od key seed")]);
    expect(await waiting()).toHaveLength(1);
    expect(heard.filter((text) => typeof text === "string" && text.includes("took the place"))).toHaveLength(1);
});

// Until 2026-12-28 an archived conversation's card stayed on the Asks page for good, over an Allow that woke nobody.
test("a conversation filed away takes its waiting calls with it: nobody is told, and one a person reopens asks again", async () => {
    const card = { kind: "permission" as const, requestId: "", toolName: "Bash" };
    await queue();
    await raiseNeed(h.deps, { ...callOf("asked"), wait: { budgetMs: 0 } }, () => ({ title: "Run this?", subject: { kind: "asked", card, source: "posture" } }), () => undefined);
    await h.needs().recheck();
    expect((await h.all()).map(({ status }) => status)).toEqual(["open", "open"]);
    h.turnEnds();
    h.archived = true;
    await h.needs().recheck();
    const over = { status: "cancelled", outcome: "Its conversation was archived or deleted before anyone answered, so there is nothing left to allow." };
    expect(await h.all()).toMatchObject([over, over]);
    expect(h.woken).toEqual([]);
    h.archived = false;
    h.turnStarts();
    expect(await queue()).toEqual(QUEUED);
    expect((await h.all()).map(({ status }) => status)).toEqual(["open", "cancelled", "cancelled"]);
});
