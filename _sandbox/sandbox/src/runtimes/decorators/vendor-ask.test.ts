import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import type { CommandGuard, CommandWhere } from "../../guard/command-guard.js";
import { answerVendorAsk, askCwdOf, askProgramOf, CONSULT_FAILED, type VendorAsk, VendorToolInputSchema, yielding } from "./vendor-ask.js";

// The one answer every vendor CLI's permission ask gets, whatever wire it came over. The gate is a stub: what is under
// test is when the rulebook is consulted and what the answer may promise, not the rulebook.

const ASK: VendorAsk = { tool: "Bash", program: "git push origin main", cwd: "/srv/repo/sub", canRefuse: true };

// A gate that enforces and answers every consult with `verdict`, recording where each consulted command runs.
const recording = (verdict: { allow: true } | { allow: false; reason: string }) => {
    const where: (CommandWhere | undefined)[] = [];
    const gate = unstubbed<CommandGuard>("gate", {
        enforcing: true,
        async *consult (_program, _subject, at) {
            where.push(at);
            yield* [];
            return verdict;
        },
    });
    return { gate, where };
};

test("the command is read from the first of command, cmd, script, code and input, then the fallback when not blank", () => {
    const read = (raw: unknown, fallback?: string | null): string | undefined => askProgramOf(VendorToolInputSchema.parse(raw), fallback);
    expect(read({ command: "  ", cmd: 42, script: "make deploy", input: "make test" })).toBe("make deploy");
    expect(read({ code: "rm -rf /" }, "Run code")).toBe("rm -rf /");
    expect(read({}, 'Run "ls"')).toBe('Run "ls"');
    expect(read({}, "   ")).toBeUndefined();
    expect(read({}, null)).toBeUndefined();
});

test("a hostile input shape reads as naming nothing rather than throwing", () => {
    for (const raw of [null, undefined, 42, "a string", [], { command: 7 }, { command: "" }]) {
        const input = VendorToolInputSchema.parse(raw);
        expect(askProgramOf(input)).toBeUndefined();
        expect(askCwdOf(input)).toBeUndefined();
    }
});

test("the directory is the one the input names, read against the base when relative, else the base", () => {
    const where = (raw: unknown, base?: string): string | undefined => askCwdOf(VendorToolInputSchema.parse(raw), base);
    expect(where({ cwd: "/srv/repo/video" }, "/srv/repo")).toBe("/srv/repo/video");
    expect(where({ workdir: "video" }, "/srv/repo")).toBe("/srv/repo/video");
    expect(where({ dir_path: "/elsewhere" })).toBe("/elsewhere");
    expect(where({}, "/srv/repo")).toBe("/srv/repo");
    // Relative to nothing known here: left as it is for the gate, which reads it against the turn's own.
    expect(where({ directory: "video" })).toBe("video");
});

test("a lasting yes is given only where no rule is watching; an enforcing gate answers for this call alone, told where it runs", async () => {
    const push = () => {};
    const lasting = { allow: true, lasting: true, asked: false } as const;
    expect(await answerVendorAsk(undefined, ASK)).toEqual(lasting);
    expect(await answerVendorAsk({ gate: unstubbed<CommandGuard>("gate", { enforcing: false }), push }, ASK)).toEqual(lasting);
    // Even for an ask it is not consulted on.
    const { gate, where } = recording({ allow: true });
    const once = { ...lasting, lasting: false };
    expect(await answerVendorAsk({ gate, push }, { ...ASK, program: undefined })).toEqual(once);
    expect(await answerVendorAsk({ gate, push }, { ...ASK, canRefuse: false })).toEqual(once);
    expect(where).toEqual([]);
    expect(await answerVendorAsk({ gate, push }, ASK)).toEqual(once);
    expect(where).toEqual([{ cwd: "/srv/repo/sub" }]);
    const refusing = recording({ allow: false, reason: "Discards commits the remote has." });
    expect(await answerVendorAsk({ gate: refusing.gate, push }, ASK)).toEqual({ allow: false, reason: "Discards commits the remote has." });
});

test("a call the rulebook put to a person on its own card is said to have been, so nobody asks them again", async () => {
    const gate = unstubbed<CommandGuard>("gate", {
        enforcing: true,
        async *consult() {
            yield { kind: "permission", requestId: "p-1", toolName: "Bash" };
            return { allow: true };
        },
    });
    const pushed: AgentEvent[] = [];
    expect(await answerVendorAsk({ gate, push: (event) => void pushed.push(event) }, ASK)).toEqual({ allow: true, lasting: false, asked: true });
    expect(pushed).toHaveLength(1);
});

test("an ask inside a loop that yields has its frames out while it waits, and its answer or failure at the end", async () => {
    const answer = Promise.withResolvers<string>();
    const asked = yielding(async (push) => {
        push({ kind: "delta", text: "one" });
        const said = await answer.promise;
        push({ kind: "delta", text: "two" });
        return said;
    });
    expect(await asked.next()).toEqual({ done: false, value: { kind: "delta", text: "one" } });
    answer.resolve("yes");
    expect(await asked.next()).toEqual({ done: false, value: { kind: "delta", text: "two" } });
    expect(await asked.next()).toEqual({ done: true, value: "yes" });
    await expect(yielding(() => Promise.reject(new Error("the card store is gone"))).next()).rejects.toThrow("the card store is gone");
});

test("a check that throws is a refusal, never an allow, and the hold is released either way", async () => {
    const holds: string[] = [];
    const broken = unstubbed<CommandGuard>("gate", {
        enforcing: true,
        consult: () => {
            throw new Error("the card store is gone");
        },
    });
    const hold = (): (() => void) => {
        holds.push("held");
        return () => void holds.push("released");
    };
    expect(await answerVendorAsk({ gate: broken, push: () => {}, hold }, ASK)).toEqual({ allow: false, reason: CONSULT_FAILED });
    expect(holds).toEqual(["held", "released"]);
});
