import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AutomationRecord } from "../automations/automations-store.js";
import type { Services } from "../composition.js";
import { unstubbed } from "@intentic/testing";
import { listenerContribution } from "./listener/listener.testing.js";
import { testConfig } from "../env.config.testing.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { bakedExtensions, writeExtension } from "./extensions-slice.testing.js";
import { extensionProcessIndex, reconcileListenerProcesses, restartListenerProcesses, startAllExtensionProcesses, stopPendingExtensionProcesses } from "./extension-processes.js";
import { extensionProcessKey, workspaceExtensionsRoot } from "../capabilities/extension-dirs.js";

const GATEWAY_KEY = extensionProcessKey("intentic.discord", "gateway");

const WATCHER_KEY = extensionProcessKey("acme.tool", "watcher");

// A listener extension, whose gateway runs only while its provider is wanted, and one that listens to nothing.
const baked = bakedExtensions({
    discord: {
        publisher: "intentic",
        contributes: {
            listener: listenerContribution("discord", ["message"]),
            processes: [{ name: "gateway", command: "node dist/gateway.js", autoStart: true }],
        },
    },
    tool: { contributes: { processes: [{ name: "watcher", command: "node watch.js", autoStart: true }] } },
    "pad-lock": { contributes: { processes: [{ name: "run", command: "node run.js" }] } },
});

// A recording service-supervisor fake + the narrow Services slice the extension-process functions touch.
const fakeServices = (capabilities: Capability[] = [], automations: AutomationRecord[] = []) => {
    const running: string[] = [];
    const statusOf = (key: string) => (running.includes(key) ? { key, state: "running" as const, port: 1, restarts: 0, since: 0, cwd: join(baked, "discord") } : undefined);
    const started: string[] = [];
    const stopped: string[] = [];
    const envs = new Map<string, Readonly<Record<string, string>>>();
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root: mkdtempSync(join(tmpdir(), "ext-proc-work-")) }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        automations: unstubbed<Services["automations"]>("automations", { list: async () => automations }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => capabilities }),
        config: { ...testConfig, extensionsDir: baked, historyRoot: mkdtempSync(join(tmpdir(), "ext-proc-history-")) },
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
            listeningPortOf: async () => undefined,
            statusOf,
            list: () => running.flatMap((key) => statusOf(key) ?? []),
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, error: () => {} }),
    });
    return { services, started, stopped, running, envs };
};

const LISTENING: AutomationRecord = {
    id: "a",
    trigger: { kind: "listener", provider: "discord" },
    prompt: "p",
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled: true,
    runs: [],
};
const CONNECTOR: Capability = { id: "discord", kind: "cli", config: { provider: "discord", botToken: "SECRET" } };

test.each<[string, Parameters<typeof fakeServices>, string[]]>([
    ["nothing wants a listener's provider, so its gateway waits", [], [WATCHER_KEY]],
    ["a connector wants it", [[CONNECTOR]], [WATCHER_KEY, GATEWAY_KEY]],
    ["an automation wants it", [[], [LISTENING]], [WATCHER_KEY, GATEWAY_KEY]],
])("boot starts the autoStart processes: %s", async (_name, wanting, keys) => {
    const { services, started } = fakeServices(...wanting);
    await startAllExtensionProcesses(services);
    expect(started.toSorted()).toEqual(keys);
});

// The process's whole daemon credential is its own extension's token: the panel token reaches /secrets-adjacent routes a
// connector has no business with, and never rides into a process's environment. The old variable is a compatibility
// alias for gateways published before the rename, carrying the same narrow token rather than the panel credential.
test("an extension process gets its own token under both names, never the panel token", async () => {
    const { services, envs } = fakeServices();
    await startAllExtensionProcesses(services);
    const env = envs.get(WATCHER_KEY) ?? {};
    expect(env["INTENTIC_EXTENSION_TOKEN"]).toBe("ext-token:acme.tool");
    expect(env["INTENTIC_PANEL_TOKEN"]).toBe("ext-token:acme.tool");
    expect(Object.values(env)).not.toContain("panel-token");
});

test("reconcile starts a wanted gateway and stops an unwanted one, leaving other processes alone", async () => {
    const wanted = fakeServices([CONNECTOR]);
    await reconcileListenerProcesses(wanted.services);
    expect([wanted.started, wanted.stopped]).toEqual([[GATEWAY_KEY], []]);
    const unwanted = fakeServices();
    await reconcileListenerProcesses(unwanted.services);
    expect([unwanted.started, unwanted.stopped]).toEqual([[], [GATEWAY_KEY]]);
});

test("extensionProcessIndex maps each declared process's panel key to its extension id + process name", async () => {
    expect(Object.fromEntries(await extensionProcessIndex(fakeServices().services))).toEqual({
        [GATEWAY_KEY]: { extensionId: "intentic.discord", processName: "gateway" },
        [WATCHER_KEY]: { extensionId: "acme.tool", processName: "watcher" },
        [extensionProcessKey("acme.pad-lock", "run")]: { extensionId: "acme.pad-lock", processName: "run" },
    });
});

// (2026-12-24) After a resume from suspend: a gateway's connection died in it, while a process that holds none, and one
// that was not running, are left as they are.
test("a listener extension's running processes start over, and nobody else's", async () => {
    const { services, started, stopped, running } = fakeServices([CONNECTOR]);
    await restartListenerProcesses(services);
    expect([started, stopped]).toEqual([[], []]);
    running.push(GATEWAY_KEY, WATCHER_KEY);
    await restartListenerProcesses(services);
    expect([started, stopped]).toEqual([[GATEWAY_KEY], [GATEWAY_KEY]]);
});

test("a workspace extension waiting for approval keeps nothing running, a process it no longer declares included, and takes nobody else's", async () => {
    const { services, stopped, running } = fakeServices();
    writeExtension(join(workspaceExtensionsRoot(services.workspace.root), "pad"), { name: "pad", contributes: { processes: [{ name: "now", command: "node now.js" }] } });
    const mine = [extensionProcessKey("acme.pad", "now"), extensionProcessKey("acme.pad", "before")];
    // Its key starts as the waiting one's do.
    running.push(...mine, extensionProcessKey("acme.pad-lock", "run"));
    await stopPendingExtensionProcesses(services);
    expect(stopped).toEqual(mine);
});
