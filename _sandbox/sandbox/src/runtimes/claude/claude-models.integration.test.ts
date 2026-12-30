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

type Discover = NonNullable<NonNullable<Parameters<typeof createClaudeCatalog>[4]>["discover"]>;
interface Row {
    readonly id: string;
    readonly display_name: string;
    readonly capabilities?: unknown;
}

// Fails the way an unreachable or unauthenticated CLI does.
const cliFails: Discover = async () => {
    throw new Error("claude code cli unavailable");
};
const cliSays =
    (...models: Model[]): Discover =>
    async () =>
        models;
// Every REST stub keeps the suite hermetic: the real fetch would reach api.anthropic.com from a unit test.
const answering = (answer: (token: string | undefined) => Response): typeof fetch =>
    (async (_url: RequestInfo | URL, init?: RequestInit) =>
        answer(new Headers(init?.headers).get("authorization")?.replace("Bearer ", ""))) as unknown as typeof fetch;
const restSays = (...data: Row[]): typeof fetch => answering(() => Response.json({ data }));
const restFails = answering(() => {
    throw new Error("network unreachable");
});
const refusal = (message = "no"): Response => Response.json({ error: { type: "permission_error", message } }, { status: 403 });
const restServes = (token: string, ...data: Row[]): typeof fetch => answering((asked) => (asked === token ? Response.json({ data }) : refusal()));

const storeOf = (ids: readonly string[]): ClaudeStore =>
    unstubbed<ClaudeStore>("claudeStore", {
        list: async () => ids.map((id, index) => ({ id, label: id, connectedAt: index })),
        read: async (id) => ({ id, connectedAt: 0, accessToken: `token-${id}`, refreshToken: `refresh-${id}`, expiresAt: Date.now() + 3_600_000 }),
    });

interface Setup {
    readonly accounts?: readonly string[];
    // The container credential REST falls to; on unless a test is about having none.
    readonly containerToken?: boolean;
    readonly persisted?: readonly object[];
    readonly cli?: Discover;
    readonly rest?: typeof fetch;
}
const catalogOf = async ({ accounts = [], containerToken = true, persisted, cli = cliFails, rest = restFails }: Setup) => {
    const dir = await mkdtemp(join(tmpdir(), "claude-models-"));
    const persistPath = join(dir, "models.json");
    if (persisted !== undefined) {
        await writeFile(persistPath, JSON.stringify(persisted));
    }
    const warned: unknown[] = [];
    const config = { claudeCodeOauthToken: containerToken ? "oauth-token" : "" } as unknown as Config;
    const logger = {
        warn: (fields: unknown) => {
            warned.push(fields);
        },
    };
    return {
        catalog: createClaudeCatalog(storeOf(accounts), config, dir, persistPath, { discover: cli, fetchImpl: rest, logger }),
        warned,
        // What a restart that reaches neither source opens on: the file alone.
        restarted: async () => (await createClaudeCatalog(storeOf([]), config, dir, persistPath, { discover: cliFails, fetchImpl: restFails }).models()).models,
    };
};
const modelsOf = async (setup: Setup): Promise<readonly Model[]> => (await (await catalogOf(setup)).catalog.models()).models;

const OPUS_5: Model = { id: "claude-opus-5", label: "Claude Opus 5" };
const SONNET_5: Model = { id: "claude-sonnet-5", label: "Claude Sonnet 5" };
const REST_OPUS_5: Row = { id: "claude-opus-5", display_name: "Claude Opus 5" };
// The one tier the CLI publishes with a full id.
const FABLE: Model = { id: "claude-fable-5-1", label: "Fable", efforts: ["low", "max"], badges: ["reasoning"] };
const OPUS_ALIAS: Model = { id: "opus", label: "Opus", description: "Opus 4.8 with 1M context", efforts: ["low", "high", "max"], badges: ["reasoning"] };

test("offers the REST catalog's versioned models, dressed in what only the tier alias publishes, and no alias at all", async () => {
    const { catalog, restarted } = await catalogOf({
        // An alias row can't say which version served a turn. opus[1m] has a digit but no version segment, so it goes too.
        cli: cliSays({ id: "default", label: "Default (recommended)" }, { ...OPUS_ALIAS, id: "opus[1m]", label: "Opus (1M context)" }, { id: "haiku", label: "Haiku", badges: ["fast"] }, FABLE),
        rest: restSays({ id: "claude-opus-5", display_name: "Claude Opus 5" }, { id: "claude-haiku-4-5-20251001", display_name: "Claude Haiku 4.5" }, { id: "claude-fable-5-1", display_name: "Claude Fable 5.1" }, { id: "claude-sonnet-5", display_name: "Claude Sonnet 5" }),
    });
    const served = await catalog.models();
    expect(served.models).toEqual([
        // An id both report renders once, on the row that carries the metadata.
        FABLE,
        // The alias's description names one version, so it is not inherited.
        { ...OPUS_5, efforts: ["low", "high", "max"], badges: ["reasoning"] },
        { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5", badges: ["fast"] },
        SONNET_5,
    ]);
    // The provider's own first-listed model, never a tier matched by name.
    expect(served.default).toBe(FABLE.id);
    // Written through whole, so the next offline start still has it.
    expect(await restarted()).toEqual(served.models);
});

const supports = (...names: readonly string[]) => Object.fromEntries(names.map((name) => [name, { supported: true }]));
// A row as /v1/models sends it: every level said, and thinking's spellings, one of which may turn it off.
const capable = (efforts: readonly string[], off: { readonly disabled: boolean; readonly between_tools: boolean }) => ({
    batch: { supported: true },
    effort: { supported: true, xhigh: null, ...supports(...efforts) },
    thinking: { supported: true, types: { adaptive: { supported: true }, disabled: { supported: off.disabled }, between_tools: { supported: off.between_tools } } },
});

/* The alias speaks for its tier's newest version, so every older row wore that version's ladder, and no row said its model
   cannot stop thinking: the composer drew a switch the model ignored, and took Max away for it (2026-12-30). */
test("takes each model's own efforts and whether it can stop thinking from its REST row, before any alias", async () => {
    const every = ["low", "medium", "high", "xhigh", "max"];
    const models = await modelsOf({
        cli: cliSays({ ...OPUS_ALIAS, efforts: every }, FABLE),
        rest: restSays(
            { id: "claude-opus-5-6", display_name: "Claude Opus 5.6", capabilities: capable(every, { disabled: false, between_tools: false }) },
            { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", capabilities: capable(every, { disabled: false, between_tools: true }) },
            { id: "claude-opus-4-6", display_name: "Claude Opus 4.6", capabilities: capable(["low", "medium", "high", "max"], { disabled: true, between_tools: false }) },
            { id: "claude-fable-5-1", display_name: "Claude Fable 5.1", capabilities: capable(every, { disabled: false, between_tools: false }) },
            // A shape this build does not know costs the row its facts, never the catalog its row.
            { id: "claude-opus-4-8", display_name: "Claude Opus 4.8", capabilities: { effort: "all of them" } },
        ),
    });
    expect(models).toEqual([
        { ...FABLE, efforts: every, alwaysThinks: true },
        { id: "claude-opus-5-6", label: "Claude Opus 5.6", efforts: every, alwaysThinks: true, badges: ["reasoning"] },
        { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: every },
        { id: "claude-opus-4-6", label: "Claude Opus 4.6", efforts: ["low", "medium", "high", "max"], badges: ["reasoning"] },
        { id: "claude-opus-4-8", label: "Claude Opus 4.8", efforts: every, badges: ["reasoning"] },
    ]);
});

test("serves the REST catalog alone when the CLI is unreachable, and says why the efforts are gone", async () => {
    const { catalog, warned } = await catalogOf({ rest: restSays(REST_OPUS_5) });
    expect((await catalog.models()).models).toEqual([OPUS_5]);
    expect(warned).toEqual([{ err: new Error("claude code cli unavailable") }]);
});

/* With REST out, the CLI names a version for Fable alone; that one row used to be cached for the hour and persisted as
   the whole catalog, so it is padded with what was last known, else the seed floor. */
test.each<[string, Setup, readonly Model[]]>([
    ["the persisted catalog where REST is unreachable", { persisted: [OPUS_5, SONNET_5], cli: cliSays(FABLE) }, [FABLE, OPUS_5, SONNET_5]],
    ["the persisted catalog where REST answers a page that is no catalog", { persisted: [OPUS_5], cli: cliSays(FABLE), rest: answering(() => new Response("<html>sign in to the wifi</html>")) }, [FABLE, OPUS_5]],
    ["the persisted catalog where the CLI names only aliases", { persisted: [OPUS_5], cli: cliSays(OPUS_ALIAS) }, [{ ...OPUS_5, efforts: ["low", "high", "max"], badges: ["reasoning"] }]],
    ["the persisted catalog where neither source answers", { persisted: [{ ...OPUS_5, description: "kept", badges: ["fast"] }, SONNET_5] }, [{ ...OPUS_5, description: "kept", badges: ["fast"] }, SONNET_5]],
    ["the seed floor where nothing was persisted", { cli: cliSays(FABLE) }, [FABLE, ...CLAUDE_SEED_MODELS]],
    ["the seed floor before any sign-in, with no credential to ask REST with", { containerToken: false, cli: cliSays(FABLE) }, [FABLE, ...CLAUDE_SEED_MODELS]],
    // Disk state is untrusted: a row of an older build's shape rejects the file, and an alias never comes back out of it.
    ["the seed floor where the file is of an older build", { persisted: [{ id: "claude-fictional-9" }] }, CLAUDE_SEED_MODELS],
    ["the versioned rows of a file that also holds aliases", { persisted: [{ id: "opus", label: "Opus" }, OPUS_5] }, [OPUS_5]],
])("falls to %s", async (_what, setup, expected) => {
    const { catalog, restarted } = await catalogOf(setup);
    const served = await catalog.models();
    expect(served.models).toEqual([...expected]);
    expect(served.default).toBe(expected[0]!.id);
    expect(await restarted()).toEqual([...expected]);
});

test("a source that never answers is given up on at its deadline, told to stop, and read as an unreachable one", async () => {
    const signals: AbortSignal[] = [];
    const hangs: Discover = (_token, _cwd, signal) => {
        signals.push(signal);
        return new Promise(() => {});
    };
    const { catalog, warned } = await catalogOf({ persisted: [OPUS_5], cli: hangs, rest: stalledFetch });
    const timeouts = expireTimeouts();
    try {
        expect((await catalog.models()).models).toEqual([OPUS_5]);
        expect(timeouts.asked).toEqual([CLI_PROBE_TIMEOUT_MS, DISCOVERY_TIMEOUT_MS]);
    } finally {
        timeouts.mockRestore();
    }
    expect(signals[0]?.aborted).toBe(true);
    expect(warned).toContainEqual({ error: "The operation was aborted due to timeout" });
});

test("the REST catalog is read on the first account that answers, not only the first connected", async () => {
    // The first-connected account's org forbids OAuth REST; the catalog is the same for both.
    expect(await modelsOf({ accounts: ["forbidden-org", "personal"], containerToken: false, rest: restServes("token-personal", REST_OPUS_5) })).toEqual([OPUS_5]);
});

describe("as time passes", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const nextWindow = (): void => void jest.setSystemTime(Date.now() + MODELS_TTL_MS);

    // The cache is not keyed by the credential that answered, so the account door forgets it on connect: the next read
    // asks REST with the new token instead of serving the token-less answer until the window runs out.
    test("a forgotten catalog rediscovers with the account connected since", async () => {
        const accounts: string[] = [];
        const { catalog } = await catalogOf({ accounts, containerToken: false, rest: restServes("token-a", { id: "claude-fictional-9", display_name: "Claude Fictional 9" }) });
        const before = await catalog.models();
        accounts.push("a");
        // Still the cached answer: nothing has told the catalog a credential arrived.
        expect((await catalog.models()).models).toEqual(before.models);
        catalog.forget();
        expect((await catalog.models()).models).toEqual([{ id: "claude-fictional-9", label: "Claude Fictional 9" }]);
    });

    test("a token whose organisation refuses OAuth REST is asked once, not on every refresh, until the accounts change", async () => {
        const asked: (string | undefined)[] = [];
        const orgRefuses = answering((token) => {
            asked.push(token);
            return refusal("OAuth authentication is currently not allowed for this organization.");
        });
        const { catalog, warned } = await catalogOf({ accounts: ["forbidden-org"], containerToken: false, cli: cliSays(), rest: orgRefuses });
        await catalog.models();
        nextWindow();
        await catalog.models();
        expect(asked).toEqual(["token-forbidden-org"]);
        expect(warned).toEqual([expect.objectContaining({ status: 403, retry: "when this credential changes" })]);
        catalog.forget();
        await catalog.models();
        expect(asked).toHaveLength(2);
    });

    // A model Anthropic launches is listed by REST at once; the picker is behind it only by the answer's window, and that
    // window can be short because re-reading REST never respawns the CLI, whose list cannot change while the daemon runs.
    test("a model REST starts listing is offered within a window, without probing a CLI that answered again", async () => {
        const rest = [REST_OPUS_5];
        let probes = 0;
        const cli: Discover = async () => {
            probes += 1;
            if (probes === 1) {
                throw new Error("claude code cli unavailable");
            }
            return [OPUS_ALIAS];
        };
        const { catalog } = await catalogOf({ cli, rest: answering(() => Response.json({ data: rest })) });
        expect((await catalog.models()).models).toEqual([OPUS_5]);
        rest.unshift({ id: "claude-opus-5-6", display_name: "Claude Opus 5.6" });
        expect((await catalog.models()).models).toEqual([OPUS_5]);

        nextWindow();
        const dressed = { efforts: OPUS_ALIAS.efforts, badges: OPUS_ALIAS.badges };
        // The probe that failed is tried again rather than held for the daemon's life.
        expect((await catalog.models()).models).toEqual([{ id: "claude-opus-5-6", label: "Claude Opus 5.6", ...dressed }, { ...OPUS_5, ...dressed }]);
        nextWindow();
        await catalog.models();
        expect(probes).toBe(2);
    });
});
