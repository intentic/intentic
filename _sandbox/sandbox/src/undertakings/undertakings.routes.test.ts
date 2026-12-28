import { UNDERTAKING_HEADER } from "@intentic/sandbox-contract/protocol/headers";
import { UNDERTAKING_LEASE_DEFAULT_MS } from "@intentic/sandbox-contract/schemas/undertakings";
import { call, ORPCError } from "@orpc/server";
import { contextAs, type OrpcContext } from "../app-env.js";
import { opt } from "../opt.js";
import { servedUndertaking, undertakingsRoutes } from "./undertakings.routes.js";
import { createUndertakingStore } from "./undertakings-store.js";
import { personActor, toolActor } from "../auth/actor.js";

// Whose work a record is, by the caller the request was verified as (never the body), an extension by its token, and
// refusals said in a status the client can tell apart. And a route's own request naming the record it does the work of.

const EXTENSION_HEADER = "x-test-extension";
// The extension a request comes from, by a header the suite sets: in the daemon, its verified token's manifest.
const deps = { extensionOf: async (headers: Headers): Promise<string | undefined> => headers.get(EXTENSION_HEADER) ?? undefined };
const request = (headers: Record<string, string>, email?: string): OrpcContext =>
    contextAs(email === undefined ? toolActor("extension") : personActor({ email, tier: "collaborator", methods: ["google"] }), {
        headers: new Headers(headers),
        method: "POST",
        url: "/undertakings/claim",
    });
const ada = { context: request({}, "ada@example.com") };
const bob = { context: request({}, "bob@example.com") };
const pipelines = { context: request({ [EXTENSION_HEADER]: "intentic.pipelines" }) };

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

test("whose work a record is comes from the verified caller, and each refusal has its own status", async () => {
    const { claim, list, report, settle } = undertakingsRoutes(createUndertakingStore(() => undefined), deps);
    const push = { key: "changes/push/web", what: "Pushing web" };
    const own = { key: "ext/intentic.pipelines/add", what: "Adding" };
    expect(await call(claim, push, ada)).toMatchObject({ claim: "claimed", undertaking: { mine: true } });
    expect(await call(claim, push, bob)).toMatchObject({ claim: "refused", undertaking: { mine: false } });
    expect(await call(claim, own, pipelines)).toMatchObject({ claim: "claimed" });
    expect((await call(list, {}, pipelines)).undertakings.map((record) => record.key)).toEqual([own.key]);

    await expect(call(claim, push, pipelines)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(call(report, { key: own.key, lease: "guessed" }, pipelines)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(call(settle, { key: "nothing/here", lease: "any", outcome: { state: "done" } }, ada)).rejects.toMatchObject({ code: "NOT_FOUND" });
});

// A route's request over a store holding one record, claimed with the sentence its failure reads as.
const serving = (failed?: string) => {
    const store = createUndertakingStore(() => undefined);
    const caller = { actor: "ada@example.com", extension: undefined };
    const lease = store.claim(caller, { key: "runners/z440/add", what: "Adding z440-worker-9", ...opt("failed", failed) }).lease ?? "";
    return {
        record: () => store.list(caller).undertakings[0],
        serve: <T>(work: () => Promise<T>, named = lease) => servedUndertaking(store, request({ [UNDERTAKING_HEADER]: named }, "ada@example.com"), deps, work),
    };
};

test("a request naming its record keeps it running past its lease, and its answer settles it", async () => {
    const { record, serve } = serving();
    const device = Promise.withResolvers<{ said: string }>();
    const started = Promise.withResolvers<void>();
    const answered = serve(() => {
        started.resolve();
        return device.promise;
    });
    await started.promise;
    jest.advanceTimersByTime(UNDERTAKING_LEASE_DEFAULT_MS * 10);
    expect(record()).toMatchObject({ state: "running" });

    device.resolve({ said: "Registered." });
    await expect(answered).resolves.toEqual({ said: "Registered." });
    expect(record()).toMatchObject({ state: "done", value: { said: "Registered." } });
});

test.each([
    ["a refusal, in the claim's own sentence", new ORPCError("BAD_REQUEST", { message: "admin is needed" }), "Could not add it", { title: "Could not add it", detail: "admin is needed" }],
    // Never the daemon's own message for a fault its caller is only told is internal.
    ["a fault, as its caller is told it", new Error("ENOENT /var/lib/secret"), undefined, { title: "Adding z440-worker-9", detail: "Internal server error" }],
])("a request that fails settles its record failed and still fails its caller: %s", async (_name, thrown, failed, failure) => {
    const { record, serve } = serving(failed);
    await expect(serve(() => Promise.reject(thrown))).rejects.toBe(thrown);
    expect(record()).toMatchObject({ state: "failed", failure });
});

test("a request naming no record, or a lease that holds none, runs as it would without, and the record's lease runs on", async () => {
    const { record, serve } = serving();
    await expect(serve(async () => "answered", "")).resolves.toBe("answered");
    await expect(serve(async () => "answered", "guessed")).resolves.toBe("answered");
    jest.advanceTimersByTime(UNDERTAKING_LEASE_DEFAULT_MS);
    expect(record()?.state).toBe("abandoned");
});
