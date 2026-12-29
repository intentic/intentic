import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXTENSION_TOKEN_HEADER } from "@intentic/sandbox-contract/headers";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { ExtensionGrant } from "../auth/grants.js";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { createSettingsRoutes } from "./settings.routes.js";
import { toolActor } from "../auth/actor.js";

// (2026-12-21) POST /settings/model-roles/own: an extension arranging a job it declares itself. The pipelines extension
// asks it once, when main's CI repair became a job of its own (`pipeline-repair`, split from `pipeline-fix`): beside the
// job its work ran as, so a sandbox that placed its jobs keeps main repaired, or off the ladder for an owner who had
// switched repairs off. The door must never be a way onto a rung, or at a job, the owner gave that extension none of.

const GRANTS = new Map<string, ExtensionGrant>([
    ["fixes-token", { id: "acme.fixes", permissions: [] }],
    ["other-token", { id: "acme.other", permissions: [] }],
]);

const job = (id: string) => ({ id, label: id, explanation: `What ${id} does.`, icon: "wrench", setup: "high" });

const harness = (initial: Partial<SandboxSettings> = {}) => {
    const root = mkdtempSync(join(tmpdir(), "own-job-"));
    const extensionsDir = join(root, "extensions");
    const write = (name: string, roles: readonly ReturnType<typeof job>[]): void => {
        mkdirSync(join(extensionsDir, name), { recursive: true });
        writeFileSync(
            join(extensionsDir, name, "intentic-extension.json"),
            JSON.stringify({ publisher: "acme", name, version: "1.0.0", engines: { intentic: "^2.89.0" }, contributes: { modelRoles: roles } }),
        );
    };
    write("fixes", [job("acme-fix"), job("acme-repair")]);
    write("other", [job("other-job")]);
    const sandboxSettings = memorySettingsStore(initial);
    let writes = 0;
    sandboxSettings.onSet(() => {
        writes += 1;
    });
    const services = unstubbed<Services>("services", {
        config: { ...testConfig, extensionsDir, historyRoot: join(root, "history") },
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        automations: unstubbed<Services["automations"]>("automations", { list: async () => [] }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [] }),
        extensionBackend: unstubbed<Services["extensionBackend"]>("extensionBackend", { verifyExtensionToken: (presented) => GRANTS.get(presented) }),
        orgPolicy: unstubbed<Services["orgPolicy"]>("orgPolicy", { current: async () => undefined }),
        audit: unstubbed<Services["audit"]>("audit", { adoptSettings: async () => {} }),
        sandboxSettings,
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    const routes = createSettingsRoutes(services);
    const as = (token?: string) => {
        const context: OrpcContext = { headers: new Headers(token === undefined ? {} : { [EXTENSION_TOKEN_HEADER]: token }), method: "POST", url: "/settings/model-roles/own", actor: toolActor("extension") };
        return { context };
    };
    return { routes, as, placed: async () => (await services.sandboxSettings.get()).roleSetups, writes: () => writes };
};

test("a job put beside another of the same extension goes on the setup that one is on", async () => {
    const { routes, as, placed } = harness({ roleSetups: { "commit-message": "low", "acme-fix": "medium" } });
    await expect(call(routes.ownJob, { job: "acme-repair", beside: "acme-fix" }, as("fixes-token"))).resolves.toEqual({ on: "medium" });
    expect(await placed()).toEqual({ "commit-message": "low", "acme-fix": "medium", "acme-repair": "medium" });
    // And the served jobs say so, which is what the extension's backend reads before it starts the job unasked.
    const served = (await call(routes.modelRoles, undefined, as())).roles;
    expect(served.find((role) => role.id === "acme-repair")?.on).toBe("medium");
});

test("in a sandbox that never placed its jobs, beside writes nothing and the job is on its suggestion", async () => {
    const { routes, as, placed, writes } = harness();
    await expect(call(routes.ownJob, { job: "acme-repair", beside: "acme-fix" }, as("fixes-token"))).resolves.toEqual({ on: "high" });
    expect(await placed()).toBeUndefined();
    expect(writes()).toBe(0);
});

test("beside a job that is on none, the job is on none", async () => {
    const { routes, as, placed, writes } = harness({ roleSetups: { "commit-message": "low" } });
    await expect(call(routes.ownJob, { job: "acme-repair", beside: "acme-fix" }, as("fixes-token"))).resolves.toEqual({});
    expect(await placed()).toEqual({ "commit-message": "low" });
    expect(writes()).toBe(0);
});

test("taken off the ladder, the job is on none and every other job stays where it ran", async () => {
    const never = harness();
    await expect(call(never.routes.ownJob, { job: "acme-repair" }, never.as("fixes-token"))).resolves.toEqual({});
    const written = await never.placed();
    expect(written).not.toHaveProperty("acme-repair");
    // Written down now, each on its suggestion: the other extension's job and the sandbox's own included.
    expect(written).toMatchObject({ "acme-fix": "high", "other-job": "high", "commit-message": "low" });

    const placed = harness({ roleSetups: { "acme-fix": "medium", "acme-repair": "medium", "other-job": "low" } });
    await call(placed.routes.ownJob, { job: "acme-repair" }, placed.as("fixes-token"));
    expect(await placed.placed()).toEqual({ "acme-fix": "medium", "other-job": "low" });
});

test("an extension arranges only the jobs it declares itself, and nobody without an extension's token does", async () => {
    const { routes, as, placed, writes } = harness({ roleSetups: { "acme-fix": "medium", "other-job": "low" } });
    // Another extension's job, taken off or moved.
    await expect(call(routes.ownJob, { job: "other-job" }, as("fixes-token"))).rejects.toThrow("only the jobs it declares itself");
    // Its own job onto the rung another extension's job is on.
    await expect(call(routes.ownJob, { job: "acme-repair", beside: "other-job" }, as("fixes-token"))).rejects.toThrow("only the jobs it declares itself");
    // The sandbox's own job, and one nobody declares.
    await expect(call(routes.ownJob, { job: "commit-message" }, as("fixes-token"))).rejects.toThrow("only the jobs it declares itself");
    await expect(call(routes.ownJob, { job: "no-such-job" }, as("fixes-token"))).rejects.toThrow("only the jobs it declares itself");
    // A person, a panel, an agent: no extension token.
    await expect(call(routes.ownJob, { job: "acme-repair" }, as())).rejects.toThrow("only an extension's own token");
    await expect(call(routes.ownJob, { job: "acme-repair" }, as("stolen-or-stale"))).rejects.toThrow("only an extension's own token");
    expect(await placed()).toEqual({ "acme-fix": "medium", "other-job": "low" });
    expect(writes()).toBe(0);
});
