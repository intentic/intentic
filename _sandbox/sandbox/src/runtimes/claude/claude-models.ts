import type { Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { sdk } from "../../engines/claude-sdk.js";
import { errorMessage } from "@intentic/base/errors";
import { CLAUDE_SEED_MODELS } from "@intentic/sandbox-contract/models/agent-catalog";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { type Model, type ModelBadge, ModelSchema } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import type { Logger } from "pino";
import { discoveredCatalog } from "../../agent/models/model-catalog.js";
import { DISCOVERY_TIMEOUT_MS } from "../../agent/models/model-discovery.js";
import type { Config } from "../../env.config.js";
import { cacheFile } from "../../store/open-document.js";
import { type ClaudeStore, ensureFreshToken } from "../../agent/providers/claude/claude-credentials.js";
import { containerKeyEnv } from "../../seams/sealed-env.js";
import { recordProbedCommands } from "../../agent/providers/agent-commands.js";
import { opt } from "../../opt.js";
import { createHash } from "node:crypto";
import { isOrgDisabledText } from "../../engines/failure-sentences.js";
import { createFailureTracker, type FailureTracker } from "../../retry/failure-backoff.js";

// Claude's model catalog merges the CLI's tier aliases (effort levels and badges, no versioned id) with Anthropic's
// REST /v1/models (versioned ids and names); only versioned rows are offered, aliases just lend capabilities and are
// dropped. Ladder: live merge, persisted last-known-good, seed floor.

// Hyphen-delimited segments of an id. REST ids are hyphenated (claude-opus-5); an alias is one bare word, optionally
// with a context-window suffix (opus[1m]).
const segmentsOf = (id: string): string[] => id.split("-");

// A row names a version when a numeric segment sits in its id; opus[1m]'s digit is a context window, not a version, so
// it's rejected like any other alias.
const namesVersion = (model: Model): boolean => segmentsOf(model.id).some((segment) => /^\d+$/.test(segment));

// Tier an alias speaks for: its id up to the context-window suffix (opus[1m] to opus), matching the segment every
// versioned id in that tier carries. 'default' names no tier.
const tierOf = (alias: Model): string => alias.id.split("[")[0]!;

// Efforts and badges come only per tier; a versioned row inherits them from its alias unless it has its own.
// description is not inherited: it names one version.
const withTierCapabilities = (model: Model, aliases: readonly Model[]): Model => {
    if (model.efforts !== undefined || model.badges !== undefined) {
        return model;
    }
    const alias = aliases.find((candidate) => segmentsOf(model.id).includes(tierOf(candidate)));
    if (alias === undefined) {
        return model;
    }
    return {
        ...model,
        ...(alias.efforts !== undefined ? { efforts: alias.efforts } : {}),
        ...(alias.badges !== undefined ? { badges: alias.badges } : {}),
    };
};

const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=100";

const RestCatalogSchema = z.object({ data: z.array(z.object({ id: z.string().min(1), display_name: z.string().optional() })) });

// Stays open, yielding nothing, until aborted. supportedModels() is a control request available only while streaming
// input, so the session must be kept open without a user turn.
async function* pendingInput(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
    });
    // Nothing is ever sent; the empty delegation just satisfies the generator contract.
    yield* [];
}

// How long the CLI may take to start and answer before its probe counts as failed. Twice a REST read's allowance: a cold
// CLI on a busy machine is slow without being stuck, and a probe given up on starts again from nothing.
export const CLI_PROBE_TIMEOUT_MS = 20_000;

// Rejects with the signal's reason once it aborts; never resolves.
const abortedBy = (signal: AbortSignal): Promise<never> =>
    new Promise((_, reject) => {
        const fail = (): void => reject(signal.reason);
        if (signal.aborted) {
            fail();
            return;
        }
        signal.addEventListener("abort", fail, { once: true });
    });

// Asks the CLI for its models over a throwaway streaming session, then disposes it. Throws on start/auth failure, so
// the caller falls back to the persisted catalog, then the aliases. `signal` ends the session, and its process, early.
const discoverClaudeModels = async (oauthToken: string | undefined, cwd: string, signal: AbortSignal): Promise<Model[]> => {
    const abort = new AbortController();
    signal.addEventListener("abort", () => abort.abort(), { once: true });
    const options: Options = {
        cwd,
        abortController: abort,
        env: {
            ...process.env,
            // Claude Code refuses to run under root unless the environment is marked already-sandboxed.
            IS_SANDBOX: "1",
            // No account: the container's own key, which the daemon's sealed environment no longer hands down.
            ...(oauthToken !== undefined ? { CLAUDE_CODE_OAUTH_TOKEN: oauthToken } : containerKeyEnv("claude")),
        },
    };
    const session = sdk().query({ prompt: pendingInput(abort.signal), options });
    try {
        // The same session answers the CLI's slash commands, so a `/code-review` typed before any turn runs is already
        // known for one (agent-commands.ts); a failure costs that head start, never the models.
        // allow(silent-catch): an unread command list leaves the first turn to learn it, as before this probe asked
        const [models, commands] = await Promise.all([session.supportedModels(), session.supportedCommands().catch(() => [])]);
        recordProbedCommands(
            "claude",
            commands.map((command) => ({
                name: command.name,
                description: command.description,
                ...opt("hint", command.argumentHint || undefined),
                builtin: command.builtin === true,
            })),
        );
        return models.map((model) => {
            const entry: Model = { id: model.value, label: model.displayName };
            if (model.supportedEffortLevels !== undefined) {
                entry.efforts = model.supportedEffortLevels;
            }
            if (model.description !== "") {
                entry.description = model.description;
            }
            // Badges come only from capability flags the SDK reports; a model with neither flag has none.
            const badges: ModelBadge[] = [
                ...(model.supportsAdaptiveThinking === true ? (["reasoning"] as const) : []),
                ...(model.supportsFastMode === true ? (["fast"] as const) : []),
            ];
            if (badges.length > 0) {
                entry.badges = badges;
            }
            return entry;
        });
    } finally {
        abort.abort();
        await session.return(undefined).catch(() => {});
    }
};

// Which token a refusal belongs to, without holding the token: a refreshed or replaced token is a new key, asked afresh.
const tokenKey = (oauthToken: string): string => createHash("sha256").update(oauthToken).digest("hex").slice(0, 16);

// What each token's REST reads last failed with (retry/failure-backoff.ts). One account whose organisation forbids OAuth
// REST was asked on every refresh, five minutes apart, and wrote its 403 105 times in a week: that refusal is permanent
// for the token, so the token is not asked again until it changes; any other failure is written once per outage.
// What a failed read's line carries besides its message.
interface RestFailureFields {
    readonly status?: number;
    readonly error?: string;
    readonly body?: string;
    readonly issues?: readonly z.core.$ZodIssue[];
}

interface RestRead {
    readonly fetchImpl: typeof fetch;
    readonly logger: Pick<Logger, "warn">;
    readonly failures: FailureTracker;
}

// Versioned catalog from Anthropic's REST /v1/models under one OAuth token; display_name rides straight into label.
// undefined is a refusal or outage, distinct from an empty list, so the caller can try the next credential.
const fetchApiModels = async (oauthToken: string, { fetchImpl, logger, failures }: RestRead): Promise<Model[] | undefined> => {
    const key = tokenKey(oauthToken);
    const failed = (state: string, fields: RestFailureFields, message: string, permanent = false): undefined => {
        if (failures.failed(key, state, { permanent }).log) {
            logger.warn({ ...fields, retry: permanent ? "when this credential changes" : undefined }, message);
        }
        return undefined;
    };
    const response = await fetchImpl(ANTHROPIC_MODELS_URL, {
        headers: {
            authorization: `Bearer ${oauthToken}`,
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "oauth-2025-04-20",
        },
        // A stalled catalog counts as unreachable, so the next credential (then the persisted catalog) is tried.
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    }).catch((error: unknown) =>
        failed(`unreachable:${errorMessage(error)}`, { error: errorMessage(error) }, "claude models: REST catalog unreachable"),
    );
    if (response === undefined) {
        return undefined;
    }
    if (!response.ok) {
        const body = await response.text().catch(() => "");
        // Only this catalog read stops asking; the seat check and a turn's own refusal read the same words their own way.
        const permanent = response.status === 403 && isOrgDisabledText(body);
        return failed(`${response.status}`, { status: response.status, body: body.slice(0, 300) }, "claude models: REST catalog refused", permanent);
    }
    // An unreadable 200 is a refusal, not an empty catalog: filed as live, [] would shrink the picker to the CLI's rows.
    const catalog = RestCatalogSchema.safeParse(await response.json().catch(() => undefined));
    if (!catalog.success) {
        return failed("unreadable", { status: response.status, issues: catalog.error.issues.slice(0, 3) }, "claude models: REST catalog unreadable");
    }
    failures.succeeded(key);
    return catalog.data.data.map((model) => ({ id: model.id, label: model.display_name ?? humanizeModelId(model.id) }));
};

// The first credential the REST catalog answers for, tried in order. One account's org can forbid OAuth REST
// (oauth_not_allowed_for_organization) or be rate-limited while another answers; the catalog is the same for every
// subscription, so any 200 is the catalog. undefined when no token answered, including when there was none to ask
// with: a sandbox before its first sign-in has no REST catalog either, and the CLI's own list is not one (it names a
// version for Fable alone), so taking it as the whole answer showed a new sandbox one Claude model. A token its
// organisation refused is skipped until it changes.
const discoverApiModels = async (tokens: readonly string[], read: RestRead): Promise<Model[] | undefined> => {
    for (const token of tokens) {
        if (!read.failures.due(tokenKey(token))) {
            continue;
        }
        const models = await fetchApiModels(token, read);
        if (models !== undefined) {
            return models;
        }
    }
    return undefined;
};

// Versioned rows are the catalog, in the REST order (newest first), so models[0] is the newest model with no local
// ranking. An alias reporting a versioned id leads and dedups against the REST row, so a shared id renders once.
const mergeCatalogs = (aliases: readonly Model[], versioned: readonly Model[]): Model[] => {
    const aliasVersions = aliases.filter(namesVersion);
    const seen = new Set(aliasVersions.map((model) => model.id));
    return [...aliasVersions, ...versioned.filter((model) => !seen.has(model.id))].map((model) => withTierCapabilities(model, aliases));
};

export interface ClaudeCatalog {
    // Never empty; accountId picks the credential, else the first connected account or the container token.
    readonly models: (accountId?: string) => Promise<{ models: Model[]; default: string }>;
    // Drops the cached answer, so the next read discovers with whatever credentials are stored now. The account door
    // calls it on connect and disconnect: the answer depends on which tokens it was asked with, and the cache is not
    // keyed by them.
    readonly forget: () => void;
}

// How long a catalog answer stands before REST is asked again. A new model is listed by /v1/models the moment Anthropic
// launches it, so this is the delay before the picker can offer one; the read is a single HTTP call, because the CLI
// half of the merge is held for the daemon's life (cliAliases below) rather than re-probed with it. A minute, as the
// other catalogs read over HTTP: what a parent's `providers` lists, and an entry kept on the latest of its line, are read
// off this answer.
export const MODELS_TTL_MS = 60_000;

// Default is the provider's own first-listed model. Naming a tier here would silently break the moment Anthropic
// renames its flagship; list order is the only thing that stays correct.
const withDefault = (models: readonly Model[]): { models: Model[]; default: string } => ({ models: [...models], default: models[0]!.id });

// discover and fetchImpl are injectable: the real discovery spawns the CLI, which inherits the ambient environment, so
// withholding a token alone doesn't stop a test reaching a live CLI.
export const createClaudeCatalog = (
    claudeStore: ClaudeStore,
    config: Config,
    cwd: string,
    persistPath: string,
    discover: (oauthToken: string | undefined, cwd: string, signal: AbortSignal) => Promise<Model[]> = discoverClaudeModels,
    fetchImpl: typeof fetch = fetch,
    logger: Pick<Logger, "warn"> = { warn: () => {} },
): ClaudeCatalog => {
    // Every usable credential, the asked-for (else first-connected) account first, the container token last.
    const oauthTokens = async (accountId?: string): Promise<string[]> => {
        const accounts = await claudeStore.list();
        const ordered =
            accountId === undefined ? accounts : [...accounts.filter((a) => a.id === accountId), ...accounts.filter((a) => a.id !== accountId)];
        const tokens: string[] = [];
        for (const account of ordered) {
            const token = await ensureFreshToken(claudeStore, account.id).catch(() => undefined);
            if (token !== undefined) {
                tokens.push(token);
            }
        }
        if (config.claudeCodeOauthToken !== "") {
            tokens.push(config.claudeCodeOauthToken);
        }
        return tokens;
    };

    let rest: RestRead = { fetchImpl, logger, failures: createFailureTracker() };

    // Parsed through the schema, not trusted; an older or truncated record degrades to the floor, not a half-row.
    const store = cacheFile<Model[]>(persistPath, {
        parse: (raw) => z.array(ModelSchema).safeParse(raw).data?.filter(namesVersion),
        fallback: () => [],
    });

    // The CLI's list is compiled into the binary the daemon runs, so it cannot change before a restart: one probe that
    // answered stands until then (or until forget, since the account it ran under may have gone). Spawning the CLI is
    // the expensive half of a discovery; holding it here is what lets the REST half be re-read every minute. A
    // probe that failed or answered nothing is not held, so the next discovery tries again. Nor is one that never
    // answers: every catalog read waits on it, and with them the capacity picture (placement.ts pickModelOf), so a CLI
    // that hung left both unanswered until a restart (run 51557985581).
    let cliAliases: Promise<Model[]> | undefined;
    const aliasesFor = (oauthToken: string | undefined): Promise<Model[]> => {
        if (cliAliases !== undefined) {
            return cliAliases;
        }
        const signal = AbortSignal.timeout(CLI_PROBE_TIMEOUT_MS);
        // Raced as well as signalled: a session told to stop may never settle what it was asked.
        const probe = Promise.race([discover(oauthToken, cwd, signal), abortedBy(signal)]).catch((error: unknown) => {
            // Without the CLI's aliases every versioned row loses its effort levels and badges.
            logger.warn({ err: error }, "claude models: CLI discovery failed");
            return [];
        });
        cliAliases = probe;
        void probe.then((models) => {
            if (models.length === 0 && cliAliases === probe) {
                cliAliases = undefined;
            }
        });
        return probe;
    };

    const catalog = discoveredCatalog({
        ttlMs: MODELS_TTL_MS,
        // Both sources run concurrently; either alone still yields a usable list.
        discover: async (accountId?: string) => {
            const tokens = await oauthTokens(accountId);
            const [aliases, versioned] = await Promise.all([aliasesFor(tokens[0]), discoverApiModels(tokens, rest)]);
            if (versioned !== undefined) {
                return mergeCatalogs(aliases, versioned);
            }
            // Every REST token refused, or none to ask with: the CLI alone names at most the tiers it ships with ids
            // (claude-fable-5-1), and serving that as live would file it as last-known-good and shrink the picker to
            // one row. The persisted list (else the seed floor) stands in for the missing REST rows.
            const stored = await store.read();
            return mergeCatalogs(aliases, stored.length > 0 ? stored : CLAUDE_SEED_MODELS);
        },
        idOf: (model) => model.id,
        store,
        toStored: (models) => [...models],
        seed: CLAUDE_SEED_MODELS,
        fromLive: withDefault,
        fromStored: withDefault,
    });
    return {
        models: catalog.models,
        forget: () => {
            cliAliases = undefined;
            // An account connected or disconnected: every token is asked afresh.
            rest = { fetchImpl, logger, failures: createFailureTracker() };
            catalog.forget();
        },
    };
};
