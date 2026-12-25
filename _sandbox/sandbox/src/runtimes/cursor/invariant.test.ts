import type { CursorHookService } from "./cursor-hooks.js";
import { checks } from "./invariant.js";

/* Three links, each a path another daemon can rewrite after this one said `ready`. */

const PATHS = {
    socket: "/work/.intentic/secrets/auth/cursor/command-guard.sock",
    script: "/work/.intentic/secrets/auth/cursor/intentic-command-guard.mjs",
    hooks: "/etc/cursor/hooks.json",
};
const PID = 4242;

// What the check says of a machine whose files and listener are the intact chain's but for `over`.
const said = async (over: { ready?: boolean; hooks?: string | undefined; script?: string; listener?: number | undefined } = {}): Promise<string | undefined> => {
    const files: Record<string, string | undefined> = { [PATHS.hooks]: `node "${PATHS.script}" gate`, [PATHS.script]: `const SOCKET = "${PATHS.socket}";` };
    if ("hooks" in over) {
        files[PATHS.hooks] = over.hooks;
    }
    if (over.script !== undefined) {
        files[PATHS.script] = over.script;
    }
    const cursorHooks = { ready: () => over.ready ?? true, paths: () => PATHS } as unknown as CursorHookService;
    const [check] = checks({ cursorHooks, readText: async (path) => files[path], listenerPid: async () => ("listener" in over ? over.listener : PID), pid: PID });
    let failure: string | undefined;
    await check?.run({
        moment: "sweep",
        fail: (message) => {
            failure = message;
            return undefined as never;
        },
    });
    return failure;
};

test("a chain that leads back to this daemon, and one it never installed, report nothing", async () => {
    expect(await said()).toBeUndefined();
    expect(await said({ ready: false, listener: undefined })).toBeUndefined();
    expect(await said({ hooks: undefined })).toBeUndefined();
});

test.each([
    ["the hooks file names another daemon's script", { hooks: `node "/elsewhere/intentic-command-guard.mjs" gate` }, "another daemon has taken the hook"],
    ["the script names another daemon's socket", { script: `const SOCKET = "/elsewhere/command-guard.sock";` }, "no longer names this daemon's socket"],
    ["another process answers the socket", { listener: 99 }, "answered by pid 99, not this daemon (pid 4242)"],
    ["nobody answers the socket", { listener: undefined }, "answered by nobody"],
])("a broken link is reported: %s", async (_what, over, words) => {
    expect(await said(over)).toContain(words);
});
