import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import type { FetchFn } from "../forge/http.js";
import { ciWaking, ciWorkspace, heardCiFeed } from "./ci.testing.js";
import { createCiPoller } from "./poller.js";

/* The fallback path: a repo whose webhook could NOT be registered still wakes its `ci` automations. */

const heardFeed = heardCiFeed();

// The push half, recorded rather than fed to a live /events feed, which would start the runtime sampler.
const published: string[] = [];
jest.doMock("../seams/runtime-feed.js", () => ({ publishRuntimeChange: (...domains: string[]) => published.push(...domains) }));

const run = (id: number, conclusion: string | null, branch = "main", status = "completed") => ({
    id,
    head_branch: branch,
    head_sha: `sha${id}`,
    status,
    conclusion,
    html_url: `https://github.com/acme/web/actions/runs/${id}`,
    created_at: "2026-07-29T10:00:00Z",
    updated_at: "2026-07-29T10:02:00Z",
    actor: { login: "alice" },
});

// `hooks.unwired` is what the hook reconciler warns of; `hooks.pass()` ends one of its passes.
const harness = async (unwired = true) => {
    const listeners = new Set<() => void>();
    const hooks = { unwired, pass: () => listeners.forEach((listener) => listener()) };
    const { services, prompts } = await ciWaking(await ciWorkspace(), {}, {
        ciHooks: unstubbed<Services["ciHooks"]>("ciHooks", {
            warnings: () => new Map(hooks.unwired ? [["web", { reason: "no public URL" }]] : []),
            onPass: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        }),
    });
    // What the forge lists, whether it refuses the token, and how often it was asked.
    const forge = { runs: [run(1, "success")], refusing: false, asked: 0 };
    const fetchFn = (async (url: string) => {
        forge.asked += 1;
        if (forge.refusing) {
            return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
        }
        return new Response(JSON.stringify(String(url).includes("/jobs") ? { jobs: [{ id: 1, name: "lint", conclusion: "failure" }] } : { workflow_runs: forge.runs }));
    }) as unknown as FetchFn;
    const clock = { at: 1_000_000 };
    // Jitter pinned to the top of its range, so a refused token's pause is each rung's whole ceiling.
    return { services, prompts, hooks, forge, clock, poller: createCiPoller(services, fetchFn, 60_000, () => clock.at, () => 1) };
};

test("the first pass adopts what is there in silence; each run that ends after it is announced as its webhook would be", async () => {
    const { services, prompts, poller, forge } = await harness();
    services.ciRuns.replace([]);
    published.length = 0;
    heardFeed.length = 0;
    await poller.poll();
    expect([prompts, published, heardFeed]).toEqual([[], [], []]);

    forge.runs = [run(3, "success"), run(2, "failure"), run(1, "success")];
    await poller.poll();
    await waitFor(() => expect(prompts).toHaveLength(1), SETTLES);
    // Oldest first, against the conclusion the adopted run left: broken, then fixed.
    for (const said of ["pipeline_failed", "pipeline_broken", "pipeline_fixed", `"lint"`]) {
        expect(prompts[0]).toContain(said);
    }
    expect(await services.ciStore.announcedRuns("web")).toEqual([3, 2, 1]);
    expect(services.ciRuns.sweep()).toMatchObject([
        { runId: 3, status: "success" },
        { runId: 2, status: "failed", failedJobs: ["lint"] },
    ]);
    expect(published).toContain("ci");
    expect(heardFeed).toMatchObject([{ run: { runId: 2, status: "failed" } }, { run: { runId: 3, status: "success" } }]);
    await poller.poll();
    expect(heardFeed).toHaveLength(2);
});

// Where no job webhook is live, the poller is how main's fix agent hears a job fail before its run ends.
test("a main line's run still going puts each job it already failed on the CI feed", async () => {
    const { poller, forge } = await harness();
    forge.runs = [run(3, null, "main", "in_progress"), run(4, null, "agent/x", "in_progress"), run(1, "success")];
    await poller.poll();
    heardFeed.length = 0;
    await poller.poll();
    expect(heardFeed).toEqual([
        {
            kind: "job",
            repo: "web",
            host: "github",
            project: "acme/web",
            runId: 3,
            job: "lint",
            branch: "main",
            sha: "sha3",
            status: "failed",
            url: "https://github.com/acme/web/actions/runs/3",
            failed: { jobId: 1 },
        },
    ]);
});

// A revoked token used to be asked, and logged as refused, every pass for hours.
test("a refused token is asked again only after a pause that grows, and a new token ends the pause", async () => {
    const { services, poller, forge, clock } = await harness();
    forge.refusing = true;
    const askedAfter = async (ms: number): Promise<number> => {
        clock.at += ms;
        await poller.poll();
        return forge.asked;
    };
    expect(await askedAfter(0)).toBe(1);
    expect(await askedAfter(120_000)).toBe(1);
    expect(await askedAfter(120_000)).toBe(2);
    expect(await askedAfter(240_000)).toBe(2);
    await services.capabilities.upsert({ id: "github", kind: "cli", config: { provider: "github", token: "T2" } });
    forge.refusing = false;
    expect(await askedAfter(0)).toBe(3);
});

test("the poll runs only while a hook pass leaves a repo unwired", async () => {
    const { poller, forge, hooks } = await harness(false);
    jest.useFakeTimers();
    try {
        poller.start();
        await advanceTimersByTimeAsync(5 * 60_000);
        expect(forge.asked).toBe(0);
        hooks.unwired = true;
        hooks.pass();
        await waitFor(() => expect(forge.asked).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(60_000);
        await waitFor(() => expect(forge.asked).toBe(2), SETTLES);
        hooks.unwired = false;
        hooks.pass();
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(forge.asked).toBe(2);
    } finally {
        poller.stop();
        jest.useRealTimers();
    }
});
