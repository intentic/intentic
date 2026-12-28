import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { createApp } from "../app.js";
import { createServices, servicesTeardown } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { clientFor } from "../harness/route-client.testing.js";
import { NO_LOG_FILES } from "../logger.js";

// A secret given as an answer, over the daemon's own door and its real stores: what an editor's masked field sends is held
// under a name of its own, goes nowhere before a person says so, and is never read back.
const base = mkdtempSync(join(tmpdir(), "secret-answer-"));
const [workspaceRoot, historyRoot] = [join(base, "work"), join(base, "history")];
mkdirSync(workspaceRoot);
mkdirSync(historyRoot);
const composed = createServices({ ...testConfig, workspaceRoot, historyRoot }, pino({ level: "silent" }), NO_LOG_FILES);

afterAll(async () => {
    for (const stop of servicesTeardown(composed)) {
        await stop();
    }
    rmSync(base, { recursive: true, force: true });
});

test("needs.keepSecret stores the value under a name of its own, with a host guard that lets it go nowhere unasked", async () => {
    const client = clientFor(createApp(composed));
    const given = { conversationId: "c1", asked: "Give the sudo password for the worker" };

    expect(await client.needs.keepSecret({ ...given, value: "hunter2" })).toEqual({ name: "SUDO_PASSWORD_WORKER" });
    expect(await client.needs.keepSecret({ ...given, value: "hunter3" })).toEqual({ name: "SUDO_PASSWORD_WORKER_2" });

    expect(await composed.sandboxSecrets.all()).toEqual({ SUDO_PASSWORD_WORKER: "hunter2", SUDO_PASSWORD_WORKER_2: "hunter3" });
    expect((await composed.hostGuards()).filter(({ subject }) => subject.startsWith("SUDO_"))).toEqual([
        expect.objectContaining({ subject: "SUDO_PASSWORD_WORKER", guard: true, hosts: [] }),
        expect.objectContaining({ subject: "SUDO_PASSWORD_WORKER_2", guard: true, hosts: [] }),
    ]);
    const listed = JSON.stringify(await client.secrets.list());
    expect([listed.includes("SUDO_PASSWORD_WORKER_2"), listed.includes("hunter")]).toEqual([true, false]);
});

// The need left the card before the turn it wakes had begun: the card flew from Attention to Finished, then to Active.
test("a card whose secret arrives goes from needing it straight to the turn it wakes", async () => {
    const turn = { conversationId: "c2", isolated: false, prompt: "deploy the site", profile: { agent: "claude", harness: "native" } } as const;
    await composed.agents.init();
    await beginTurn(composed.conversations, turn, Date.now());
    await composed.conversations.send("c2", { kind: "settle" }).settled;
    const said = Promise.withResolvers<void>();
    const say = async () => {
        await beginTurn(composed.conversations, turn, Date.now());
        said.resolve();
        return { delivered: "turn" } as const;
    };
    Object.assign(composed, { turns: { ...composed.turns, say } });
    const need = await composed.needs.observe("c2", { kind: "secret", name: "DEPLOY_KEY" }, "The DEPLOY_KEY secret");
    const cards: { readonly status: string | undefined; readonly waits: boolean }[] = [];
    const unsubscribe = composed.agents.subscribe((all) => {
        const card = all.find((agent) => agent.id === "c2");
        cards.push({ status: card?.status, waits: (card?.needs ?? []).length > 0 });
    });
    await composed.needs.provide(need.id, "hunter4", { email: undefined });
    await said.promise;
    unsubscribe();
    expect(cards).toContainEqual({ status: "resuming", waits: false });
    expect(cards).not.toContainEqual({ status: "idle", waits: false });
    expect(cards.at(-1)).toEqual({ status: "running", waits: false });
});
