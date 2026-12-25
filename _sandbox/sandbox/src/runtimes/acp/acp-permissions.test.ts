import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { unstubbed } from "@intentic/testing";
import type { CommandGuard, CommandWhere } from "../../guard/command-guard.js";
import { decidePermission } from "./acp-permissions.js";

// Which of the agent's own options answers its ask. How the rulebook is consulted is every vendor ask's
// (decorators/vendor-ask.test.ts), and what it decides its own (guard).

const ONCE = { optionId: "once", kind: "allow_once" } as const;
const ALWAYS = { optionId: "always", kind: "allow_always" } as const;
const NO = { optionId: "no", kind: "reject_once" } as const;
type Option = typeof ONCE | typeof ALWAYS | typeof NO;

const request = (kind: RequestPermissionRequest["toolCall"]["kind"], options: readonly Option[], toolCall: Partial<RequestPermissionRequest["toolCall"]> = {}): RequestPermissionRequest => ({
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
    expect(asked).toEqual([
        { program: "git push origin feature", at: { cwd: "/srv/repo/video" } },
        { program: 'Run "rm -rf /work/intentic"', at: { cwd: undefined } },
    ]);
});
