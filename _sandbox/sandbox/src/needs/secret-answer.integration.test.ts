import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { createApp } from "../app.js";
import { createServices, servicesTeardown } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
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
