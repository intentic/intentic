import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionApiVersion } from "@intentic/extension-api";
import { declaredReachOf } from "@intentic/extension-manifest";
import { STATE_DIR } from "@intentic/constants";
import type { AppSourceAnswer } from "@intentic/sandbox-contract/schemas/native-apps";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import { createBackendHostApp } from "../../extensions/backend/backend-host.js";
import { mintCallerAssertion } from "../../extensions/backend/caller-assertion.js";
import { readWorkspaceFile } from "../../workspace/files/workspace-files.js";
import { createNativeApps } from "../native-apps.js";
import { AppRefusal, type AppSource } from "../source.js";
import { createExtensionSources } from "./extension-sources.js";

// An extension declaring an app source (`contributes.appSources`) is asked through the real backend host's door, the
// way the Apps view asks it: its state merges beside the daemon's own sources, a press reaches its handler, a refusal
// comes back in its words, a backend that is down is the source's problem rather than the view's, and an extension
// switched off is no source at all.

const HOST_TOKEN = "host-token";
const EXTENSION = "acme.wine";
const BUNDLE = `export const activateServer = (api) => {
    api.apps.serve({
        state: (places) => {
            globalThis.askedInTest.push(places.map((place) => place.place));
            return {
                listings: [{ id: "discord", name: "Discord", summary: "Chat", category: "chat", mark: { color: "#5865f2" }, builds: ["windows"] }],
                fits: [{ listing: "discord", place: "sandbox", source: "acme.wine", build: "windows", how: "Wine", verdict: "works" }],
                // Not its own: dropped by the daemon.
                installed: [{ key: "debian:gimp", place: "sandbox", source: "debian", build: "linux", name: "GIMP", mark: { color: "#000000" }, running: false, opens: "browsers", removable: true }],
            };
        },
        install: (input) => {
            if (input.listing === "nope") throw new Error("Its installer is no longer published.");
            return { id: "job-1", op: "install", place: input.place, source: "acme.wine", listing: input.listing, name: "Discord", mark: { color: "#5865f2" }, phase: "queued", startedAt: "2026-12-21T12:00:00.000Z", updatedAt: "2026-12-21T12:00:00.000Z" };
        },
        installFile: (input) => ({ id: "job-2", op: "install", place: input.place, source: "acme.wine", name: input.path, mark: { color: "#5865f2" }, phase: "queued", startedAt: "2026-12-21T12:00:00.000Z", updatedAt: "2026-12-21T12:00:00.000Z" }),
        open: () => ({ opens: "browsers", window: "0x2a" }),
        remove: () => { throw new Error("unused"); },
        cancel: () => {},
        fix: (input, { caller }) => ({ conversation: "fix for " + caller?.email + " on " + (input.pick?.model ?? "its job's model") }),
    });
    return { deactivate: () => {} };
};
`;

declare global {
    var askedInTest: unknown[];
}

const quiet = (id: string): AppSource => ({
    id,
    label: id,
    files: [],
    state: async (): Promise<AppSourceAnswer> => ({ listings: [], fits: [], installed: [], jobs: [] }),
    install: async () => {
        throw new Error("unused");
    },
    open: async () => {
        throw new Error("unused");
    },
    remove: async () => {
        throw new Error("unused");
    },
    cancel: async () => undefined,
});

const setup = (raise: () => Promise<void> = async () => undefined) => {
    globalThis.askedInTest = [];
    const root = mkdtempSync(join(tmpdir(), "extension-app-source-"));
    const extensionsDir = join(root, "extensions");
    const dir = join(extensionsDir, EXTENSION);
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
        join(dir, "intentic-extension.json"),
        JSON.stringify({
            publisher: "acme",
            name: "wine",
            version: "1.0.0",
            engines: { intentic: "^2.88.0" },
            server: "dist/server.js",
            contributes: { appSources: { label: "Windows apps", files: [".exe"] }, modelRoles: [{ id: "wine-fix", label: "Wine fixes", explanation: "The agent on an app that did not open.", setup: "medium" }] },
        }),
    );
    writeFileSync(join(dir, "dist/server.js"), BUNDLE);
    let host: { readonly port: number; readonly hostToken: string } | undefined;
    const services = unstubbed<Services>("services", {
        config: { ...testConfig, extensionsDir, historyRoot: join(root, "history") },
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {} }),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", {
            proxyTarget: () => host,
            status: () => ({ state: "starting", extensions: [] }),
        }),
    });
    const apps = createNativeApps({ debian: quiet("debian"), device: quiet("device"), extensions: () => createExtensionSources(services, raise) });
    const startHost = async (): Promise<() => Promise<void>> => {
        const app = await createBackendHostApp({
            port: 0,
            hostToken: HOST_TOKEN,
            daemonUrl: "http://127.0.0.1:1",
            workspaceRoot: root,
            apiVersion: extensionApiVersion,
            extensions: [
                {
                    id: EXTENSION,
                    dir,
                    server: "dist/server.js",
                    bundle: "wine",
                    stateDir: join(root, "state"),
                    cacheDir: join(root, "cache"),
                    daemonToken: "t",
                    daemonPermissions: [],
                    declared: declaredReachOf({}),
                    watchKinds: [],
                    appSource: true,
                },
            ],
        });
        const server = Bun.serve({ port: 0, fetch: app.fetch });
        host = { port: server.port ?? 0, hostToken: HOST_TOKEN };
        return async () => {
            host = undefined;
            await app.drain();
            await server.stop(true);
        };
    };
    const switchOff = (): void => {
        mkdirSync(join(root, STATE_DIR, "config"), { recursive: true });
        writeFileSync(join(root, STATE_DIR, "config", "extension-enablement.json"), JSON.stringify({ [EXTENSION]: false }));
    };
    return { apps, startHost, switchOff };
};

const refusalOf = async (work: Promise<unknown>): Promise<AppRefusal> => {
    try {
        await work;
    } catch (error) {
        if (error instanceof AppRefusal) {
            return error;
        }
        throw error;
    }
    throw new Error("it was not refused");
};

test("its state merges beside the daemon's sources, kept to what it may speak for", async () => {
    const { apps, startHost } = setup();
    const stop = await startHost();
    try {
        const state = await apps.state();
        expect(globalThis.askedInTest).toEqual([["sandbox"]]);
        expect(state.listings.map((listing) => listing.id)).toEqual(["discord"]);
        expect(state.fits).toEqual([
            { listing: "discord", place: "sandbox", source: EXTENSION, build: "windows", how: "Wine", verdict: "works", facts: [], shots: [], recommended: true },
        ]);
        expect(state.installed).toEqual([]);
        expect(state.sources.find((source) => source.source === EXTENSION)).toEqual({ source: EXTENSION, label: "Windows apps", files: [".exe"], fixJob: "wine-fix" });
    } finally {
        await stop();
    }
});

test("a press reaches its handler, a file goes to it by type, and a refusal comes back in its words", async () => {
    const { apps, startHost } = setup();
    const stop = await startHost();
    try {
        const source = await apps.source(EXTENSION);
        expect(await source.install({ listing: "discord", place: "sandbox", source: EXTENSION, build: "windows" })).toMatchObject({ id: "job-1", phase: "queued", fixable: false });
        expect((await apps.sourceOfFile("Downloads/Setup.EXE", "sandbox")).id).toBe(EXTENSION);
        const installing = { file: "/w/Downloads/setup.exe", name: "Setup", say: () => undefined, signal: new AbortController().signal };
        expect(await (await apps.sourceOfFile("Downloads/setup.exe", "sandbox")).installFile?.({ place: "sandbox", path: "Downloads/setup.exe" }, installing)).toMatchObject({ id: "job-2" });
        expect(await (await apps.sourceOfKey({ key: `${EXTENSION}:discord` })).open({ key: `${EXTENSION}:discord` })).toEqual({ opens: "browsers", window: "0x2a" });
        const refused = await refusalOf(source.install({ listing: "nope", place: "sandbox", source: EXTENSION, build: "windows" }));
        expect(refused.kind).toBe("refused");
        expect(refused.message).toBe("Its installer is no longer published.");
        // It starts its own agent, told who pressed and the model the button was put on.
        const presser = async (extension: string) => mintCallerAssertion({ config: testConfig }, extension, { kind: "person", email: "guest@example.com", tier: "writer" }, undefined);
        const ownStart = () => Promise.reject(new Error("an extension starts its own"));
        expect(await source.fix?.({ key: `${EXTENSION}:discord` }, ownStart, presser)).toEqual({ conversation: "fix for guest@example.com on its job's model" });
        expect(await source.fix?.({ key: `${EXTENSION}:discord`, pick: { agent: "codex", model: "gpt-5" } }, ownStart, presser)).toEqual({ conversation: "fix for guest@example.com on gpt-5" });
    } finally {
        await stop();
    }
});

test("the sandbox's desktop is up before an install here, whatever became of it, and not for one on a computer", async () => {
    let raised = 0;
    const { apps, startHost } = setup(async () => {
        raised += 1;
        throw new Error("no display");
    });
    const stop = await startHost();
    try {
        const source = await apps.source(EXTENSION);
        await source.install({ listing: "discord", place: "device:ada-pc", source: EXTENSION, build: "windows" });
        await apps.state();
        expect(raised).toBe(0);
        expect(await source.install({ listing: "discord", place: "sandbox", source: EXTENSION, build: "windows" })).toMatchObject({ id: "job-1" });
        const installing = { file: "/w/Downloads/setup.exe", name: "Setup", say: () => undefined, signal: new AbortController().signal };
        expect(await source.installFile?.({ place: "sandbox", path: "Downloads/setup.exe" }, installing)).toMatchObject({ id: "job-2" });
        expect(raised).toBe(2);
    } finally {
        await stop();
    }
});

test("a backend that is down is the source's problem, and the rest still draw", async () => {
    const { apps } = setup();
    const state = await apps.state();
    expect(state.listings).toEqual([]);
    expect(state.sources.find((source) => source.source === EXTENSION)?.problem).toBe("Windows apps cannot answer now: extension backends are starting.");
    expect(state.sources.map((source) => source.source)).toEqual(["debian", "device", EXTENSION]);
});

test("an extension switched off is no source at all", async () => {
    const { apps, switchOff } = setup();
    switchOff();
    expect((await apps.state()).sources.map((source) => source.source)).toEqual(["debian", "device"]);
    expect((await refusalOf(apps.source(EXTENSION))).kind).toBe("unknown");
});
