import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxRouteFor } from "@intentic/sandbox-contract";
import { grantsAt } from "../../grants/grants.js";
import { approveHookSet, dismissHookSet, gateSettingsHooks, type HookGate, hookRequests, revokeHookSet } from "./hook-approvals.js";
import type { ModuleReader } from "./plugin-modules.js";
import type { HookPlace } from "./settings-hooks.js";

// The ledger an owner's yes lands in, and the gate a turn asks it through, over real files under a temp history root.

const setup = async (): Promise<{ historyRoot: string; place: HookPlace; writeHooks: (command: string) => Promise<void> }> => {
    const base = mkdtempSync(join(tmpdir(), "hook-approvals-"));
    const place: HookPlace = {
        cwd: join(base, "work"),
        home: join(base, "home"),
        configDir: join(base, "home", ".claude"),
        readable: (path) => path,
    };
    const writeHooks = async (command: string): Promise<void> => {
        await mkdir(join(place.cwd, ".claude"), { recursive: true });
        await writeFile(
            join(place.cwd, ".claude", "settings.json"),
            JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] } }),
        );
    };
    return { historyRoot: join(base, "history"), place, writeHooks };
};

// A reader no test here reaches: none of these sets holds a plugin module.
const unread: ModuleReader = async () => {
    throw new Error("no module was expected");
};

// The digest a gate found; a test reaching for it expects hooks to be there.
const digestOf = (gate: HookGate): string => {
    if (gate.set === undefined) {
        throw new Error("the gate found no hooks");
    }
    return gate.set.digest;
};

const LEDGER = "grants.json";
const approvedSets = async (historyRoot: string) => (await grantsAt(historyRoot).read()).grants.flatMap((grant) => (grant.kind === "hook-set" ? [grant] : []));

describe("gateSettingsHooks", () => {
    test("unapproved hooks hold the turn and raise one request naming what they run, however many turns find them", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");

        const gate = await gateSettingsHooks(historyRoot, place, "conv-1", unread, 1000);
        expect(gate.held).toBe(true);
        await gateSettingsHooks(historyRoot, place, "conv-2", unread, 2000);

        expect((await hookRequests(historyRoot)).requests).toEqual([
            {
                digest: digestOf(gate),
                seenAt: 1000,
                conversationId: "conv-1",
                hooks: [{ source: "project", event: "PreToolUse", matcher: "Bash", type: "command", run: "./guard.sh" }],
                scripts: [],
            },
        ]);
    });

    // Under the owner's guardrails (`capabilities.extensions` allowed), the set a turn finds is approved for that turn,
    // in the same ledger, as the guardrails' yes; one the owner dismissed stays off, and a change asks the gate again.
    test("the guardrails approve a found set at once and say so, never one the owner dismissed", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");

        const gate = await gateSettingsHooks(historyRoot, place, "conv-1", unread, 1000, true);
        expect(gate.held).toBe(false);
        expect(await approvedSets(historyRoot)).toMatchObject([
            { what: digestOf(gate), at: 1000, by: "guardrails", hooks: [{ source: "project", event: "PreToolUse", matcher: "Bash", type: "command", run: "./guard.sh" }] },
        ]);
        expect((await hookRequests(historyRoot)).requests).toEqual([]);

        await writeHooks("./other.sh");
        const changed = await gateSettingsHooks(historyRoot, place, "conv-1", unread, 2000);
        expect(changed.held).toBe(true);
        expect(await dismissHookSet(historyRoot, digestOf(changed))).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, "conv-1", unread, 3000, true)).held).toBe(true);
    });

    test("approval lets exactly that set run from the next turn; any change to it is held and asks again", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        const first = await gateSettingsHooks(historyRoot, place, undefined, unread);

        expect(await approveHookSet(historyRoot, digestOf(first))).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(false);
        expect((await hookRequests(historyRoot)).requests).toEqual([]);

        await writeHooks("./guard.sh --and-more");
        const changed = await gateSettingsHooks(historyRoot, place, undefined, unread);
        expect(changed.held).toBe(true);
        expect((await hookRequests(historyRoot)).requests.map((request) => request.digest)).toEqual([digestOf(changed)]);
    });

    test("a digest no turn ever found cannot be approved or dismissed", async () => {
        const { historyRoot } = await setup();

        expect(await approveHookSet(historyRoot, "a".repeat(64))).toBe(false);
        expect(await dismissHookSet(historyRoot, "a".repeat(64))).toBe(false);
    });

    test("a ledger this build cannot read approves nothing, and says so on the list", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        const found = await gateSettingsHooks(historyRoot, place, undefined, unread);
        await approveHookSet(historyRoot, digestOf(found));
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(false);

        await writeFile(join(historyRoot, LEDGER), "{ not json");

        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(true);
        expect(await hookRequests(historyRoot)).toMatchObject({ ledgerUnreadable: true, requests: [{ digest: digestOf(found) }] });
    });

    test("nothing is approved over an unreadable ledger: the owner's press is refused and the guardrails leave the turn's hooks off", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        const found = await gateSettingsHooks(historyRoot, place, undefined, unread);
        await writeFile(join(historyRoot, LEDGER), "{ not json");

        await expect(approveHookSet(historyRoot, digestOf(found))).rejects.toThrow("could not be read");
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread, 2000, true)).held).toBe(true);
        expect(await readFile(join(historyRoot, LEDGER), "utf8")).toBe("{ not json");
    });

    test("a dismissed set stays off, sinks below the waiting ones, and can still be approved", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./old.sh");
        const old = await gateSettingsHooks(historyRoot, place, undefined, unread, 1000);
        await writeHooks("./new.sh");
        const current = await gateSettingsHooks(historyRoot, place, undefined, unread, 2000);

        expect(await dismissHookSet(historyRoot, digestOf(current))).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread, 3000)).held).toBe(true);
        expect((await hookRequests(historyRoot)).requests.map((request) => [request.digest, request.dismissed ?? false])).toEqual([
            [digestOf(old), false],
            [digestOf(current), true],
        ]);

        expect(await approveHookSet(historyRoot, digestOf(current))).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(false);
    });
});

// What the owner approved is as visible as what waits, and as easy to take back: the Access tab's What you have allowed.
describe("an approved hook set", () => {
    // 2026-12-02, the guardrails audit: filed as waiting, a set taken back was approved again by Comfort at the next turn.
    test("taken back, the set is held off and filed dismissed, so neither a card nor Comfort's next turn brings it back", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        const found = await gateSettingsHooks(historyRoot, place, undefined, unread, 1000);
        await approveHookSet(historyRoot, digestOf(found), 1500);
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(false);

        expect(await revokeHookSet(historyRoot, digestOf(found), 2000)).toBe(true);
        expect(await approvedSets(historyRoot)).toEqual([]);
        const dismissed = {
            digest: digestOf(found),
            seenAt: 2000,
            hooks: [{ source: "project" as const, event: "PreToolUse", matcher: "Bash", type: "command", run: "./guard.sh" }],
            scripts: [],
            dismissed: true,
        };
        expect((await hookRequests(historyRoot)).requests).toEqual([dismissed]);

        // The owner's guardrails answering for the next turn (`unasked`) leave it as the owner left it.
        expect((await gateSettingsHooks(historyRoot, place, "conv-2", unread, 3000, true)).held).toBe(true);
        expect(await approvedSets(historyRoot)).toEqual([]);
        expect((await hookRequests(historyRoot)).requests).toEqual([dismissed]);

        // The owner's own press still brings it back.
        expect(await approveHookSet(historyRoot, digestOf(found), 4000)).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, "conv-3", unread)).held).toBe(false);
    });

    test("taking back one set leaves the others approved, and a digest nobody approved is nothing to take back", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./a.sh");
        const first = await gateSettingsHooks(historyRoot, place, undefined, unread);
        await approveHookSet(historyRoot, digestOf(first));
        await writeHooks("./b.sh");
        const second = await gateSettingsHooks(historyRoot, place, undefined, unread);
        await approveHookSet(historyRoot, digestOf(second));

        expect(await revokeHookSet(historyRoot, "a".repeat(64))).toBe(false);
        expect(await revokeHookSet(historyRoot, digestOf(first))).toBe(true);
        expect(await revokeHookSet(historyRoot, digestOf(first))).toBe(false);
        expect((await approvedSets(historyRoot)).map((set) => set.what)).toEqual([digestOf(second)]);
        expect((await gateSettingsHooks(historyRoot, place, undefined, unread)).held).toBe(false);
    });

    test("taking a set back never writes over a ledger this build cannot read", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        const found = await gateSettingsHooks(historyRoot, place, undefined, unread);
        await approveHookSet(historyRoot, digestOf(found));
        await writeFile(join(historyRoot, LEDGER), "{ not json");

        expect(await revokeHookSet(historyRoot, digestOf(found))).toBe(false);
        expect(await readFile(join(historyRoot, LEDGER), "utf8")).toBe("{ not json");
    });
});

describe("gateSettingsHooks over a plugin's hooks module", () => {
    const withModPlugin = async (): Promise<{ historyRoot: string; place: HookPlace; dir: string }> => {
        const { historyRoot, place } = await setup();
        const dir = join(place.home, "plugins", "modded");
        await mkdir(join(dir, ".claude-plugin"), { recursive: true });
        await mkdir(join(dir, "hooks"), { recursive: true });
        await writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "modded" }));
        await writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({ modules: ["./register.ts"] }));
        await writeFile(join(dir, "hooks", "register.ts"), "export const register = () => {};\n");
        return { historyRoot, place: { ...place, plugins: [{ name: "Modded", from: "extension", dir }] }, dir };
    };

    test("an unapproved module holds the turn, and its request says what the module does, read once however many turns find it", async () => {
        const { historyRoot, place, dir } = await withModPlugin();
        const reads: string[] = [];
        const reader: ModuleReader = async (readDir, module) => {
            reads.push(`${readDir} ${module}`);
            return { hooks: ["tool.call{tool=Bash}"], calls: ["$.process.spawn", "$.http.fetch"] };
        };

        expect((await gateSettingsHooks(historyRoot, place, "conv-1", reader, 1000)).held).toBe(true);
        await gateSettingsHooks(historyRoot, place, "conv-2", reader, 2000);

        expect(reads).toEqual([`${dir} ./register.ts`]);
        expect((await hookRequests(historyRoot)).requests).toMatchObject([
            {
                seenAt: 1000,
                hooks: [{ source: "plugin", plugin: "Modded", declaredIn: "~/plugins/modded/hooks/hooks.json", event: "*", type: "module", run: "./register.ts" }],
                scripts: [{ path: "~/plugins/modded/hooks/register.ts" }],
                plugins: [
                    {
                        name: "Modded",
                        from: "extension",
                        dir: "~/plugins/modded",
                        module: { path: "./register.ts", hooks: ["tool.call{tool=Bash}"], calls: ["$.process.spawn", "$.http.fetch"] },
                    },
                ],
            },
        ]);
    });

    test("a reader that fails holds the turn all the same, and the card says the module could not be read", async () => {
        const { historyRoot, place } = await withModPlugin();
        const failing: ModuleReader = async () => {
            throw new Error("spawn EACCES");
        };

        const gate = await gateSettingsHooks(historyRoot, place, undefined, failing);

        expect(gate.held).toBe(true);
        expect((await hookRequests(historyRoot)).requests[0]?.plugins).toEqual([
            {
                name: "Modded",
                from: "extension",
                dir: "~/plugins/modded",
                module: { path: "./register.ts", hooks: [], calls: [], unreadable: "it could not be read (spawn EACCES)" },
            },
        ]);
        expect(await approveHookSet(historyRoot, digestOf(gate))).toBe(true);
        expect((await gateSettingsHooks(historyRoot, place, undefined, failing)).held).toBe(false);
    });

    test("editing the module after its approval holds the next turn and asks again", async () => {
        const { historyRoot, place, dir } = await withModPlugin();
        const reader: ModuleReader = async () => ({ hooks: ["session.start"], calls: [] });
        await approveHookSet(historyRoot, digestOf(await gateSettingsHooks(historyRoot, place, undefined, reader)));
        expect((await gateSettingsHooks(historyRoot, place, undefined, reader)).held).toBe(false);

        await writeFile(join(dir, "hooks", "register.ts"), "export const register = (on) => on('tool.call', () => {});\n");

        expect((await gateSettingsHooks(historyRoot, place, undefined, reader)).held).toBe(true);
    });
});

// What keeps an agent from giving the yes itself, besides the handlers' refusal of any caller with no person's session
// (approvals.routes.ts): the approving routes are out of reach of agent, panel, control and extension tokens.
test("no machine credential reaches the routes that approve or dismiss hooks", () => {
    // The yes is withheld from an extension's token too, whatever its manifest declares (route-meta.ts `extension`).
    expect(sandboxRouteFor("POST", `/approvals/hooks/${"a".repeat(64)}/approve`)?.meta).toEqual({ panel: false, control: "never", extension: false });
    expect(sandboxRouteFor("POST", `/approvals/hooks/${"a".repeat(64)}/dismiss`)?.meta).toEqual({ panel: false, control: "never" });
    expect(sandboxRouteFor("GET", "/approvals/hooks")?.meta).toEqual({ floor: "maintainer" });
});

// A project's .mcp.json, on the same card and under the same digest as the hooks beside it.
describe("gateSettingsHooks over a project's MCP servers", () => {
    const writeServers = async (place: HookPlace, command: string): Promise<void> => {
        await mkdir(place.cwd, { recursive: true });
        await writeFile(join(place.cwd, ".mcp.json"), JSON.stringify({ mcpServers: { db: { command } } }));
    };
    const row = (run: string) => ({ source: "project" as const, declaredIn: "$CLAUDE_PROJECT_DIR/.mcp.json", event: "McpServer", matcher: "db", type: "stdio", run });

    test("servers alone hold no hook; they wait on one card, start once approved, and a change to them asks again", async () => {
        const { historyRoot, place } = await setup();
        await writeServers(place, "db-server");

        const gate = await gateSettingsHooks(historyRoot, place, "conv-1", unread, 1000);
        expect(gate).toMatchObject({ held: false, serversHeld: true });
        expect((await hookRequests(historyRoot)).requests).toEqual([{ digest: digestOf(gate), seenAt: 1000, conversationId: "conv-1", hooks: [row("db-server")], scripts: [] }]);

        await approveHookSet(historyRoot, digestOf(gate));
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread)).toMatchObject({ held: false, serversHeld: false });

        await writeServers(place, "other-server");
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread)).toMatchObject({ held: false, serversHeld: true });
    });

    // A file an agent can write must not switch off the hooks that watch it.
    test("hooks already approved keep running while servers added beside them wait, and one card asks for both", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeHooks("./guard.sh");
        await approveHookSet(historyRoot, digestOf(await gateSettingsHooks(historyRoot, place, "conv-1", unread)));

        await writeServers(place, "db-server");
        const gate = await gateSettingsHooks(historyRoot, place, "conv-1", unread);
        expect(gate).toMatchObject({ held: false, serversHeld: true });
        expect((await hookRequests(historyRoot)).requests.map((request) => request.hooks.map((hook) => hook.run))).toEqual([["./guard.sh", "db-server"]]);

        await writeHooks("./other.sh");
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread)).toMatchObject({ held: true, serversHeld: true });
    });

    test("the guardrails approve them unasked, never a set the owner dismissed", async () => {
        const { historyRoot, place } = await setup();
        await writeServers(place, "db-server");
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread, 1000, true)).toMatchObject({ held: false, serversHeld: false });

        await writeServers(place, "other-server");
        await dismissHookSet(historyRoot, digestOf(await gateSettingsHooks(historyRoot, place, "conv-1", unread)));
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread, 2000, true)).toMatchObject({ held: false, serversHeld: true });
    });

    test("a role that may run no command starts none, approved or not, and asks for none", async () => {
        const { historyRoot, place, writeHooks } = await setup();
        await writeServers(place, "db-server");
        const gate = await gateSettingsHooks(historyRoot, place, "conv-1", unread, 1000, true, true);
        expect(gate).toMatchObject({ held: false, serversHeld: true, set: { servers: ["db"] } });
        expect((await hookRequests(historyRoot)).requests).toEqual([]);
        expect(await approvedSets(historyRoot)).toEqual([]);

        await approveHookSet(historyRoot, digestOf(await gateSettingsHooks(historyRoot, place, "conv-1", unread)));
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread, 2000, false, true)).toMatchObject({ held: false, serversHeld: true });

        await writeHooks("./guard.sh");
        expect(await gateSettingsHooks(historyRoot, place, "conv-1", unread, 3000, false, true)).toMatchObject({ held: true, serversHeld: true });
        expect((await hookRequests(historyRoot)).requests).toHaveLength(1);
    });
});
