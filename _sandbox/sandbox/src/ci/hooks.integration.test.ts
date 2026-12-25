import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import type { FetchFn } from "../forge/http.js";
import { ciWorkspace } from "./ci.testing.js";
import { createCiHookReconciler } from "./hooks.js";

const PUBLIC_URL = "https://sandbox.example.com";

// A reconciler over one GitHub repository, every forge call recorded and answered by `answer` (an empty list by default).
const reconcilerFor = async (publicUrl = PUBLIC_URL, answer: (method: string) => Response = () => new Response("[]")) => {
    const { root, capabilities, ciStore } = await ciWorkspace();
    const calls: string[] = [];
    const bodies: string[] = [];
    // SAFETY: the reconciler calls its transport with (url, init) only, which this answers whatever they are.
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push(`${method} ${String(input)}`);
        if (typeof init?.body === "string") {
            bodies.push(init.body);
        }
        return answer(method);
    }) as FetchFn;
    const services = {
        workspace: { root },
        capabilities,
        ciStore,
        config: { sandbox: { publicUrl } },
        logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
    };
    return { reconciler: createCiHookReconciler(services, fetchFn), calls, bodies, capabilities, secret: await ciStore.secret() };
};

test("a pass registers the hook, with its secret, for every mapped repo", async () => {
    const { reconciler, calls, bodies, secret } = await reconcilerFor();
    await reconciler.reconcile();
    expect(calls).toContain("POST https://api.github.com/repos/acme/web/hooks");
    expect(bodies[0]).toContain(`${PUBLIC_URL}/ci/webhook/github`);
    expect(bodies[0]).toContain(secret);
    expect(reconciler.warnings().size).toBe(0);
});

// GitHub answers a spent rate limit with the same 403 a token without admin rights gets; its headers tell them apart.
test("a refusal is a warning naming its cause, whose secret stays in the recipe an operator alone is shown", async () => {
    const forbidden = await reconcilerFor(PUBLIC_URL, (method) => (method === "POST" ? new Response(`{"message":"Resource not accessible"}`, { status: 403 }) : new Response("[]")));
    await forbidden.reconciler.reconcile();
    const warning = forbidden.reconciler.warnings().get("web");
    expect(warning?.reason).toContain("no admin rights");
    expect(warning?.reason).not.toContain(forbidden.secret);
    expect(warning?.recipe).toContain("https://github.com/acme/web/settings/hooks");
    expect(warning?.recipe).toContain(forbidden.secret);

    const reset = String(Date.UTC(2030, 0, 1, 12, 30) / 1000);
    const limited = await reconcilerFor(PUBLIC_URL, () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } }));
    await limited.reconciler.reconcile();
    const reason = limited.reconciler.warnings().get("web")?.reason;
    expect(reason).toContain("spent until 2030-01-01 12:30 UTC");
    expect(reason).not.toContain("admin");
});

test("no public URL means no registration attempt: a warning without a recipe, and the repository still read", async () => {
    const { reconciler, calls } = await reconcilerFor("");
    await reconciler.reconcile();
    // The repository's own read, which main's line and the deliveries' identity come from (main-line.ts).
    expect(calls).toEqual(["GET https://api.github.com/repos/acme/web"]);
    expect(reconciler.warnings().get("web")?.reason).toContain("no public URL");
    expect(reconciler.warnings().get("web")?.recipe).toBeUndefined();
});

// A sandbox that maps nothing reads no forge on a clock: the drift pass runs only while some repo maps to a connected
// account, and what moves the mapping (here the account, as the manifest's watcher would tell) reconciles at once.
test("the drift pass runs only while a repo is mapped, and a change of mapping reconciles at once", async () => {
    const { reconciler, calls, capabilities } = await reconcilerFor();
    await capabilities.remove("github");
    let passes = 0;
    reconciler.onPass(() => (passes += 1));
    jest.useFakeTimers();
    try {
        reconciler.start();
        await waitFor(() => expect(passes).toBe(1), SETTLES);
        await advanceTimersByTimeAsync(30 * 60_000);
        // An event that moved nothing (a commit, a status write) runs no pass.
        await reconciler.noticeChange();
        expect([passes, calls]).toEqual([1, []]);

        await capabilities.upsert({ id: "github", kind: "cli", config: { provider: "github", token: "T" } });
        await reconciler.noticeChange();
        expect(passes).toBe(2);
        expect(calls).toContain("POST https://api.github.com/repos/acme/web/hooks");
        await advanceTimersByTimeAsync(10 * 60_000);
        await waitFor(() => expect(passes).toBe(3), SETTLES);

        // The account dropped: one pass unmaps the repo, and the interval stops with it.
        await capabilities.remove("github");
        await reconciler.noticeChange();
        await advanceTimersByTimeAsync(30 * 60_000);
        expect(passes).toBe(4);
    } finally {
        reconciler.stop();
        jest.useRealTimers();
    }
});
