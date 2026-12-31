import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { DisposableStore } from "@intentic/base/lifecycle";
import { DaemonHealthSchema } from "@intentic/sandbox-contract/schemas/system";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import pino from "pino";
import { createApp } from "../app.js";
import { createServices, type Services, servicesTeardown } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { gitOut } from "../harness/route-fakes.testing.js";
import { NO_LOG_FILES } from "../logger.js";
import { createBootTracker } from "../system/boot/boot.js";
import { profileTraits } from "../system/boot/profile.js";
import { declareBootSteps } from "./boot-chain.js";

// The real boot chain over the real services and a workspace of temp roots, with the app in front of it: which requests
// are answered while a step hangs, fails or ends late. As the container's daemon in everything but what the whole
// container shares (its tmux server, its home, its token), which here is the developer's.
const logger = pino({ level: "silent" });
const over: (() => Promise<void> | void)[] = [];

afterEach(async () => {
    unstubAllEnvs();
    jest.restoreAllMocks();
    for (const end of over.splice(0).toReversed()) {
        await end();
    }
});

interface Boot {
    readonly services: Services;
    readonly workspaceRoot: string;
    readonly get: (path: string) => Promise<Response>;
    readonly health: () => Promise<NonNullable<ReturnType<typeof DaemonHealthSchema.parse>["boot"]>>;
    // Runs the chain to its end and opens what is left, as main.ts does.
    readonly run: () => Promise<void>;
}

// `deadlineMs` stands in for every step's own, which are minutes: long enough that on a busy machine only the step a test holds misses it.
const booting = async ({ byArea, deadlineMs }: { readonly byArea: boolean; readonly deadlineMs?: number }): Promise<Boot> => {
    const base = mkdtempSync(join(tmpdir(), "boot-chain-"));
    over.push(() => rmSync(base, { recursive: true, force: true }));
    const [workspaceRoot, historyRoot] = [join(base, "work"), join(base, "history")];
    mkdirSync(join(workspaceRoot, "site"), { recursive: true });
    mkdirSync(historyRoot);
    writeFileSync(join(workspaceRoot, "site", "page.md"), "# Page\n");
    await gitOut(join(workspaceRoot, "site"), "init", "--quiet");
    const config = { ...testConfig, workspaceRoot, historyRoot };
    const services = createServices(config, logger, NO_LOG_FILES);
    over.push(async () => {
        for (const stop of servicesTeardown(services)) {
            await stop();
        }
    });
    const boot = createBootTracker(logger, { byArea, stopGraceMs: 200 });
    const { declare } = boot;
    boot.declare = (steps) => declare(deadlineMs === undefined ? steps : steps.map((step) => ({ ...step, deadlineMs })));
    Object.assign(services, { boot });
    const shutdown = new DisposableStore();
    over.push(async () => void (await shutdown.dispose()));
    const traits = { ...profileTraits(config), containerCapabilities: false };
    const chain = declareBootSteps(
        { config, logger, traits, role: { container: false, roots: true }, services, shutdown, stop: () => undefined },
        { runnerEnv: undefined, sshAgentUp: Promise.resolve(), scratchBack: undefined },
    );
    const app = createApp(services);
    return {
        services,
        workspaceRoot,
        get: async (path) => app.request(path),
        health: async () => {
            const { boot: said } = DaemonHealthSchema.parse(await (await app.request("/health")).json());
            if (said === undefined) {
                throw new Error("/health says nothing of the boot");
            }
            return said;
        },
        run: async () => {
            await chain.run();
            boot.finish();
        },
    };
};

// A git that never answers, first on the PATH of everything this process runs from now on.
const hangGit = (): void => {
    const bin = mkdtempSync(join(tmpdir(), "boot-chain-git-"));
    over.push(() => rmSync(bin, { recursive: true, force: true }));
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexec sleep 600\n");
    chmodSync(join(bin, "git"), 0o755);
    stubEnv("PATH", `${bin}:${process.env["PATH"] ?? ""}`);
};

const PAGE = "/workspace/raw?path=site%2Fpage.md";

// Whether a request has been answered by now, for one that is expected to wait.
const answered = (request: Promise<Response>): Promise<boolean> => Promise.race([request.then(() => true), sleep(300).then(() => false)]);

test("with a git that hangs, files, terminals and settings are answered at once and the rest opens when the step's time is up", async () => {
    const boot = await booting({ byArea: true, deadlineMs: 1_500 });
    hangGit();
    const done = boot.run();
    for (const path of [PAGE, "/workspace/tree", "/system/terminals", "/settings"]) {
        expect({ path, status: (await boot.get(path)).status }).toEqual({ path, status: 200 });
    }
    const agents = boot.get("/agents");
    expect(await answered(agents)).toBe(false);
    expect(await boot.health()).toMatchObject({
        ready: false,
        areas: { files: "open", terminals: "open", settings: "open", agents: "opening", extensions: "opening", automations: "opening" },
    });
    await done;
    expect((await agents).status).toBe(200);
    const { ready, areas, faults } = await boot.health();
    expect(ready).toBe(true);
    expect(areas).toMatchObject({ files: "open", agents: "degraded", automations: "degraded" });
    expect(faults?.[0]).toEqual({
        step: "rootRepo",
        areas: ["agents", "extensions", "automations"],
        why: "“Preparing the workspace repo” did not finish in 2 seconds and was stopped.",
    });
    // A whole boot over real repositories, on a machine that may be running other suites.
}, 60_000);

test("a step that throws leaves its area open without it, and every other as it was", async () => {
    const boot = await booting({ byArea: true });
    jest.spyOn(boot.services.agents, "init").mockRejectedValue(new Error("the registry is not readable"));
    await boot.run();
    const { areas, faults } = await boot.health();
    expect(areas).toMatchObject({ files: "open", settings: "open", extensions: "open", agents: "degraded", automations: "degraded" });
    expect(faults).toEqual([{ step: "agentsRegistry", areas: ["agents", "automations"], why: "“Loading conversations” failed." }]);
    expect((await boot.get("/agents")).status).toBe(200);
    // A whole boot over real repositories, on a machine that may be running other suites.
}, 60_000);

// It moves credentials out of files an agent reads, so nothing that starts one may open beside it.
test("a step that runs on past its time and may not be overtaken keeps its areas closed, with the reason in the answer, until it ends", async () => {
    const boot = await booting({ byArea: true, deadlineMs: 3_000 });
    let end = (): void => undefined;
    jest.spyOn(boot.services, "vaultManifestSecrets").mockImplementation(() => new Promise((resolve) => (end = () => resolve([]))));
    const done = boot.run();
    const refused = await boot.get("/settings");
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("30");
    expect(await refused.json()).toEqual({
        error: "“Securing stored credentials” is still running past its 3 seconds and could not be stopped: an agent started now could read a credential it has not moved yet.",
        reason: "boot",
    });
    expect((await boot.get(PAGE)).status).toBe(200);
    // One conversation's copy of a file is there once the conversations are.
    expect((await boot.get(`${PAGE}&agent=nobody`)).status).toBe(503);
    end();
    await done;
    expect((await boot.get("/settings")).status).toBe(200);
    expect((await boot.health()).areas).toMatchObject({ settings: "open", agents: "open" });
    // A whole boot over real repositories, on a machine that may be running other suites.
}, 60_000);

test("a step that ends after its deadline, and changes nothing by it, is left behind", async () => {
    const boot = await booting({ byArea: true, deadlineMs: 3_000 });
    let end = (): void => undefined;
    jest.spyOn(boot.services.agents, "init").mockImplementation(() => new Promise((resolve) => (end = () => resolve(undefined))));
    await boot.run();
    const before = await boot.health();
    expect(before.areas).toMatchObject({ files: "open", agents: "degraded" });
    end();
    await sleep(20);
    expect(await boot.health()).toEqual(before);
    // A whole boot over real repositories, on a machine that may be running other suites.
}, 60_000);

// The same boot both ways. Off, the first file waits for the last step; on, for a folder to be there.
test("files are answered ahead of the boot by area, and with all the rest of it as today", async () => {
    const firstPage = async (byArea: boolean): Promise<{ readonly fileMs: number; readonly wholeMs: number; readonly gate: boolean | undefined }> => {
        const boot = await booting({ byArea });
        const from = performance.now();
        const done = boot.run().then(() => performance.now() - from);
        const page = await boot.get(PAGE);
        const [fileMs, gate] = [performance.now() - from, boot.services.boot.progress().ready];
        expect(page.status).toBe(200);
        const wholeMs = await done;
        expect(boot.services.boot.progress().faults).toBeUndefined();
        expect(readFileSync(join(boot.workspaceRoot, "site", "page.md"), "utf8")).toBe("# Page\n");
        return { fileMs, wholeMs, gate };
    };
    const [today, byArea] = [await firstPage(false), await firstPage(true)];
    expect(today.gate).toBe(true);
    expect(byArea.gate).toBe(false);
    expect(byArea.fileMs).toBeLessThan(byArea.wholeMs);
    // A whole boot over real repositories, on a machine that may be running other suites.
}, 60_000);
