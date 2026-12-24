import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AutomationRecord } from "../automations/automations-store.js";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { listenerContribution } from "./listener/listener.testing.js";
import { testConfig } from "../env.config.testing.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { extensionProcessIndex, reconcileListenerProcesses, restartListenerProcesses, startAllExtensionProcesses } from "./extension-processes.js";
import { extensionProcessKey } from "../capabilities/extension-dirs.js";

const GATEWAY_KEY = extensionProcessKey("intentic.discord", "gateway");

const discordManifest = {
    publisher: "intentic",
    name: "discord",
    version: "1.0.0",
    engines: { intentic: "^0.2.0" },
    contributes: {
        listener: listenerContribution("discord", ["message"]),
        processes: [{ name: "gateway", command: "node dist/gateway.js", autoStart: true }],
    },
};

const plainManifest = {
    publisher: "acme",
    name: "tool",
    version: "1.0.0",
    engines: { intentic: "^0.2.0" },
    contributes: { processes: [{ name: "watcher", command: "node watch.js", autoStart: true }] },
};

const writeManifest = async (dir: string, body: object): Promise<void> => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(body));
};

// A recording service-supervisor fake + the narrow Services slice the extension-process functions touch.
const fakeServices = (extensionsDir: string, automations: AutomationRecord[], capabilities: Capability[]) => {
    const started: string[] = [];
    const stopped: string[] = [];
    const envs = new Map<string, Readonly<Record<string, string>>>();
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root: mkdtempSync(join(tmpdir(), "ext-proc-work-")) }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        automations: unstubbed<Services["automations"]>("automations", { list: async () => automations }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
        config: { ...testConfig, extensionsDir },
        panelToken: "panel-token",
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", {
            grantFor: (extension) => `ext-token:${extension.id}`,
        }),
        serviceProcesses: unstubbed<Services["serviceProcesses"]>("serviceProcesses", {
            start: async (key, spec) => {
                started.push(key);
                envs.set(key, spec.env ?? {});
            },
            stop: (key) => {
                stopped.push(key);
            },
            portOf: () => undefined,
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, error: () => {} }),
    });
    return { services, started, stopped, envs };
};

const listenerAutomation = (id: string): AutomationRecord => ({
    id,
    trigger: { kind: "listener", provider: "discord" },
    prompt: "p",
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled: true,
    runs: [],
});

const discordConnector: Capability = { id: "discord", kind: "cli", config: { provider: "discord", botToken: "SECRET" } };

test("boot skips a listener extension's autoStart processes while its provider is unwanted", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "intentic.discord"), discordManifest);
    const { services, started } = fakeServices(baked, [], []);
    await startAllExtensionProcesses(services);
    expect(started).toEqual([]);
});

test("boot starts a listener extension's autoStart processes once a connector (or automation) exists", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "intentic.discord"), discordManifest);
    const withConnector = fakeServices(baked, [], [discordConnector]);
    await startAllExtensionProcesses(withConnector.services);
    expect(withConnector.started).toEqual([GATEWAY_KEY]);

    const withAutomation = fakeServices(baked, [listenerAutomation("a")], []);
    await startAllExtensionProcesses(withAutomation.services);
    expect(withAutomation.started).toEqual([GATEWAY_KEY]);
});

test("a non-listener extension's autoStart processes start unconditionally", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "acme.tool"), plainManifest);
    const { services, started } = fakeServices(baked, [], []);
    await startAllExtensionProcesses(services);
    expect(started).toEqual([extensionProcessKey("acme.tool", "watcher")]);
});

// The process's whole daemon credential is its own extension's token: the panel token reaches /secrets-adjacent routes a
// connector has no business with, and never rides into a process's environment.
test("an extension process is started with its extension's own token, never the panel token", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "acme.tool"), plainManifest);
    const { services, envs } = fakeServices(baked, [], []);
    await startAllExtensionProcesses(services);
    const env = envs.get(extensionProcessKey("acme.tool", "watcher")) ?? {};
    expect(env["INTENTIC_EXTENSION_TOKEN"]).toBe("ext-token:acme.tool");
    expect(Object.keys(env)).not.toContain("INTENTIC_PANEL_TOKEN");
    expect(Object.values(env)).not.toContain("panel-token");
});

test("reconcile starts a wanted gateway and stops an unwanted one", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "intentic.discord"), discordManifest);
    const wanted = fakeServices(baked, [], [discordConnector]);
    await reconcileListenerProcesses(wanted.services);
    expect(wanted.started).toEqual([GATEWAY_KEY]);

    // Stop is unconditional on the unwanted side: the supervisor's stop is a no-op for an untracked key, so
    // there is no "is it running" question to get wrong here (the old tmux path had one, and lost to it).
    const unwanted = fakeServices(baked, [], []);
    await reconcileListenerProcesses(unwanted.services);
    expect(unwanted.started).toEqual([]);
    expect(unwanted.stopped).toEqual([GATEWAY_KEY]);
});

test("extensionProcessIndex maps each declared process's panel key to its extension id + process name", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "intentic.discord"), discordManifest);
    await writeManifest(join(baked, "acme.tool"), plainManifest);
    const { services } = fakeServices(baked, [], []);
    const index = await extensionProcessIndex(services);
    expect(index.get(GATEWAY_KEY)).toEqual({ extensionId: "intentic.discord", processName: "gateway" });
    expect(index.get(extensionProcessKey("acme.tool", "watcher"))).toEqual({ extensionId: "acme.tool", processName: "watcher" });
});

// (2026-12-24) After a resume from suspend: a gateway's connection died in it, while a process that holds none, and one
// that was not running, are left as they are.
test("a listener extension's running processes start over, and nobody else's", async () => {
    const baked = mkdtempSync(join(tmpdir(), "ext-proc-baked-"));
    await writeManifest(join(baked, "intentic.discord"), discordManifest);
    await writeManifest(join(baked, "acme.tool"), plainManifest);
    const { services, started, stopped } = fakeServices(baked, [], [discordConnector]);
    let running: readonly string[] = [];
    const restart = (): Promise<void> =>
        restartListenerProcesses({
            ...services,
            serviceProcesses: {
                ...services.serviceProcesses,
                statusOf: (key) => (running.includes(key) ? { key, state: "running", port: 1, restarts: 0, since: 0, cwd: join(baked, "intentic.discord") } : undefined),
            },
        });
    await restart();
    expect([started, stopped]).toEqual([[], []]);
    running = [GATEWAY_KEY, extensionProcessKey("acme.tool", "watcher")];
    await restart();
    expect([started, stopped]).toEqual([[GATEWAY_KEY], [GATEWAY_KEY]]);
});
