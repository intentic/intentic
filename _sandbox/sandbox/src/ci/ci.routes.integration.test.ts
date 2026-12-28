import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { CiFailure } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { waitFor } from "@intentic/testing/bun";
import { fileCapabilitiesStore } from "../capabilities/capabilities-store.js";
import { writeExtensionEnablement } from "../capabilities/extension-inventory/extension-enablement.js";
import { contextAs, type OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { extensionThatStarted } from "../extensions/runtime/extension-conversations.js";
import { fileCiStore } from "./ci-store.js";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { createCiRoutes } from "./ci.routes.js";
import { mainLinesClaimed } from "./main-line-claims.js";
import type { FetchFn } from "../forge/http.js";
import { handOverRepair } from "./repair-hand-over.js";
import { ciWorkspace } from "./ci.testing.js";
import { createRunsCache } from "./runs-cache.js";
import { type Actor, personActor, toolActor } from "../auth/actor.js";

/* CI ingestion's routes: what the forges report, and the forge reads the pipelines extension's backend asks of the
   core's clients. (2026-11-26) What a Fix press starts, and main's failures on the runs list, are that backend's own
   (_extensions/pipelines/src/server), and tested there. */

const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/ci/runs", actor: toolActor("loopback") };

const RUN_ID = 41;

const JOBS = { jobs: [{ id: 7, name: "onboarding", conclusion: "failure", status: "completed", html_url: null, steps: [{ name: "Run onboarding tier", conclusion: "failure" }] }] };

const harness = async (over: Partial<Services> = {}) => {
    const { root, capabilities, ciStore } = await ciWorkspace();
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        capabilities,
        ciRuns: createRunsCache(20_000),
        ciStore,
        ciHooks: unstubbed<Services["ciHooks"]>("ciHooks", { warnings: () => new Map([["web", { reason: "no admin rights", recipe: "secret s3cret" }]]) }),
        // Loopback: no identities, so the caller is the owner.
        auth: undefined,
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
        ...over,
    });
    const fetchFn: FetchFn = (async (url: string) =>
        String(url).includes("/logs") ? new Response("Error: P1001: Can't reach database server") : new Response(JSON.stringify(JOBS))) as unknown as FetchFn;
    return { routes: createCiRoutes(services, fetchFn), services };
};

// The recipe carries the webhook secret: a viewer, or a program, may see why a hook is off but not how to sign one.
test("a hook's recipe is told to an operator alone", async () => {
    const signedIn = await harness({ auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}) });
    signedIn.services.ciRuns.replace([]);
    const reposFor = async (caller: Actor) => (await call(signedIn.routes.runs, undefined, { context: contextAs(caller, context) })).repos;
    const personAt = (tier: "writer" | "maintainer") => personActor({ email: `${tier}@example.com`, tier, methods: ["host"] });
    for (const caller of [toolActor("panel"), personAt("writer")]) {
        const [repo] = await reposFor(caller);
        expect(repo).toMatchObject({ repo: "web", hookWarning: "no admin rights" });
        expect(repo).not.toHaveProperty("hookRecipe");
    }
    expect((await reposFor(personAt("maintainer")))[0]?.hookRecipe).toBe("secret s3cret");
});

// What main's fix agent reads of a failure, asked of the forge through the core's client: its failed jobs with the steps
// that failed them, a job's whole log, and which branch is the repository's main line.
test("the forge reads answer a run's failed jobs, a job's log and each repository's main line", async () => {
    const { routes } = await harness();
    expect(await call(routes.failedSteps, { repo: "web", runId: RUN_ID }, { context })).toEqual({
        steps: [{ job: "onboarding", id: 7, step: "Run onboarding tier", steps: ["Run onboarding tier"] }],
    });
    expect((await call(routes.jobLog, { repo: "web", jobId: 7 }, { context })).log).toContain("P1001");
    // Nothing has said which branch is the default yet: both usual names stand in.
    expect(await call(routes.mainLines, undefined, { context })).toEqual({
        lines: [{ repo: "web", host: "github", project: "acme/web", branches: ["main", "master"], named: false, concluded: [] }],
    });
    await expect(call(routes.failedSteps, { repo: "nowhere", runId: RUN_ID }, { context })).rejects.toThrow("no CI project mapped");
});

// The claim and the hand-over are an extension's alone: a person's or a program's request carries no extension token.
test("claiming main lines and taking main's repair over refuse a caller that is no extension", async () => {
    const { routes } = await harness();
    await expect(call(routes.claimMainLines, { claimed: true }, { context })).rejects.toThrow("only an extension's own token");
    await expect(call(routes.handOverRepair, undefined, { context })).rejects.toThrow("only an extension's own token");
});

// An extension switched on, built in under `extensionsDir`.
const PIPELINES_MANIFEST = {
    publisher: "intentic",
    name: "pipelines",
    version: "1.0.0",
    engines: { intentic: "^2.56.0" },
    contributes: { settings: [{ key: "pushFixes", title: "Push main's fixes", type: "boolean", default: true }] },
};

const extensionHost = async (root: string, enabled: boolean) => {
    const extensionsDir = join(root, "builtin");
    await mkdir(join(extensionsDir, "pipelines"), { recursive: true });
    await writeFile(join(extensionsDir, "pipelines", "intentic-extension.json"), JSON.stringify(PIPELINES_MANIFEST));
    const capabilities = fileCapabilitiesStore(join(root, STATE_DIR, "config", "capabilities.json"));
    await writeExtensionEnablement(root, "intentic.pipelines", enabled);
    return {
        workspace: { root },
        files: { read: (path: string) => readFile(path, "utf8").catch(() => undefined) },
        capabilities,
        config: { extensionsDir, historyRoot: join(root, "history") },
    };
};

// (2026-11-26) While a switched-on extension claims main lines, a main line's failure is its fix agent's alone; a claim
// whose extension is off holds nothing.
test("a claim on main lines holds only while its extension is switched on", async () => {
    const root = mkdtempSync(join(tmpdir(), "ci-claims-"));
    const ciStore = fileCiStore(join(root, "ci.json"));
    const on = await extensionHost(root, true);
    expect(await mainLinesClaimed({ ...on, ciStore })).toBe(false);
    await ciStore.claimMainLines("intentic.pipelines", true, 1);
    expect(await mainLinesClaimed({ ...on, ciStore })).toBe(true);
    // Switched off, its claim stands in the store and holds nothing.
    const off = await extensionHost(root, false);
    expect(await mainLinesClaimed({ ...off, ciStore })).toBe(false);
    await ciStore.claimMainLines("intentic.pipelines", false, 2);
    expect(await mainLinesClaimed({ ...on, ciStore })).toBe(false);
});

// The update that moved main's fix agent out: what the daemon kept reaches the extension (the store's half is
// ci-store.integration.test.ts's), and the agents named in it become the extension's to hear.
test("the hand-over gives the extension the runs of every fix agent it names, once", async () => {
    const root = mkdtempSync(join(tmpdir(), "ci-hand-over-"));
    const ciPath = join(root, "ci.json");
    const failure: CiFailure = {
        since: 1,
        findings: [],
        decisions: [{ kind: "fix-up", conversationId: "ci-fix-web-40", at: 1 }],
        firstRunId: 40,
        runId: 41,
        count: 2,
        workflows: {},
        spans: {},
        heard: [],
        turns: 2,
        changed: false,
    };
    await writeFile(ciPath, JSON.stringify({ secret: "s", conclusions: {}, failures: { "web\nmain": failure }, ownerSteps: { "ci-fix-web-39": { step: "Fill it.", at: 3 } } }));
    const services = { ciStore: fileCiStore(ciPath), config: unstubbed<Services["config"]>("config", { historyRoot: root }) };
    expect(await handOverRepair(services, "intentic.pipelines", 5)).toMatchObject({ failures: { "web\nmain": failure } });
    expect(await extensionThatStarted(root, "ci-fix-web-40")).toBe("intentic.pipelines");
    expect(await extensionThatStarted(root, "ci-fix-web-39")).toBe("intentic.pipelines");
    expect(await handOverRepair(services, "intentic.pipelines", 6)).toEqual({ failures: {}, passes: {}, fleetReruns: {}, ownerSteps: {} });
});

// Boards asking at once used to ask the vendor once each. They share one call per project now, joined only while it began
// within the cache's TTL; once it has landed, the picture it filled is what the next board reads.
test("boards that find the runs stale together share one vendor call per project, but never one older than the cache's TTL", async () => {
    const { services } = await harness();
    let lists = 0;
    const releases: (() => void)[] = [];
    const fetchFn: FetchFn = async () => {
        lists += 1;
        await new Promise<void>((resolve) => releases.push(resolve));
        return new Response(JSON.stringify({ workflow_runs: [] }));
    };
    const routes = createCiRoutes(services, fetchFn);
    const board = () => call(routes.runs, undefined, { context });

    const boards = [board(), board(), board()];
    await waitFor(() => expect(lists).toBe(1));
    releases.shift()?.();
    await Promise.all(boards);
    await board();
    expect(lists).toBe(1);

    jest.useFakeTimers();
    try {
        jest.setSystemTime(Date.now() + 30_000);
        const slow = board();
        await waitFor(() => expect(lists).toBe(2));
        jest.setSystemTime(Date.now() + 20_001);
        const late = board();
        await waitFor(() => expect(lists).toBe(3));
        for (const release of releases.splice(0)) {
            release();
        }
        await Promise.all([slow, late]);
    } finally {
        jest.useRealTimers();
    }
});

// The board waited out its forges on every opening more than twenty seconds after the last.
test("a board opened on a stale picture is answered with it at once, and told when the forge says something else", async () => {
    const { services } = await harness();
    const news: string[] = [];
    const stop = onRuntimeChange((domains) => news.push(...domains));
    const listed = (id: number): object => ({ id, html_url: "", head_branch: "main", head_sha: "abc", status: "completed", conclusion: "success", created_at: "2026-12-26T10:00:00Z" });
    const asked: ((response: Response) => void)[] = [];
    const fetchFn: FetchFn = () => new Promise((resolve) => asked.push(resolve));
    const say = async (...runs: object[]): Promise<void> => {
        await waitFor(() => expect(asked).toHaveLength(1));
        asked.shift()?.(Response.json({ workflow_runs: runs }));
    };
    const routes = createCiRoutes(services, fetchFn);
    const board = async (): Promise<number[]> => (await call(routes.runs, undefined, { context })).runs.map((run) => run.runId);
    const first = board();
    await say(listed(1));
    expect(await first).toEqual([1]);

    const now = jest.spyOn(Date, "now");
    try {
        const later = Date.now() + 60_000;
        now.mockReturnValue(later);
        expect(await board()).toEqual([1]);
        expect(news).not.toContain("ci");
        await say(listed(1), listed(2));
        await waitFor(() => expect(news).toContain("ci"));
        expect((await board()).toSorted()).toEqual([1, 2]);
        expect(asked).toHaveLength(0);

        // Nothing new: nobody is asked to read again.
        news.length = 0;
        now.mockReturnValue(later + 60_000);
        await board();
        await say(listed(1), listed(2));
        await waitFor(() => expect(services.ciRuns.sweep()?.map((run) => run.runId).toSorted()).toEqual([1, 2]));
        expect(news).not.toContain("ci");
    } finally {
        now.mockRestore();
        stop();
    }
});
