import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GatewayCtx, ListenerMessage } from "@intentic/connector-runtime";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Graph } from "./graph.js";
import { account, httpQueue } from "./testing.js";
import { watchMail } from "./watch.js";

let dir = "";
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "m365-watch-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

const link = (name: string): string => `https://graph.microsoft.com/v1.0/${name}`;
const PROFILE = { body: { mail: "me@example.org" } };
// What Graph answers of one mail's own headers, read before the mail is told.
const HEADERS = { body: { internetMessageHeaders: [] } };

// One watcher over a queue of Graph answers, its first poll run at once; `refuse` names a message the daemon turns away.
const watching = async (answers: Parameters<typeof httpQueue>[0], refuse: (id: string) => boolean) => {
    const heard: string[] = [];
    const warned: string[] = [];
    const ctx: GatewayCtx = {
        api: unstubbed<GatewayCtx["api"]>("api", { stateDir: dir }),
        unsent: unstubbed<GatewayCtx["unsent"]>("unsent", {}),
        daemon: unstubbed<GatewayCtx["daemon"]>("daemon", {
            dispatch: async (message: ListenerMessage) => {
                if (refuse(message.id)) {
                    throw new Error("the daemon is restarting");
                }
                heard.push(message.id);
            },
        }),
        workspaceRoot: dir,
        log: { info: () => {}, warn: (_fields: object, line: string) => warned.push(line), error: () => {} },
    };
    const watcher = await watchMail(ctx, new Graph(account, async () => "token", httpQueue(answers).http), () => {});
    return { heard, warned, watcher };
};

const marked = async (): Promise<unknown> => {
    const [file] = await readdir(dir);
    return file === undefined ? undefined : JSON.parse(await readFile(join(dir, file), "utf8"));
};

test("a message the daemon turned away is told on the next poll, and the ones before it are not told again", async () => {
    const mails = [
        { id: "third", receivedDateTime: "2026-12-01T10:03:00Z" },
        { id: "first", receivedDateTime: "2026-12-01T10:01:00Z" },
        { id: "second", receivedDateTime: "2026-12-01T10:02:00Z" },
    ];
    const baseline = await watching([PROFILE, { body: { value: [{ id: "old" }], "@odata.deltaLink": link("c1") } }], () => false);
    await waitFor(async () => expect(await marked()).toEqual({ cursor: link("c1") }), SETTLES);
    baseline.watcher.stop();
    expect(baseline.heard).toEqual([]);

    const failing = await watching([PROFILE, { body: { value: mails, "@odata.deltaLink": link("c2") } }, HEADERS, HEADERS], (id) => id === "second");
    await waitFor(() => expect(failing.warned).toHaveLength(1), SETTLES);
    failing.watcher.stop();
    expect(failing.heard).toEqual(["first"]);
    expect(await marked()).toEqual({ cursor: link("c1"), told: ["first"] });

    const again = await watching([PROFILE, { body: { value: mails, "@odata.deltaLink": link("c2") } }, HEADERS, HEADERS], () => false);
    await waitFor(async () => expect(await marked()).toEqual({ cursor: link("c2") }), SETTLES);
    again.watcher.stop();
    expect(again.heard).toEqual(["second", "third"]);
});
