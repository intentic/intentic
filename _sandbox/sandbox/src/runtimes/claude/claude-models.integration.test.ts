import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_SEED_MODELS } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import { DISCOVERY_TIMEOUT_MS } from "../../agent/models/model-discovery.js";
import { expireTimeouts, stalledFetch } from "../../http/fetch.testing.js";
import type { Config } from "../../env.config.js";
import type { ClaudeStore } from "../../agent/providers/claude/claude-credentials.js";
import { CLI_PROBE_TIMEOUT_MS, createClaudeCatalog, MODELS_TTL_MS } from "./claude-models.js";

// Catalog's two-source merge (CLI aliases + REST /v1/models), falling live merge to persisted last-known-good to seed
// floor. Every test's rule: only rows naming a version are offered; aliases are mined for effort/badges, then dropped.

const emptyStore = { list: async () => [] } as unknown as ClaudeStore;
const noContainerToken = { claudeCodeOauthToken: "" } as unknown as Config;
// Container credential the REST rung falls to, since the store is empty.
const containerToken = { claudeCodeOauthToken: "oauth-token" } as unknown as Config;
// Fails the way an unreachable or unauthenticated CLI does, so every read descends past the live tier.
const discoveryFails = async (): Promise<Model[]> => {
    throw new Error("claude code cli unavailable");
};
// Both REST stubs keep the suite hermetic: the real fetch would reach api.anthropic.com from a unit test.
const apiReturns = (models: { id: string; display_name: string }[]): typeof fetch =>
    (async () => new Response(JSON.stringify({ data: models }), { status: 200 })) as unknown as typeof fetch;
const apiFails = (async () => {
    throw new Error("network unreachable");
}) as unknown as typeof fetch;

const catalogIn = async (persisted?: Model[]): Promise<{ models: Model[]; default: string }> => {
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    if (persisted !== undefined) {
        await writeFile(persistPath, JSON.stringify(persisted));
    }
    return createClaudeCatalog(emptyStore, noContainerToken, dir, persistPath, discoveryFails, apiFails).models();
};

test("a successful discovery is written through, so the next offline read still has the new tier", async () => {
    const live: Model[] = [
        { id: "claude-fictional-9", label: "Claude Fictional 9", description: "A tier that postdates this build", badges: ["reasoning"] },
    ];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");

    // REST answers with nothing new, so the tier only the CLI names is the discovery under test.
    const online = await createClaudeCatalog(emptyStore, containerToken, dir, persistPath, async () => live, apiReturns([])).models();
    expect(online.models).toEqual(live);

    // A separate catalog instance avoids the in-memory cache; this reads the file the first one wrote.
    const offline = await createClaudeCatalog(emptyStore, noContainerToken, dir, persistPath, discoveryFails, apiFails).models();
    expect(offline.models).toEqual(live);
});

test("offers the REST catalog's versioned models and no tier alias at all", async () => {
    // An alias row can't say which version served a turn, so the picker offers only versioned rows.
    const aliases: Model[] = [
        { id: "default", label: "Default (recommended)", description: "Opus 4.8 with 1M context" },
        { id: "opus[1m]", label: "Opus (1M context)" },
        { id: "opus", label: "Opus", description: "Opus 4.8 with 1M context" },
    ];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const catalog = await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        join(dir, "models.json"),
        async () => aliases,
        apiReturns([
            { id: "claude-opus-5", display_name: "Claude Opus 5" },
            { id: "claude-opus-4-8", display_name: "Claude Opus 4.8" },
        ]),
    ).models();

    // opus[1m] has a digit but no version segment, so it drops like the other aliases.
    expect(catalog.models.map((model) => model.id)).toEqual(["claude-opus-5", "claude-opus-4-8"]);
    expect(catalog.models.map((model) => model.label)).toEqual(["Claude Opus 5", "Claude Opus 4.8"]);
    // Default follows the REST order (newest first), the provider's own ordering.
    expect(catalog.default).toBe("claude-opus-5");
});

test("versioned rows inherit the effort levels and badges only the tier alias publishes", async () => {
    // Effort levels and badges come from the alias per tier, inherited by every version; the description is not.
    const aliases: Model[] = [
        { id: "opus", label: "Opus", description: "Opus 4.8 with 1M context", efforts: ["low", "high", "max"], badges: ["reasoning"] },
        { id: "haiku", label: "Haiku", efforts: ["low"], badges: ["fast"] },
    ];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    const catalog = await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        join(dir, "models.json"),
        async () => aliases,
        apiReturns([
            { id: "claude-opus-4-8", display_name: "Claude Opus 4.8" },
            { id: "claude-haiku-4-5-20251001", display_name: "Claude Haiku 4.5" },
            { id: "claude-fable-5", display_name: "Claude Fable 5" },
        ]),
    ).models();

    expect(catalog.models).toEqual([
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", efforts: ["low", "high", "max"], badges: ["reasoning"] },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", efforts: ["low"], badges: ["fast"] },
        { id: "claude-fable-5", label: "Claude Fable 5" },
    ]);
});

test("a REST failure descends the ladder rather than serving the aliases the CLI returned", async () => {
    // Nothing the CLI published names a version, so the read falls to the persisted last-known-good instead.
    const recorded: Model[] = [{ id: "claude-opus-5", label: "Claude Opus 5" }];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    await writeFile(persistPath, JSON.stringify(recorded));

    const catalog = await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        persistPath,
        async () => [{ id: "opus", label: "Opus" }],
        apiFails,
    ).models();

    expect(catalog.models).toEqual(recorded);
});

test("a REST catalog that never answers times out and descends the ladder like an unreachable one", async () => {
    const recorded: Model[] = [{ id: "claude-opus-5", label: "Claude Opus 5" }];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    await writeFile(persistPath, JSON.stringify(recorded));
    const warned: unknown[] = [];
    const logger = {
        warn: (payload: unknown) => {
            warned.push(payload);
        },
    };

    const timeouts = expireTimeouts();
    try {
        const catalog = await createClaudeCatalog(emptyStore, containerToken, dir, persistPath, discoveryFails, stalledFetch, logger).models();
        expect(catalog.models).toEqual(recorded);
        expect(timeouts.asked).toEqual([CLI_PROBE_TIMEOUT_MS, DISCOVERY_TIMEOUT_MS]);
    } finally {
        timeouts.mockRestore();
    }
    // Logged as unreachable, with the timeout as its reason; the CLI rung failing first logs its own line.
    expect(warned).toContainEqual({ error: "The operation was aborted due to timeout" });
});

test("serves the REST catalog alone when the CLI is unreachable, rather than falling to the floor", async () => {
    // The REST rung answers over plain HTTP, so it survives the conditions that kill the CLI probe.
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    const catalog = await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        join(dir, "models.json"),
        discoveryFails,
        apiReturns([{ id: "claude-opus-5", display_name: "Claude Opus 5" }]),
    ).models();

    expect(catalog.models).toEqual([{ id: "claude-opus-5", label: "Claude Opus 5" }]);
    expect(catalog.default).toBe("claude-opus-5");
});

test("an id both sources report renders once, keeping the alias row that carries the metadata", async () => {
    const aliases: Model[] = [{ id: "claude-opus-5", label: "Opus", description: "Opus 5", badges: ["reasoning"] }];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    const catalog = await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        join(dir, "models.json"),
        async () => aliases,
        apiReturns([{ id: "claude-opus-5", display_name: "Claude Opus 5" }]),
    ).models();

    expect(catalog.models).toEqual(aliases);
});

test("serves the persisted last-known-good catalog when discovery fails, presentation data intact", async () => {
    const recorded: Model[] = [
        { id: "claude-fictional-9", label: "Claude Fictional 9", description: "A tier that postdates this build", badges: ["reasoning"] },
        { id: "claude-fictional-9-fast", label: "Claude Fictional 9 Fast", badges: ["fast"] },
    ];

    const catalog = await catalogIn(recorded);

    // Persisting full records, not bare ids, lets an unhardcoded tier survive a restart with its display data.
    expect(catalog.models).toEqual(recorded);
    expect(catalog.default).toBe("claude-fictional-9");
});

test("falls back to the seed floor when nothing has been persisted yet", async () => {
    const catalog = await catalogIn();

    // Seed floor is versioned like every rung, so a daemon that reached neither source offers nameable models.
    expect(catalog.models).toEqual([...CLAUDE_SEED_MODELS]);
    expect(catalog.default).toBe(CLAUDE_SEED_MODELS[0]!.id);
});

test("treats a corrupt or older-build persisted file as absent rather than serving it half-formed", async () => {
    // Missing label matches a pre-widening file shape; the schema parse rejects the whole file, not just the row.
    const catalog = await catalogIn([{ id: "claude-fictional-9" } as Model]);

    expect(catalog.models).toEqual([...CLAUDE_SEED_MODELS]);
});

test("a persisted file carrying tier aliases can't put an unnameable row back in the picker", async () => {
    // Persisted disk state is untrusted, so the versioned-only rule applies on the way out too.
    const catalog = await catalogIn([
        { id: "opus", label: "Opus" },
        { id: "claude-opus-5", label: "Claude Opus 5" },
        { id: "haiku", label: "Haiku" },
    ]);

    expect(catalog.models).toEqual([{ id: "claude-opus-5", label: "Claude Opus 5" }]);
    expect(catalog.default).toBe("claude-opus-5");
});

test("the default is the provider's own first-listed model, never a tier matched by name", async () => {
    // Opus sits last on purpose: the default follows list order, the provider's own, not a name match.
    const catalog = await catalogIn([
        { id: "claude-haiku-9", label: "Claude Haiku 9" },
        { id: "claude-opus-9", label: "Claude Opus 9" },
    ]);

    expect(catalog.default).toBe("claude-haiku-9");
});

// One account whose token the REST catalog refuses (an org that forbids OAuth REST, a revoked or rate-limited token).
const storeOf = (...ids: string[]): ClaudeStore =>
    ({
        list: async () => ids.map((id, index) => ({ id, connectedAt: index })),
        read: async (id: string) => ({ id, accessToken: `token-${id}`, refreshToken: `refresh-${id}`, expiresAt: Date.now() + 3_600_000 }),
    }) as unknown as ClaudeStore;
// Answers 200 for one bearer token only; every other is refused the way Anthropic refuses an org's OAuth REST.
const apiServing = (token: string, models: { id: string; display_name: string }[]): typeof fetch =>
    (async (_url: RequestInfo | URL, init?: RequestInit) =>
        new Headers(init?.headers).get("authorization") === `Bearer ${token}`
            ? new Response(JSON.stringify({ data: models }), { status: 200 })
            : new Response(JSON.stringify({ error: { type: "permission_error" } }), { status: 403 })) as unknown as typeof fetch;

test("a CLI alias carrying a versioned id can't shrink the persisted catalog while REST is refused", async () => {
    // The CLI publishes Fable with a full id; with REST out, that one row used to be filed as the whole catalog.
    const fable: Model = { id: "claude-fable-5-1", label: "Fable", efforts: ["low", "max"], badges: ["reasoning"] };
    const recorded: Model[] = [
        { id: "claude-opus-5", label: "Claude Opus 5" },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    ];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    await writeFile(persistPath, JSON.stringify(recorded));

    const catalog = await createClaudeCatalog(emptyStore, containerToken, dir, persistPath, async () => [fable], apiFails).models();

    expect(catalog.models).toEqual([fable, ...recorded]);
    expect(catalog.default).toBe("claude-fable-5-1");
    // The file holds the union too, so a restart doesn't open on the one row either.
    const reread = await createClaudeCatalog(emptyStore, noContainerToken, dir, persistPath, discoveryFails, apiFails).models();
    expect(reread.models).toEqual([fable, ...recorded]);
});

test("with nothing persisted, a refused REST read pads the CLI's versioned rows with the seed floor", async () => {
    const fable: Model = { id: "claude-fable-5-1", label: "Fable" };
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    const catalog = await createClaudeCatalog(emptyStore, containerToken, dir, join(dir, "models.json"), async () => [fable], apiFails).models();

    expect(catalog.models).toEqual([fable, ...CLAUDE_SEED_MODELS]);
});

// A new sandbox opens its picker before any sign-in. With no token REST cannot be asked, and the CLI names a version
// for Fable alone: filed as the whole catalog, that one row was cached for the hour and persisted as last-known-good.
test("with no credential to ask REST with, the CLI's versioned rows are padded rather than filed as the catalog", async () => {
    const fable: Model = { id: "claude-fable-5-1", label: "Fable", efforts: ["low", "max"], badges: ["reasoning"] };
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    // Every REST read that fails is logged (see below), so an empty log is REST never having been asked.
    const warned: unknown[] = [];

    const catalog = await createClaudeCatalog(emptyStore, noContainerToken, dir, persistPath, async () => [fable], apiFails, {
        warn: (payload: unknown) => {
            warned.push(payload);
        },
    }).models();

    expect(catalog.models).toEqual([fable, ...CLAUDE_SEED_MODELS]);
    expect(warned).toEqual([]);
    // And the file a restart opens on holds the padded list, not the one row.
    const reread = await createClaudeCatalog(emptyStore, noContainerToken, dir, persistPath, discoveryFails, apiFails).models();
    expect(reread.models).toEqual([fable, ...CLAUDE_SEED_MODELS]);
});

// The cache is not keyed by the credential that answered, so the account door forgets it on connect: the next read
// asks REST with the new token instead of serving the token-less answer until the window runs out.
test("a forgotten catalog rediscovers with the account connected since, instead of serving the token-less answer", async () => {
    const fable: Model = { id: "claude-fable-5-1", label: "Fable" };
    // Everything the seed floor names, plus a tier only REST knows: what the new token can see and no token could.
    const rest = [
        { id: "claude-fictional-9", display_name: "Claude Fictional 9" },
        ...CLAUDE_SEED_MODELS.map((model) => ({ id: model.id, display_name: model.label })),
    ];
    const connected: string[] = [];
    const store = unstubbed<ClaudeStore>("claudeStore", {
        list: async () => connected.map((id, index) => ({ id, label: id, connectedAt: index })),
        read: async (id) => ({ id, connectedAt: 0, accessToken: `token-${id}`, refreshToken: `refresh-${id}`, expiresAt: Date.now() + 3_600_000 }),
    });
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const catalog = createClaudeCatalog(store, noContainerToken, dir, join(dir, "models.json"), async () => [fable], apiServing("token-a", rest));

    const before = await catalog.models();
    expect(before.models).toEqual([fable, ...CLAUDE_SEED_MODELS]);

    connected.push("a");
    // Still the cached answer: nothing has told the catalog a credential arrived.
    expect((await catalog.models()).models).toEqual(before.models);
    catalog.forget();

    expect((await catalog.models()).models).toEqual([fable, { id: "claude-fictional-9", label: "Claude Fictional 9" }, ...CLAUDE_SEED_MODELS]);
});

test("the REST catalog is read on the first account that answers, not only the first connected", async () => {
    // The first-connected account's org forbids OAuth REST; the second's answers, and the catalog is the same for both.
    const rest = [{ id: "claude-opus-5", display_name: "Claude Opus 5" }];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    const catalog = await createClaudeCatalog(
        storeOf("forbidden-org", "personal"),
        noContainerToken,
        dir,
        join(dir, "models.json"),
        async () => [{ id: "opus", label: "Opus", efforts: ["low", "high"] }],
        apiServing("token-personal", rest),
    ).models();

    expect(catalog.models).toEqual([{ id: "claude-opus-5", label: "Claude Opus 5", efforts: ["low", "high"] }]);
});

test("a refused REST read is logged with its status, never swallowed", async () => {
    const warned: unknown[] = [];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    await createClaudeCatalog(storeOf("forbidden-org"), noContainerToken, dir, join(dir, "models.json"), async () => [], apiServing("other", []), {
        warn: (payload: unknown) => {
            warned.push(payload);
        },
    }).models();

    expect(warned).toEqual([expect.objectContaining({ status: 403 })]);
});

test("a token whose organisation refuses OAuth REST is asked once, not on every refresh, until the accounts change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const asked: string[] = [];
    const orgRefuses = Object.assign(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
            asked.push(new Headers(init?.headers).get("authorization") ?? "");
            return new Response(
                JSON.stringify({
                    error: { type: "permission_error", message: "OAuth authentication is currently not allowed for this organization." },
                }),
                {
                    status: 403,
                },
            );
        },
        { preconnect: fetch.preconnect },
    );
    const warned: unknown[] = [];
    const catalog = createClaudeCatalog(storeOf("forbidden-org"), noContainerToken, dir, join(dir, "models.json"), async () => [], orgRefuses, {
        warn: (payload: unknown) => {
            warned.push(payload);
        },
    });
    jest.useFakeTimers();
    try {
        await catalog.models();
        jest.setSystemTime(Date.now() + 2 * MODELS_TTL_MS);
        await catalog.models();
        expect(asked).toEqual(["Bearer token-forbidden-org"]);
        expect(warned).toEqual([expect.objectContaining({ status: 403, retry: "when this credential changes" })]);
        catalog.forget();
        await catalog.models();
        expect(asked).toHaveLength(2);
    } finally {
        jest.useRealTimers();
    }
});

test("a failed CLI discovery is logged with its error, since every versioned row loses its efforts without it", async () => {
    const warned: unknown[] = [];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));

    await createClaudeCatalog(
        emptyStore,
        containerToken,
        dir,
        join(dir, "models.json"),
        discoveryFails,
        apiReturns([{ id: "claude-opus-5", display_name: "Claude Opus 5" }]),
        {
            warn: (payload: unknown) => {
                warned.push(payload);
            },
        },
    ).models();

    expect(warned).toEqual([{ err: new Error("claude code cli unavailable") }]);
});

test("an unreadable 200 from REST descends the ladder instead of filing the CLI's rows as the whole catalog", async () => {
    const fable: Model = { id: "claude-fable-5-1", label: "Fable" };
    const recorded: Model[] = [
        { id: "claude-opus-5", label: "Claude Opus 5" },
        { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    ];
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    await writeFile(persistPath, JSON.stringify(recorded));
    const warned: unknown[] = [];
    const captivePortal = (async () => new Response("<html>sign in to the wifi</html>", { status: 200 })) as unknown as typeof fetch;

    const catalog = await createClaudeCatalog(emptyStore, containerToken, dir, persistPath, async () => [fable], captivePortal, {
        warn: (payload: unknown) => {
            warned.push(payload);
        },
    }).models();

    expect(catalog.models).toEqual([fable, ...recorded]);
    expect(warned).toEqual([expect.objectContaining({ status: 200 })]);
});

// A model Anthropic launches is listed by REST at once; the picker is behind it only by the answer's window, and that
// window can be short because re-reading REST never respawns the CLI, whose list cannot change while the daemon runs.
test("a model REST starts listing is offered within a minute, without probing the CLI again", async () => {
    let clock = 1_000_000;
    const now = jest.spyOn(Date, "now").mockImplementation(() => clock);
    try {
        const rest = [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }];
        let probes = 0;
        const cli = async (): Promise<Model[]> => {
            probes += 1;
            return [{ id: "opus", label: "Opus", efforts: ["low", "max"] }];
        };
        const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
        const catalog = createClaudeCatalog(emptyStore, containerToken, dir, join(dir, "models.json"), cli, apiReturns(rest));

        expect((await catalog.models()).models.map((model) => model.id)).toEqual(["claude-opus-5-5"]);
        rest.unshift({ id: "claude-opus-5-6", display_name: "Claude Opus 5.6" });
        expect((await catalog.models()).models.map((model) => model.id)).toEqual(["claude-opus-5-5"]);

        clock += 60_000;
        const after = await catalog.models();
        expect(after.models.map((model) => model.id)).toEqual(["claude-opus-5-6", "claude-opus-5-5"]);
        // The tier alias read once still lends its efforts to the row that arrived since.
        expect(after.models[0]).toEqual({ id: "claude-opus-5-6", label: "Claude Opus 5.6", efforts: ["low", "max"] });
        expect(probes).toBe(1);
    } finally {
        now.mockRestore();
    }
});

// A CLI that starts and never answers once held every catalog read, and the capacity picture with them, until a restart.
test("a CLI probe that never answers is given up on, told to stop, and tried again on the next discovery", async () => {
    let clock = 1_000_000;
    const now = jest.spyOn(Date, "now").mockImplementation(() => clock);
    try {
        const signals: AbortSignal[] = [];
        const cli = (_token: string | undefined, _cwd: string, signal: AbortSignal): Promise<Model[]> => {
            signals.push(signal);
            return signals.length === 1 ? new Promise(() => {}) : Promise.resolve([{ id: "opus", label: "Opus", efforts: ["low", "max"] }]);
        };
        const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
        const catalog = createClaudeCatalog(emptyStore, noContainerToken, dir, join(dir, "models.json"), cli, apiFails);

        const timeouts = expireTimeouts();
        try {
            expect((await catalog.models()).models).toEqual([...CLAUDE_SEED_MODELS]);
            expect(timeouts.asked).toEqual([CLI_PROBE_TIMEOUT_MS]);
        } finally {
            timeouts.mockRestore();
        }
        expect(signals[0]?.aborted).toBe(true);

        clock += MODELS_TTL_MS;
        await catalog.models();
        expect(signals).toHaveLength(2);
    } finally {
        now.mockRestore();
    }
});

test("a CLI probe that failed is tried again on the next discovery rather than held for the daemon's life", async () => {
    let clock = 1_000_000;
    const now = jest.spyOn(Date, "now").mockImplementation(() => clock);
    try {
        let probes = 0;
        const cli = async (): Promise<Model[]> => {
            probes += 1;
            if (probes === 1) {
                throw new Error("claude code cli unavailable");
            }
            return [{ id: "opus", label: "Opus", efforts: ["low", "max"] }];
        };
        const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
        const catalog = createClaudeCatalog(
            emptyStore,
            containerToken,
            dir,
            join(dir, "models.json"),
            cli,
            apiReturns([{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }]),
        );

        expect((await catalog.models()).models).toEqual([{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }]);
        clock += MODELS_TTL_MS;
        expect((await catalog.models()).models).toEqual([{ id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "max"] }]);
        expect(probes).toBe(2);
    } finally {
        now.mockRestore();
    }
});
