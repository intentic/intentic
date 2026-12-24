import { readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { NamedSecret } from "../../secrets/secret-registry.js";
import { syncHookOutput } from "../run/harness/harness-hooks.testing.js";
import { resolveCommandSecrets, type SecretAccess, type SecretUseReport } from "../../secrets/secret-access.js";
import { secretCommandHooks } from "./agent-secrets.js";
import { bashTmuxHooks } from "./agent-terminals.js";

// A `{{secret:name}}` reference resolves to its value only in the line that is executed; the ledger and the gate keep the
// reference text. An unknown name refuses outright, since a literal reference surviving is a config hole.

const TOKEN = "cf_live_0011223344ff";
const HELD: NamedSecret[] = [
    { name: "cf/token", value: TOKEN, source: "sandbox" },
    { name: "cf/totp", value: "222", source: "capability" },
];
const COMMAND = "curl -H {{secret:cf/token}} https://api {{secret:cf/totp}}";
const RESOLVED = `curl -H ${TOKEN} https://api 222`;
const REFUSED = { refusal: "nobody is around to release it" };

// `release` defaults to ungated: everything passes, nothing attributed.
const access = (release: SecretAccess["release"] = async () => ({ ok: true })) => {
    const uses: SecretUseReport[] = [];
    const asked: { names: readonly string[]; lane: string; detail: string }[] = [];
    const list = jest.fn(async (): Promise<NamedSecret[]> => HELD);
    const bundle: SecretAccess = {
        list,
        used: (use) => uses.push(use),
        release: async (names, lane, detail, target) => {
            asked.push({ names, lane, detail });
            return release(names, lane, detail, target);
        },
    };
    return { bundle, uses, asked, list };
};

// Three steps in an order each pair of which has a wrong one that still looks fine: resolve, then ask a person, then
// write the ledger row.
test("a released command resolves, asked for once with every name, and its ledger rows carry who released it and never the value", async () => {
    const { bundle, uses, asked } = access(async () => ({ ok: true, approvedBy: { "cf/token": "bob@corp.com" } }));
    expect(await resolveCommandSecrets(COMMAND, bundle)).toEqual({ command: RESOLVED });
    expect(asked).toEqual([{ names: ["cf/token", "cf/totp"], lane: "shell", detail: COMMAND }]);
    expect(uses).toEqual([
        { name: "cf/token", lane: "shell", detail: COMMAND, approvedBy: "bob@corp.com" },
        { name: "cf/totp", lane: "shell", detail: COMMAND },
    ]);
});

test("a gate's refusal is the command's, and writes no ledger row", async () => {
    const { bundle, uses } = access(async () => REFUSED);
    expect(await resolveCommandSecrets(COMMAND, bundle)).toEqual(REFUSED);
    expect(uses).toEqual([]);
});

test("an unknown name refuses, naming what exists and how to ask, before anybody is asked to release the known one", async () => {
    const { bundle, uses, asked } = access();
    const resolved = await resolveCommandSecrets("echo {{secret:cf/token}} {{secret:NOPE}}", bundle);
    for (const said of ['"NOPE"', "cf/token", 'ask for it with `secrets ask NOPE --why "…"`']) {
        expect(resolved).toEqual({ refusal: expect.stringContaining(said) });
    }
    expect([...uses, ...asked]).toEqual([]);
});

test("a registry that cannot be read refuses, and a command with no reference never reads it", async () => {
    const { bundle, list } = access();
    list.mockRejectedValue(new Error("EACCES"));
    expect(await resolveCommandSecrets("echo hi", bundle)).toEqual({ command: "echo hi" });
    expect(await resolveCommandSecrets(COMMAND, bundle)).toEqual({ refusal: expect.stringContaining("could not be read") });
});

const fire = async (command: string, hooks: ReturnType<typeof secretCommandHooks>) => {
    const answer = await hooks.PreToolUse?.[0]?.hooks[0]?.(
        {
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: { command, timeout: 5000 },
            tool_use_id: "tu-1",
            session_id: "3f2a9b1c-0000-0000-0000-000000000000",
            transcript_path: "/tmp/t",
            cwd: WORKSPACE_ROOT,
        },
        "tu-1",
        { signal: new AbortController().signal },
    );
    const specific = syncHookOutput(answer ?? {}).hookSpecificOutput;
    return specific?.hookEventName === "PreToolUse" ? specific : undefined;
};

// The two hooks a Bash call resolves through: the tmux wrapper's own rewrite, and the one that stands alone without tmux.
test.each<[string, (secrets: SecretAccess) => ReturnType<typeof secretCommandHooks>]>([
    ["the tmux wrapper", (secrets) => bashTmuxHooks({ secrets })],
    ["the standalone hook", secretCommandHooks],
])("%s denies a command whose secrets were refused, with the reason", async (_name, hooksFor) => {
    expect(await fire(COMMAND, hooksFor(access(async () => REFUSED).bundle))).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: REFUSED.refusal });
});

test("the standalone hook rewrites the command in place, and stays silent without references", async () => {
    const hooks = secretCommandHooks(access().bundle);
    expect((await fire(COMMAND, hooks))?.updatedInput).toEqual({ command: RESOLVED, timeout: 5000 });
    expect(await fire("echo hi", hooks)).toBeUndefined();
});

test("inside the tmux wrapper the value is only in the owner-only file the pane runs: in no argv, and not what the filter is told", async () => {
    const command = String((await fire(COMMAND, bashTmuxHooks({ secrets: access().bundle })))?.updatedInput?.["command"]);
    const dir = dirname(/ -f '?([^' ]+)'? /u.exec(command)?.[1] ?? "");
    try {
        expect(command).not.toContain(TOKEN);
        expect(readFileSync(join(dir, "said"), "utf8")).toBe(COMMAND);
        expect(readFileSync(join(dir, "agent"), "utf8")).toContain(RESOLVED);
        expect(statSync(join(dir, "agent")).mode & 0o777).toBe(0o600);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
