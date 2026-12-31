import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { unstubbed } from "@intentic/testing";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import type { HeldRun, HeldTakeover } from "../../agent/run/held/held-run.js";
import type { GuardOutcome } from "../../guard/command-guard.js";
import { heldHooks, type HeldHooks } from "./cursor-held-hooks.js";
import { LIVE_TURNS_NAME, wrappedCommand } from "./cursor-hook-script.js";
import type { CursorGateTurn, CursorHookService } from "./cursor-hooks.js";
import { anotherDaemon, closeHooks, gateSaying, hookedTurn, type HookRig, shell, startHooks } from "./cursor-hooks.testing.js";
import type { CursorOwner } from "./turn/cursor-approvals.js";
import type { CursorSecrets } from "./turn/cursor-secrets.js";

// The hooks of a turn whose agent outlives the daemon: the generated script as a real process that carries the turn's key, over
// a daemon that is there, gone, or new and not yet on with the turn. What must hold is that no call of such a turn is ever let
// through unchecked. A daemon killed with -9 over the real holder and the real runtime is e2e/held-cursor.e2e.test.ts's.

beforeEach(() => stubEnv("INTENTIC_REBUILT_PARTS", "held-agents,held-engines"));
afterEach(async () => {
    await closeHooks();
    unstubAllEnvs();
});

const KEY = "the-turn's-key";
const MINE = { conversation_id: "agent-1" };
const refused = (words: string) => expect.objectContaining({ permission: "deny", user_message: expect.stringContaining(words) });
const NOBODY = "could not be reached to check this call";
const OVER = "is not running in the sandbox any more";
const no = (reason: string): GuardOutcome => ({ allow: false, reason });

// Every hook that can refuse, with a payload the answer for a call outside every turn lets run.
const ASKED = [
    ["gate", { ...MINE, command: "rm -rf build" }],
    ["pre-tool", { ...MINE, tool_name: "Write", tool_input: { file_path: "/x" } }],
    ["mcp", { ...MINE, mcp_server_name: "browser", tool_name: "click" }],
    ["read", { ...MINE, file_path: "/x", content: "text" }],
] as const;

/** The hooks' side of a held run whose notes are `notes`, the ones an earlier daemon left with `taken`. */
const hooksOf = (notes: unknown[], { taken = false, written = async () => undefined, played = Promise.resolve() }: { taken?: boolean; written?: () => Promise<void>; played?: Promise<void> } = {}): HeldHooks =>
    heldHooks(
        unstubbed<HeldRun>("held run", {
            note: async (note) => void notes.push(structuredClone(note)),
            written,
            pastPlayed: played,
            takeover: taken ? unstubbed<HeldTakeover>("takeover", { notes: [...notes] }) : undefined,
        }),
        KEY,
    );

const heldTurn = (fields: Partial<CursorGateTurn> = {}): CursorGateTurn => hookedTurn({ held: hooksOf([]), ...fields });

/** The next daemon over the same files, once the one before is gone. */
const nextDaemon = async (rig: HookRig, comesWithinMs = 30_000): Promise<CursorHookService> => (await anotherDaemon(rig.dir, { comesWithinMs })).hooks;

const settled = async (asked: Promise<unknown>, withinMs: number): Promise<boolean> => Promise.race([asked.then(() => true), sleep(withinMs, false)]);

describe("a call made while no daemon is there", () => {
    test("is refused by every hook that can refuse, once none came; a call of no such turn is answered as ever", async () => {
        const rig = await startHooks({ comesWithinMs: 700 });
        await rig.hooks.close();
        expect(await Promise.all(ASKED.map(([mode, payload]) => rig.ask(mode, payload, KEY)))).toEqual(ASKED.map(() => refused(NOBODY)));
        expect(await Promise.all(ASKED.map(([mode, payload]) => rig.ask(mode, payload)))).toEqual([{ permission: "allow" }, {}, { permission: "allow" }, { permission: "allow" }]);
    });

    test("waits for the next daemon and for its turn there, and is that turn's whatever else is live and whoever it names", async () => {
        const rig = await startHooks({ comesWithinMs: 30_000 });
        await rig.hooks.close();
        // A subagent of Cursor's asks under an id of its own.
        const asked = [
            rig.ask("gate", { conversation_id: "a-subagent", command: "rm -rf build" }, KEY),
            rig.ask("gate", { ...MINE, command: "rm -rf dist" }, KEY),
            rig.ask("pre-tool", { conversation_id: "a-subagent", tool_name: "Write", tool_input: { file_path: "/x" } }, KEY),
            rig.ask("mcp", { command: "", mcp_server_name: "browser", tool_name: "click" }, KEY),
        ];
        expect(await settled(Promise.race(asked), 500)).toBe(false);

        const next = await nextDaemon(rig);
        // Nothing is live there, which lets any other call through; and then a turn that allows everything is.
        expect(await settled(Promise.race(asked), 700)).toBe(false);
        next.register(hookedTurn({ conversationId: "agent-2" }));
        expect(await settled(Promise.race(asked), 500)).toBe(false);

        next.register(heldTurn({ gate: gateSaying(no("Not that.")), allowedTools: ["Bash", "Read"] }));
        expect(await Promise.all(asked)).toEqual([refused("Not that."), refused("Not that."), refused("Write"), refused("click")]);
    });

    test("a payload that cannot be read is refused too", async () => {
        const rig = await startHooks({ comesWithinMs: 200 });
        expect(JSON.parse((await shell(`echo not-json | node ${rig.script} gate`, undefined, KEY)).stdout)).toEqual(refused(NOBODY));
        expect(JSON.parse((await shell(`echo not-json | node ${rig.script} gate`)).stdout)).toEqual({ permission: "allow" });
    });
});

describe("a call a new daemon cannot place", () => {
    test("is refused where its turn does not come, and where the turn is over", async () => {
        const rig = await startHooks({ comesWithinMs: 300 });
        expect(await Promise.all(ASKED.map(([mode, payload]) => rig.ask(mode, payload, KEY)))).toEqual(ASKED.map(() => refused(OVER)));
        const retire = rig.hooks.register(heldTurn());
        expect(await rig.ask("gate", ASKED[0][1], KEY)).toEqual({ permission: "allow" });
        retire();
        rig.hooks.register(hookedTurn({ conversationId: "agent-2" }));
        expect(await rig.ask("gate", ASKED[0][1], KEY)).toEqual(refused(OVER));
    });

    test("is refused where the turn ended while the call waited for it to stand", async () => {
        const rig = await startHooks();
        let stands = (): void => undefined;
        const retire = rig.hooks.register(heldTurn({ held: hooksOf([], { played: new Promise((resolve) => (stands = resolve)) }) }));
        const asked = rig.ask("gate", ASKED[0][1], KEY);
        expect(await settled(asked, 500)).toBe(false);
        retire();
        stands();
        expect(await asked).toEqual(refused(OVER));
    });

    test("is refused where it lost its key and names a turn the daemon before left; anybody else's is not", async () => {
        const rig = await startHooks();
        rig.hooks.register(heldTurn());
        await rig.hooks.close();
        // As a daemon killed there leaves it.
        expect(JSON.parse(readFileSync(join(rig.dir, LIVE_TURNS_NAME), "utf8"))).toEqual(["agent-1"]);
        const next = await nextDaemon(rig);
        expect(await Promise.all(ASKED.map(([mode, payload]) => rig.ask(mode, payload)))).toEqual(ASKED.map(() => refused(OVER)));
        expect(await rig.ask("gate", { conversation_id: "the-owner's-own", command: "ls" })).toEqual({ permission: "allow" });
        next.register(heldTurn({ gate: gateSaying(no("Not that.")) }));
        expect(await rig.ask("gate", { ...MINE, command: "ls" })).toEqual(refused("Not that."));
    });
});

/** What a run of the script posts, posted by hand: the daemon that heard it first died, and the run asks the next one again. */
const post = (rig: HookRig, path: string, payload: object, ask: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
        const call = request({ socketPath: rig.hooks.paths().socket, path, method: "POST" }, (response) => void json(response).then(resolve, reject));
        call.on("error", reject);
        call.end(JSON.stringify({ ...payload, held: KEY, ask }));
    });

describe("a call whose daemon went before it answered", () => {
    test("is given the same answer by the next one, and nobody is asked twice", async () => {
        const rig = await startHooks();
        const notes: unknown[] = [];
        const asks: string[] = [];
        const saying = (who: string): CursorOwner => ({
            approve: async ({ title }) => {
                asks.push(`${who}: ${title}`);
                return { allow: false, reason: "No, leave it." };
            },
        });
        rig.hooks.register(heldTurn({ held: hooksOf(notes), owner: saying("first") }));
        const [gate, tool] = [ASKED[0][1], ASKED[1][1]];
        expect([await post(rig, "/gate", gate, "run-1"), await post(rig, "/pre-tool", tool, "run-2")]).toEqual([refused("No, leave it."), refused("No, leave it.")]);
        await rig.hooks.close();
        const next = await nextDaemon(rig);
        next.register(heldTurn({ held: hooksOf(notes, { taken: true }), owner: saying("second") }));
        expect([await post(rig, "/gate", gate, "run-1"), await post(rig, "/pre-tool", tool, "run-2")]).toEqual([refused("No, leave it."), refused("No, leave it.")]);
        expect(asks).toEqual(["first: Run this command?", "first: Edit this file?"]);
        // Another run of the script is another call, and is asked about.
        await post(rig, "/gate", gate, "run-3");
        expect(asks.at(-1)).toBe("second: Run this command?");
    });

    test("is answered once what the turn drew over it is on disk", async () => {
        const rig = await startHooks();
        let onDisk = (): void => undefined;
        const disk = new Promise<void>((resolve) => (onDisk = resolve));
        rig.hooks.register(heldTurn({ held: hooksOf([], { written: () => disk }) }));
        const asked = rig.ask("gate", ASKED[0][1], KEY);
        expect(await settled(asked, 500)).toBe(false);
        onDisk();
        expect(await asked).toEqual({ permission: "allow" });
    });
});

describe("a shell command wrapped by the daemon before", () => {
    // A reference as these stand-ins write one, and what it stands for.
    const REFERENCE = "<the-token>";
    const VALUE = "t0ken";
    const secrets = unstubbed<CursorSecrets>("secrets", {
        resolve: async (command) => ({ command: command.replace(REFERENCE, VALUE) }),
        mask: async (output) => output.replace(VALUE, REFERENCE),
        aimed: () => false,
        holds: async () => false,
    });

    const wrapping = async (rig: HookRig, command: string): Promise<string> => {
        const { updated_input } = await rig.ask("pre-tool", { ...MINE, tool_name: "Shell", tool_input: { command } }, KEY);
        // SAFETY: a shell call of a live turn is answered with its input rewritten.
        return (updated_input as { readonly command: string }).command;
    };

    test("runs once where that daemon's gate let it, its secret in no note", async () => {
        const rig = await startHooks();
        const notes: unknown[] = [];
        rig.hooks.register(heldTurn({ held: hooksOf(notes), secrets }));
        const marker = join(rig.dir, "ran");
        const command = await wrapping(rig, `echo '${REFERENCE}' | tee -a ${marker}`);
        expect(await rig.ask("gate", { ...MINE, command }, KEY)).toEqual({ permission: "allow" });
        await rig.hooks.close();
        const next = await nextDaemon(rig);
        next.register(heldTurn({ held: hooksOf(notes, { taken: true }), secrets }));
        expect(await shell(command, undefined, KEY)).toEqual({ stdout: `${REFERENCE}\n`, code: 0 });
        expect(await shell(command, undefined, KEY)).toEqual({ stdout: expect.stringContaining("Not run"), code: 1 });
        expect(readFileSync(marker, "utf8")).toBe(`${VALUE}\n`);
        expect(JSON.stringify(notes)).not.toContain(VALUE);
    });

    test("is not run where no gate was asked about it, and where it was handed out already", async () => {
        const rig = await startHooks();
        const notes: unknown[] = [];
        rig.hooks.register(heldTurn({ held: hooksOf(notes) }));
        const marker = join(rig.dir, "ran");
        const [unasked, handed] = [await wrapping(rig, `touch ${marker}`), await wrapping(rig, "echo once")];
        await rig.ask("gate", { ...MINE, command: handed }, KEY);
        expect(await post(rig, "/shell-command", { ...MINE, id: wrappedCommand(handed)?.id }, "run-1")).toEqual({ command: "echo once" });
        await rig.hooks.close();
        const next = await nextDaemon(rig);
        next.register(heldTurn({ held: hooksOf(notes, { taken: true }) }));
        const notRun = { stdout: expect.stringContaining("Not run"), code: 1 };
        expect([await shell(unasked, undefined, KEY), await shell(handed, undefined, KEY)]).toEqual([notRun, notRun]);
        expect(existsSync(marker)).toBe(false);
    });

    test("goes to the very run of the script that lost its answer with that daemon", async () => {
        const rig = await startHooks();
        const notes: unknown[] = [];
        rig.hooks.register(heldTurn({ held: hooksOf(notes) }));
        const command = await wrapping(rig, "echo once");
        await rig.ask("gate", { ...MINE, command }, KEY);
        const asks = { ...MINE, id: wrappedCommand(command)?.id };
        await post(rig, "/shell-command", asks, "run-1");
        await rig.hooks.close();
        (await nextDaemon(rig)).register(heldTurn({ held: hooksOf(notes, { taken: true }) }));
        expect(await post(rig, "/shell-command", asks, "run-1")).toEqual({ command: "echo once" });
    });

    test("is asked about by the next one where its own gate never answered", async () => {
        const rig = await startHooks();
        const notes: unknown[] = [];
        rig.hooks.register(heldTurn({ held: hooksOf(notes) }));
        const command = await wrapping(rig, "echo hello");
        await rig.hooks.close();
        const asked: { command: string; cwd: string | undefined }[] = [];
        (await nextDaemon(rig)).register(heldTurn({ held: hooksOf(notes, { taken: true }), gate: gateSaying({ allow: true }, asked) }));
        expect(await rig.ask("gate", { ...MINE, command }, KEY)).toEqual({ permission: "allow" });
        expect(asked.map(({ command: judged }) => judged)).toEqual(["echo hello"]);
        expect(await shell(command, undefined, KEY)).toEqual({ stdout: "hello\n", code: 0 });
    });
});

test("the hooks wait as long as a person may take only where agents may outlive the daemon", async () => {
    const timeouts = (rig: HookRig): unknown[] => {
        const { hooks } = JSON.parse(readFileSync(rig.hooksFile, "utf8")) as { readonly hooks: Record<string, readonly { readonly timeout?: number }[]> };
        return [...new Set(Object.values(hooks).flatMap((entries) => entries.map(({ timeout }) => timeout)))];
    };
    expect(timeouts(await startHooks())).toEqual([3_600]);
    await closeHooks();
    stubEnv("INTENTIC_REBUILT_PARTS", "-held-engines");
    expect(timeouts(await startHooks())).toEqual([undefined]);
});
