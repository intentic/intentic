import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { unstubbed } from "@intentic/testing";
import type { CommandGuard, CommandWhere } from "../../guard/command-guard.js";
import { callAskOf, decidePermission } from "./acp-permissions.js";

// Which of the agent's own options answers its ask. How the rulebook is consulted is every vendor ask's
// (decorators/vendor-ask.test.ts), and what it decides its own (guard).

const ONCE = { optionId: "once", kind: "allow_once" } as const;
const ALWAYS = { optionId: "always", kind: "allow_always" } as const;
const NO = { optionId: "no", kind: "reject_once" } as const;
type Option = typeof ONCE | typeof ALWAYS | typeof NO;

type Kind = RequestPermissionRequest["toolCall"]["kind"];

const request = (kind: Kind, options: readonly Option[], toolCall: Partial<RequestPermissionRequest["toolCall"]> = {}): RequestPermissionRequest => ({
    sessionId: "s1",
    toolCall: { toolCallId: "t1", kind: kind ?? null, ...toolCall },
    options: options.map((option) => ({ ...option, name: option.optionId })),
});

const picked = async (...ask: Parameters<typeof decidePermission>): Promise<string> => {
    const { outcome } = await decidePermission(...ask);
    return outcome.outcome === "selected" ? outcome.optionId : outcome.outcome;
};

test.each([
    ["with no rulebook, the lasting yes", "execute", "execute", [ONCE, ALWAYS, NO], "always"],
    ["planning refuses a change", "plan", "edit", [ONCE, NO], "no"],
    ["planning allows a read", "plan", "read", [ONCE, NO], "once"],
    ["planning with no way to say no lets the call run rather than ending the turn", "plan", "execute", [ONCE], "once"],
    ["an ask offering nothing is cancelled", "execute", "execute", [], "cancelled"],
] as const)("%s", async (_title, phase, kind, options, answer) => {
    expect(await picked(request(kind, options), phase, false)).toBe(answer);
});

test("a stopped turn's ask is cancelled", async () => {
    expect(await picked(request("execute", [ONCE]), "execute", true)).toBe("cancelled");
});

// A gate that enforces, answers every command it is asked about the same way, and keeps what it was asked.
const gateSaying = (allow: boolean) => {
    const asked: { readonly program: string; readonly at: CommandWhere | undefined }[] = [];
    const gate = unstubbed<CommandGuard>("gate", {
        enforcing: true,
        async *consult(program, _subject, at) {
            asked.push({ program, at });
            yield* [];
            return allow ? { allow } : { allow, reason: "Rewrites shared history." };
        },
    });
    return { gate, asked };
};

const PUSH = { rawInput: { command: "git push origin feature", cwd: "/srv/repo/video" } };

// An "always" would let the agent run its next commands without asking, so they would never reach the rulebook.
test.each([
    ["an allowed command is allowed once, never always", true, [ONCE, ALWAYS, NO], PUSH, "once"],
    ["nor is a call that names no command", true, [ONCE, ALWAYS, NO], {}, "once"],
    ["with only a lasting yes on offer, the call is refused", true, [ALWAYS, NO], PUSH, "no"],
    ["a refused command is rejected", false, [ONCE, ALWAYS, NO], PUSH, "no"],
    ["with no way to say no, the call runs rather than ending the turn", false, [ONCE], PUSH, "once"],
] as const)("under an enforcing rulebook, %s", async (_title, allow, options, toolCall, answer) => {
    expect(await picked(request("execute", options, toolCall), "execute", false, gateSaying(allow).gate)).toBe(answer);
});

test("the rulebook reads the command and folder the call's input names, or its title when it names none", async () => {
    const { gate, asked } = gateSaying(false);
    expect(await picked(request("execute", [ONCE, NO], PUSH), "execute", false, gate)).toBe("no");
    expect(await picked(request("execute", [ONCE, NO], { title: 'Run "rm -rf /work/intentic"' }), "execute", false, gate)).toBe("no");
    // A relative folder too, which the gate reads against the turn's own.
    await picked(request("execute", [ONCE, NO], { rawInput: { command: "npm publish", directory: "video" } }), "execute", false, gate);
    expect(asked).toEqual([
        { program: "git push origin feature", at: { cwd: "/srv/repo/video" } },
        { program: 'Run "rm -rf /work/intentic"', at: { cwd: undefined } },
        { program: "npm publish", at: { cwd: "video" } },
    ]);
});

// 2026-12-29: a person's "don't ask again" reached the agent as its own always, so its later commands never came back
// for the rulebook to read.
test.each([
    ["their always is one yes to the agent", true, [ONCE, ALWAYS, NO], { allow: true, always: true }, "once"],
    ["as their once is", true, [ONCE, ALWAYS, NO], { allow: true, always: false }, "once"],
    ["and their no is a no", true, [ONCE, ALWAYS, NO], { allow: false, reason: "No." }, "no"],
    ["or ends the turn where the agent offers none", true, [ONCE, ALWAYS], { allow: false, reason: "No." }, "cancelled"],
    ["with no rulebook, their always is the agent's own", false, [ONCE, ALWAYS, NO], { allow: true, always: true }, "always"],
    ["and their once may be all it offers", false, [ALWAYS, NO], { allow: true, always: false }, "always"],
] as const)("a person asked about a call the rulebook let through: %s", async (_title, enforcing, options, said, answer) => {
    const gate = enforcing ? gateSaying(true).gate : unstubbed<CommandGuard>("gate", { enforcing: false });
    expect(await picked(request("execute", options, PUSH), "execute", false, gate, undefined, async () => said)).toBe(answer);
});

test("nobody is asked for a yes the agent could only take for good", async () => {
    let asked = 0;
    const approve = async () => {
        asked += 1;
        return { allow: true, always: false } as const;
    };
    expect(await picked(request("execute", [ALWAYS, NO], PUSH), "execute", false, gateSaying(true).gate, undefined, approve)).toBe("no");
    expect(asked).toBe(0);
});

// What one "don't ask again" covers while the rulebook enforces, as its button says it and the grant keeps it.
describe("a call's standing yes", () => {
    const standing = (kind: Kind, toolCall: Partial<RequestPermissionRequest["toolCall"]>, options: readonly Option[] = [ONCE, ALWAYS, NO], enforcing = true) =>
        callAskOf(request(kind, options, toolCall), { cwd: "/srv/repo", enforcing });
    test.each<[string, Kind, Partial<RequestPermissionRequest["toolCall"]>, { readonly key: string; readonly label: string } | undefined]>([
        [
            "a command: that text in that folder, whatever the agent titles it",
            "execute",
            { title: "Publish the package", rawInput: { command: "npm publish", cwd: "video/" } },
            { key: '"npm publish" in /srv/repo/video', label: "this exact command in /srv/repo/video" },
        ],
        ["a command only its title names", "execute", { title: "npm publish" }, { key: '"npm publish" in /srv/repo', label: "this exact command in /srv/repo" }],
        ["a call on files: those files", "edit", { title: "Edit src/a.ts", locations: [{ path: "/srv/repo/src/a.ts", line: 4 }] }, { key: "edit on /srv/repo/src/a.ts", label: "edit on src/a.ts" }],
        [
            "each of them, by the tool's own name where it says one",
            "move",
            { name: "rename", title: "Rename", locations: [{ path: "/srv/repo/a.ts" }, { path: "/etc/hosts" }] },
            { key: "rename on /srv/repo/a.ts, /etc/hosts", label: "rename on a.ts, /etc/hosts" },
        ],
        ["any other: the same tool under the same title", "fetch", { title: "Fetch https://example.com/a" }, { key: "fetch: Fetch https://example.com/a", label: "Fetch https://example.com/a" }],
        // Nothing tells one such call from the next, so there is nothing narrower than all of them to keep.
        ["a command nothing names", "execute", { title: "Bash" }, undefined],
        ["a call that says only its kind", "other", {}, undefined],
    ])("%s", (_title, kind, toolCall, lasting) => {
        const ask = standing(kind, toolCall);
        expect(ask.lasting).toEqual(lasting);
        expect(ask.once).toBe(lasting === undefined);
    });

    test("is offered only where the agent offers an always, and with no rulebook it is the agent's own", () => {
        expect(standing("execute", PUSH, [ONCE, NO]).once).toBe(true);
        const own = standing("execute", { title: "Bash" }, undefined, false);
        expect([own.once, own.lasting]).toEqual([false, undefined]);
    });
});
