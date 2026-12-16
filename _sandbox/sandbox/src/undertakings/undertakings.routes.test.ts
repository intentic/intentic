import { sandboxRouteFor } from "@intentic/sandbox-contract";
import { UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import { UNDERTAKING_LEASE_DEFAULT_MS } from "@intentic/sandbox-contract/schemas/undertakings";
import { call, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { opt } from "../opt.js";
import { servedUndertaking, undertakingsRoutes } from "./undertakings.routes.js";
import { createUndertakingStore } from "./undertakings-store.js";

// Who reaches the undertakings and as whom, as the daemon decides it: the declared reach of each route (the gates honour
// it, route-reach.test.ts), whose work a record is by the caller the request was verified as (never the body), and an
// extension's token held to the keys under its own namespace, refusals said in a status the client can tell apart.
// And a route's own request naming the record it does the work of: held while it runs, settled by its end.

const EXTENSION_HEADER = "x-test-extension";

const routes = () => {
    const store = createUndertakingStore({ changed: () => undefined, wake: () => () => undefined });
    // The extension a request comes from, by a header the suite sets: in the daemon, its verified token's manifest.
    const extensionOf = async (headers: Headers): Promise<string | undefined> => headers.get(EXTENSION_HEADER) ?? undefined;
    return undertakingsRoutes(store, { extensionOf });
};

const asMember = (email: string): OrpcContext => ({
    headers: new Headers(),
    method: "POST",
    url: "/undertakings/claim",
    identity: { email, tier: "collaborator", methods: ["google"] },
});
const asExtension = (id: string): OrpcContext => ({ headers: new Headers({ [EXTENSION_HEADER]: id }), method: "POST", url: "/undertakings/claim" });

const reachOf = (method: string, path: string) => {
    const route = sandboxRouteFor(method, path);
    if (route === undefined) {
        throw new Error(`no route serves ${method} ${path}`);
    }
    return routeAccess(method, route.meta);
};

test("a viewer reads, a collaborator claims, reports and settles; no guest and no agent, an extension's token by its manifest", () => {
    expect(reachOf("GET", "/undertakings")).toMatchObject({ floor: "viewer", guest: false, agent: false, extension: true, panel: true, control: "floor" });
    for (const path of ["/undertakings/claim", "/undertakings/report", "/undertakings/settle"]) {
        expect(reachOf("POST", path)).toMatchObject({ floor: "collaborator", guest: false, agent: false, extension: true, panel: true, control: "floor" });
    }
});

test("whose work a record is comes from the verified caller, and a second member's claim of a running key is refused", async () => {
    const undertakings = routes();
    const claimed = await call(undertakings.claim, { key: "changes/push/web", what: "Pushing web" }, { context: asMember("ada@example.com") });
    expect(claimed).toMatchObject({ claim: "claimed", undertaking: { mine: true } });

    const second = await call(undertakings.claim, { key: "changes/push/web", what: "Pushing web" }, { context: asMember("bob@example.com") });
    expect(second).toMatchObject({ claim: "refused", undertaking: { id: claimed.undertaking.id, mine: false } });

    const read = await call(undertakings.list, {}, { context: asMember("bob@example.com") });
    expect(read.undertakings).toEqual([expect.objectContaining({ key: "changes/push/web", mine: false })]);
});

test("an extension's token claims under its own namespace only, and is told so in FORBIDDEN; a stale lease is a CONFLICT", async () => {
    const undertakings = routes();
    const own = await call(
        undertakings.claim,
        { key: "ext/intentic.pipelines/runners/z440/add", what: "Adding z440-worker-9" },
        { context: asExtension("intentic.pipelines") },
    );
    expect(own.claim).toBe("claimed");
    await expect(
        call(undertakings.claim, { key: "ext/intentic.deployments/deploy/web", what: "Deploying web" }, { context: asExtension("intentic.pipelines") }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(undertakings.claim, { key: "changes/push/web", what: "Pushing web" }, { context: asExtension("intentic.pipelines") })).rejects.toMatchObject({
        code: "FORBIDDEN",
    });

    // A person's claim beside it, which the extension's read leaves out.
    await call(undertakings.claim, { key: "changes/push/web", what: "Pushing web" }, { context: asMember("ada@example.com") });
    const read = await call(undertakings.list, {}, { context: asExtension("intentic.pipelines") });
    expect(read.undertakings.map((record) => record.key)).toEqual(["ext/intentic.pipelines/runners/z440/add"]);

    await expect(
        call(undertakings.report, { key: "ext/intentic.pipelines/runners/z440/add", lease: "guessed" }, { context: asExtension("intentic.pipelines") }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(call(undertakings.settle, { key: "nothing/here", lease: "any", outcome: { state: "done" } }, { context: asMember("ada@example.com") })).rejects.toMatchObject({
        code: "NOT_FOUND",
    });
});

// A route's request that does the work of a record, over a store on a clock the suite moves.
const serving = () => {
    let at = 1_000_000;
    const store = createUndertakingStore({ now: () => at, changed: () => undefined, wake: () => () => undefined });
    const deps = { extensionOf: async (headers: Headers): Promise<string | undefined> => headers.get(EXTENSION_HEADER) ?? undefined };
    const claim = (failed?: string): string =>
        store.claim({ actor: "ada@example.com", extension: undefined }, { key: "runners/z440/add", what: "Adding z440-worker-9", ...opt("failed", failed) }).lease ?? "";
    const naming = (lease: string): OrpcContext => ({ ...asMember("ada@example.com"), headers: new Headers({ [UNDERTAKING_HEADER]: lease }) });
    const record = () => store.list({ actor: "bob@example.com", extension: undefined }).undertakings[0];
    return {
        claim,
        naming,
        record,
        pass: (ms: number) => void (at += ms),
        serve: <T>(context: OrpcContext, work: () => Promise<T>) => servedUndertaking(store, context, deps, work),
    };
};

test("a request naming its record keeps it running past the default lease, and its answer settles it done", async () => {
    const route = serving();
    const lease = route.claim();
    const device = Promise.withResolvers<{ said: string }>();
    const answered = route.serve(route.naming(lease), () => device.promise);

    // The window that claimed it is gone; the device is still registering minutes later.
    await new Promise((resolve) => setTimeout(resolve, 0));
    route.pass(UNDERTAKING_LEASE_DEFAULT_MS * 10);
    expect(route.record()).toMatchObject({ state: "running" });

    device.resolve({ said: "Registered z440-worker-9." });
    await expect(answered).resolves.toEqual({ said: "Registered z440-worker-9." });
    expect(route.record()).toMatchObject({ state: "done", value: { said: "Registered z440-worker-9." } });
});

test("a refused request settles its record failed, worded as its caller is told the refusal; the refusal still reaches the caller", async () => {
    const route = serving();
    const refused = new ORPCError("BAD_REQUEST", { message: "admin is needed on acme/shop" });
    await expect(route.serve(route.naming(route.claim("Could not add z440-worker-9 to z440")), () => Promise.reject(refused))).rejects.toBe(refused);
    expect(route.record()).toMatchObject({ state: "failed", failure: { title: "Could not add z440-worker-9 to z440", detail: "admin is needed on acme/shop" } });

    // A fault the caller is only told is internal is recorded as just that, never the daemon's own message.
    route.pass(UNDERTAKING_LEASE_DEFAULT_MS);
    const fault = new Error("ENOENT /var/lib/secret");
    await expect(route.serve(route.naming(route.claim()), () => Promise.reject(fault))).rejects.toBe(fault);
    expect(route.record()).toMatchObject({ state: "failed", failure: { title: "Adding z440-worker-9", detail: "Internal server error" } });
});

test("a request naming no record, or a lease that holds none, runs exactly as it would without", async () => {
    const route = serving();
    const lease = route.claim();
    await expect(route.serve(asMember("ada@example.com"), async () => "answered")).resolves.toBe("answered");
    await expect(route.serve(route.naming("guessed"), async () => "answered")).resolves.toBe("answered");
    // The record is its claimant's still, its lease running.
    expect(route.record()).toMatchObject({ state: "running", leaseUntil: expect.any(Number) });
    route.pass(UNDERTAKING_LEASE_DEFAULT_MS);
    expect(route.record()?.state).toBe("abandoned");
    expect(lease).not.toBe("");
});
