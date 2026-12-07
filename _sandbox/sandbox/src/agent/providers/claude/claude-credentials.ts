import { createHash, randomBytes, randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { access, mkdir, open, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { FetchJsonError, fetchJson } from "@intentic/base/fetch-json";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Logger } from "pino";
import { z } from "zod";
import { accountFiles } from "../accounts/account-files.js";
import { opt } from "../../../opt.js";

// Claude subscription OAuth (PKCE) against the public Claude Code client; the sandbox owns these credentials, not the
// platform. The constants mirror claude setup-token and are unofficial. Two redirects, the two Claude Code itself uses:
// Anthropic's own page, which shows code#state for the caller to paste back to exchangeCode, and a loopback address
// (`http://localhost:<port>/callback`, any port) where the CLI would be listening. The sandbox is not on the browser's
// machine, so the loopback one is offered only when a device or browser of the owner's watches it there
// (loopback-bridge.ts), and the landing it catches is exchanged here like a paste.
const CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const TOKEN_URL = "https://console.anthropic.com/v1/oauth/token";
const REDIRECT_URI = "https://console.anthropic.com/oauth/code/callback";
export const CLAUDE_LOOPBACK_PATH = "/callback";
export const claudeLoopbackRedirect = (port: number): string => `http://localhost:${port}${CLAUDE_LOOPBACK_PATH}`;
const SCOPES = "org:create_api_key user:profile user:inference";
// Who the sandbox says it is when it asks Anthropic directly as Claude Code does: the limit-reset reads
// (claude-limit-reset.ts) and the seat probe (claude-seat-check.ts).
export const CLAUDE_CLI_USER_AGENT = "claude-cli/2.1.257 (external, cli)";

// A replayed refresh token revokes the whole family; a refresh runs at most once per rotation.

// How far ahead of expiry to refresh; a turn's token is snapshotted into its subprocess env and can't be renewed.
const REFRESH_AHEAD_MS = 30 * 60_000;

// Age at which rotation proceeds despite held turns; waiting longer risks failing the next turn too.
const ROTATE_REGARDLESS_MS = 2 * 60_000;

// How early rotation starts hunting a quiet gap; release-triggered, since a timer alone misses short gaps.
const OPPORTUNISTIC_AHEAD_MS = 4 * 60 * 60_000;

// Count of turns holding each account's token; only whether rotating would break one matters, not which turns.
const holders = new Map<string, number>();

// Set by startClaudeRefresh (claude-refresh.ts, onQuietMoment); module-scoped since only the release closure, not each turn, learns of a gap.
let releaseQuiet: ((id: string) => void) | undefined;

/** What the last turn's release on an account calls, undefined to call nothing: the proactive refresh's quiet moment. */
export const onQuietMoment = (heard: ((id: string) => void) | undefined): void => {
    releaseQuiet = heard;
};

// Claims the account for a turn's lifetime; the release must run in that turn's finally. Called only for a turn on a
// stored credential, the container-env fallback has no rotation to defer.
export const holdAccount = (id: string): (() => void) => {
    holders.set(id, (holders.get(id) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        const remaining = (holders.get(id) ?? 1) - 1;
        if (remaining > 0) {
            holders.set(id, remaining);
            return;
        }
        holders.delete(id);
        // Fires the rotation now, not on the next timer tick, since inter-turn gaps are often shorter than it.
        releaseQuiet?.(id);
    };
};

// Whether to postpone rotation: someone holds the token, and it has enough life left that waiting is safe.
const deferrable = (account: StoredAccount, now: number): boolean =>
    (holders.get(account.id) ?? 0) > 0 && account.expiresAt !== undefined && account.expiresAt - now > ROTATE_REGARDLESS_MS;

// A refresh is one HTTPS round-trip; a lock older than this belongs to a process that died holding it.
const LOCK_STALE_MS = 30_000;
// How long to wait for the lock before refreshing unlocked; skipping the refresh would fail the turn instead.
const LOCK_WAIT_MS = 15_000;
// How often a waiter tries the lock again where its directory cannot be watched for the holder letting go.
const LOCK_RETRY_MS = 100;

// Resolves once something moves the lock file at `path` (its holder takes it away, or a rival makes it), at once if it is
// already gone, or at `until`. Woken by the store directory's watch since 2026-12-07; it tried again every 100 ms before,
// and still does where the directory cannot be watched.
const untilLockMoves = (path: string, until: number): Promise<void> =>
    new Promise((resolve) => {
        const name = basename(path);
        let close = (): void => undefined;
        let wait = Math.max(0, until - Date.now());
        const moved = (): void => {
            clearTimeout(timer);
            close();
            resolve();
        };
        try {
            const watcher = watch(dirname(path), { persistent: false }, (_event, changed) => {
                if (changed === name || changed === null) {
                    moved();
                }
            });
            watcher.on("error", moved);
            close = () => watcher.close();
        } catch {
            wait = Math.min(wait, LOCK_RETRY_MS);
        }
        const timer = setTimeout(moved, wait);
        // Asked once the watch is up, so a holder letting go between the refused take and the watch is not waited out.
        void access(path).catch(moved);
    });

const base64url = (buffer: Buffer): string => buffer.toString("base64url");

export interface AuthorizeChallenge {
    readonly authorizeUrl: string;
    readonly verifier: string;
    readonly state: string;
    // Where Anthropic sends the browser, which the exchange must name identically.
    readonly redirectUri: string;
}

// Builds the authorize URL plus the PKCE verifier/state round-tripped to exchangeCode. Only the challenge travels to
// the browser; the verifier stays with the caller (the account door's pending attempts), never on the wire. Anthropic's
// paste page unless a redirect is named.
export const buildAuthorizeUrl = (redirectUri: string = REDIRECT_URI): AuthorizeChallenge => {
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(32));
    return { authorizeUrl: authorizeUrlFor({ verifier, state }, redirectUri), verifier, state, redirectUri };
};

// The same challenge, addressed to another redirect: the door arms the loopback watch before it knows whether anyone
// is watching, and falls back to the paste page on the challenge it already holds.
export const authorizeUrlFor = (challenge: Pick<AuthorizeChallenge, "verifier" | "state">, redirectUri: string): string => {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set("code", "true");
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", SCOPES);
    url.searchParams.set("code_challenge", base64url(createHash("sha256").update(challenge.verifier).digest()));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", challenge.state);
    return url.toString();
};

export const CLAUDE_PASTE_REDIRECT = REDIRECT_URI;

// Token set from an exchange/refresh: tokens, an epoch-ms expiry, and the identity that tells two connections of the
// same provider apart. Both identity fields are optional; without them the user names the account by hand.
const TokenSetSchema = z.object({
    accessToken: z.string(),
    refreshToken: z.string().optional(),
    expiresAt: z.number().optional(),
    scope: z.string().optional(),
    email: z.string().optional(),
    organization: z.string().optional(),
    // Anthropic's own ids for the seat (2026-11-24): never shown, only hashed together into the fingerprint another of
    // the owner's sandboxes signed in to the same seat knows it by (agent/providers/accounts/pool-signals.ts). Both, because one
    // organisation uuid covers every seat of a Team org and each seat is metered on its own. Absent on an account
    // stored before, until its next refresh.
    accountUuid: z.string().optional(),
    organizationUuid: z.string().optional(),
});
export type TokenSet = z.infer<typeof TokenSetSchema>;

// Persisted account: a token set plus identity, one file per account under the store dir. A schema, not a bare
// interface: the dir also holds the catalog's models.json, and reads are parsed, not trusted.
const StoredAccountSchema = TokenSetSchema.extend({
    id: z.string(),
    // Only a name the user typed; absent means the display name is derived at read time, not frozen here.
    label: z.string().optional(),
    connectedAt: z.number(), // epoch ms
    // Set when the refresh token is dead (invalid_grant); only a reconnect fixes it. Shown via revokedReason.
    revokedAt: z.number().optional(),
    revokedReason: z.string().optional(),
});
export type StoredAccount = z.infer<typeof StoredAccountSchema>;

// Row name: typed label, else the provider identity, else 'Claude'. Derived on every read, never stored, so a later
// refresh renames the row on its own.
export const displayLabel = (stored: Pick<StoredAccount, "label" | "email">): string => stored.label?.trim() || stored.email || "Claude";

// Metadata view (no tokens) for the account list. A revoked credential surfaces as needsReauth/detail, the same pair
// Codex uses; identity travels alongside the label so a rename still shows whose account it is.
export const toAccount = (stored: StoredAccount): OauthAccount => ({
    id: stored.id,
    label: displayLabel(stored),
    connectedAt: stored.connectedAt,
    ...(stored.email !== undefined ? { email: stored.email } : {}),
    ...(stored.organization !== undefined ? { organization: stored.organization } : {}),
    ...(stored.scope !== undefined ? { scope: stored.scope } : {}),
    ...(stored.revokedAt !== undefined ? { needsReauth: true, detail: stored.revokedReason ?? "Signed out, reconnect to keep using it." } : {}),
});

// Token-endpoint response shape; everything but access_token is optional since it's the provider's to send, and a
// field of the wrong shape reads as absent rather than failing the grant (see readIdentity).
const tokenResponseSchema = z.object({
    access_token: z.string(),
    refresh_token: z.string().optional().catch(undefined),
    expires_in: z.number().optional().catch(undefined),
    scope: z.string().optional().catch(undefined),
    account: z.object({ email_address: z.string().optional().catch(undefined), uuid: z.string().optional().catch(undefined) }).optional().catch(undefined),
    organization: z.object({ name: z.string().optional().catch(undefined), uuid: z.string().optional().catch(undefined) }).optional().catch(undefined),
});
type TokenResponse = z.infer<typeof tokenResponseSchema>;

const OAuthErrorBodySchema = z.object({ error: z.string() });
const OAUTH_ERROR_FIELD = /"error"\s*:\s*"([^"]+)"/;

// The `error` code of an OAuth error body, whole or cut short.
const oauthErrorCode = (body: string): string | undefined => {
    try {
        const parsed = OAuthErrorBodySchema.safeParse(JSON.parse(body));
        if (parsed.success) {
            return parsed.data.error;
        }
    } catch {
        // allow(silent-catch): a body cut at its bound is not JSON; the key is still read below.
    }
    return OAUTH_ERROR_FIELD.exec(body)?.[1];
};

// A non-2xx from the token endpoint; invalidGrant distinguishes a dead refresh token (stop retrying) from a transient
// failure. `body` is the start of the endpoint's answer, one bounded line, which is where OAuth puts its `error` code.
export class TokenRequestError extends Error {
    constructor(
        readonly status: number,
        readonly body: string,
    ) {
        super(`Claude token request failed (${status}). ${body}`.trim());
    }

    // OAuth's own error code (RFC 6749 §5.2), read from the body's `error` field rather than anywhere in it, so a
    // description that merely mentions the code is not it. A body cut short of valid JSON is read by the same key.
    get invalidGrant(): boolean {
        return oauthErrorCode(this.body) === "invalid_grant";
    }
}

// Identity fields are undocumented, so a shape change may cost the name, never the credential. Keys are omitted rather
// than set to undefined, since an empty key would erase an identity a refresh already knew.
const nonEmpty = (value: string | undefined): string | undefined => (value === "" ? undefined : value);
const readIdentity = (json: TokenResponse): Pick<TokenSet, "email" | "organization" | "accountUuid" | "organizationUuid"> => ({
    ...opt("email", nonEmpty(json.account?.email_address)),
    ...opt("organization", nonEmpty(json.organization?.name)),
    ...opt("accountUuid", nonEmpty(json.account?.uuid)),
    ...opt("organizationUuid", nonEmpty(json.organization?.uuid)),
});

// Timeout for the token endpoint; fetch has no timeout of its own, and callers here must never hang.
const TOKEN_REQUEST_TIMEOUT_MS = 20_000;

const requestTokens = async (body: Record<string, string>): Promise<TokenSet> => {
    let answer: unknown;
    try {
        answer = await fetchJson(TOKEN_URL, { method: "POST", json: body, timeoutMs: TOKEN_REQUEST_TIMEOUT_MS, label: "Claude token request" });
    } catch (error) {
        if (!(error instanceof FetchJsonError)) {
            throw error;
        }
        // A refusal's body is cut to one bounded line, where an HTML error page used to land in the log whole.
        if (error.kind === "status" && error.status !== undefined) {
            throw new TokenRequestError(error.status, error.body ?? "");
        }
        // A 200 that is not JSON could still carry tokens, so its excerpt never reaches a message or a log.
        if (error.kind === "parse") {
            throw new Error("Claude token request answered something that is not JSON", { cause: error });
        }
        // A timeout or a dead socket is not a TokenRequestError, so it reads as transient, never as invalid_grant.
        throw error;
    }
    const parsed = tokenResponseSchema.safeParse(answer);
    // Says only what is missing: the answer itself may hold a refresh token, so none of it goes into the message.
    if (!parsed.success) {
        throw new Error("Claude token request answered without an access_token");
    }
    const json = parsed.data;
    return {
        accessToken: json.access_token,
        ...(json.refresh_token !== undefined ? { refreshToken: json.refresh_token } : {}),
        ...(typeof json.expires_in === "number" ? { expiresAt: Date.now() + json.expires_in * 1000 } : {}),
        ...(json.scope !== undefined ? { scope: json.scope } : {}),
        // Read on refresh too, same endpoint/envelope, so an account with no identity learns it on its next rotation.
        ...readIdentity(json),
    };
};

// What came back from the browser, whichever redirect it took: Anthropic's page shows `code#state` (or a bare code), a
// loopback landing is an address whose query holds both. Blank fields where the text carried none; `error` only where
// the provider sent one instead of a grant.
export interface ClaudeGrant {
    readonly code: string;
    readonly state: string;
    readonly error?: string;
}

const grantFromQuery = (query: URLSearchParams): ClaudeGrant => {
    const grant = { code: (query.get("code") ?? "").trim(), state: (query.get("state") ?? "").trim() };
    const error = query.get("error_description")?.trim() || query.get("error")?.trim() || "";
    return error === "" ? grant : { ...grant, error };
};

export const parseClaudeGrant = (text: string): ClaudeGrant => {
    const trimmed = text.trim();
    if (/^https?:\/\//i.test(trimmed) || trimmed.includes("?")) {
        try {
            return grantFromQuery(new URL(trimmed).searchParams);
        } catch {
            return grantFromQuery(new URLSearchParams(trimmed.slice(trimmed.indexOf("?") + 1)));
        }
    }
    const [code = "", state = ""] = trimmed.split("#");
    return { code: code.trim(), state: state.trim() };
};

// Accepts Anthropic's pasted `code#state`, a bare code, or a loopback landing address. `redirectUri` is the one the
// attempt's authorize URL named, which Anthropic requires again here. Returns the raw token set; the caller tags it
// with an account identity before store.write.
export const exchangeCode = (pastedCode: string, verifier: string, fallbackState: string, redirectUri: string = REDIRECT_URI): Promise<TokenSet> => {
    const parsed = parseClaudeGrant(pastedCode);
    return requestTokens({
        grant_type: "authorization_code",
        code: parsed.code,
        state: parsed.state === "" ? fallbackState : parsed.state,
        client_id: CLIENT_ID,
        redirect_uri: redirectUri,
        code_verifier: verifier,
    });
};

// Tags a freshly-exchanged token set with a new account id. A blank label is stored as no label, so the row reads as
// the provider identity instead.
export const newAccount = (tokens: TokenSet, label: string): StoredAccount => ({
    id: randomUUID(),
    ...(label.trim() !== "" ? { label: label.trim() } : {}),
    connectedAt: Date.now(),
    ...tokens,
});

// A sign-in for an identity already on file (account-identity.ts `sameAccount`) lands on that account: same id, and the
// revoke mark goes with the dead tokens. A label typed now renames it; none keeps the old name.
export const reconnectAccount = (stored: StoredAccount, tokens: TokenSet, label: string): StoredAccount => {
    const { revokedAt: _revokedAt, revokedReason: _revokedReason, accessToken: _a, refreshToken: _r, expiresAt: _e, scope: _s, ...kept } = stored;
    return { ...kept, ...tokens, ...(label.trim() !== "" ? { label: label.trim() } : {}) };
};

// Renames a stored account; a blank label drops the key rather than freezing the derived name, so the row keeps
// following the identity. Caller owns the write.
export const renameAccount = (stored: StoredAccount, label: string): StoredAccount => {
    const { label: _previous, ...rest } = stored;
    return { ...rest, ...(label.trim() !== "" ? { label: label.trim() } : {}) };
};

export type RefreshFn = (refreshToken: string) => Promise<TokenSet>;

export const refreshTokens: RefreshFn = (refreshToken) => requestTokens({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: CLIENT_ID });

// Credential store, injected so tests need no filesystem; keyed by account id. withRefreshLock lives here since only
// the store knows which processes share its dir.
export interface ClaudeStore {
    readonly read: (id: string) => Promise<StoredAccount | undefined>;
    readonly write: (account: StoredAccount) => Promise<void>;
    readonly clear: (id: string) => Promise<void>;
    readonly list: () => Promise<OauthAccount[]>;
    // Runs act with no other holder, in this process or any other, touching that account's tokens.
    readonly withRefreshLock: <T>(id: string, act: () => Promise<T>) => Promise<T>;
    readonly logger: Logger;
    // Hears each account this store writes or clears (a sign-in, a rotation, a removal); answers the stop. Absent on a
    // store that announces nothing, whose refresh plans from its own looks alone.
    readonly changed?: (heard: () => void) => () => void;
}

// A JSON file store: one <id>.json per account under <workspace>/.intentic/secrets/auth/claude/ (outside the three repos).
export const fileClaudeStore = (dir: string, logger: Logger): ClaudeStore => {
    // The catalog's models.json shares this directory, and reads as no account.
    const files = accountFiles(dir, StoredAccountSchema);
    const lockPath = (id: string): string => join(dir, `${id}.refresh.lock`);
    // Takes the lock file, or explains why it proceeds without it. Exclusive create is the lock: two processes racing
    // `wx` on one path, exactly one wins.
    const acquire = async (id: string): Promise<boolean> => {
        const deadline = Date.now() + LOCK_WAIT_MS;
        // allow(product-polling): each pass waits on the lock directory's watch (untilLockMoves) up to the deadline or the lock's going stale; only a directory inotify refuses is tried again on a short clock.
        for (;;) {
            try {
                const handle = await open(lockPath(id), "wx");
                await handle.writeFile(`${process.pid}\n`);
                await handle.close();
                return true;
            } catch {
                // A holder that died mid-refresh leaves the lock behind forever; a stale one is stolen rather than
                // waited on.
                const age = await stat(lockPath(id))
                    .then((info) => Date.now() - info.mtimeMs)
                    .catch(() => 0);
                if (age > LOCK_STALE_MS) {
                    logger.warn({ account: id, ageMs: age }, "claude refresh lock is stale, stealing it");
                    await rm(lockPath(id), { force: true });
                    continue;
                }
                if (Date.now() >= deadline) {
                    // Refusing to refresh fails the turn outright, worse than the race being guarded against; proceed,
                    // loudly.
                    logger.error({ account: id }, "claude refresh lock not obtained within the wait, refreshing unlocked");
                    return false;
                }
                // Woken when the holder lets go, or when the lock would go stale, whichever comes first.
                await untilLockMoves(lockPath(id), Math.min(deadline, Date.now() + LOCK_STALE_MS - age + 1));
            }
        }
    };
    const listeners = new Set<() => void>();
    const told = (): void => {
        for (const heard of listeners) {
            heard();
        }
    };
    return {
        logger,
        read: files.read,
        write: async (account) => {
            await files.write(account);
            told();
        },
        clear: async (id) => {
            await files.remove(id);
            await rm(lockPath(id), { force: true });
            told();
        },
        changed: (heard) => {
            listeners.add(heard);
            return () => void listeners.delete(heard);
        },
        list: async () => (await files.list()).map(toAccount),
        withRefreshLock: async (id, act) => {
            await mkdir(dir, { recursive: true });
            const held = await acquire(id);
            try {
                return await act();
            } finally {
                if (held) {
                    await rm(lockPath(id), { force: true });
                }
            }
        },
    };
};

// In-flight refreshes by account id, so a turn burst's callers share one promise instead of N file-lock waits.
const refreshes = new SingleFlight<string, string | undefined>();

const usable = (account: StoredAccount): boolean => account.expiresAt === undefined || account.expiresAt - Date.now() > REFRESH_AHEAD_MS;

// Rotates the account's tokens, superseding `spent`. Under the lock, if the stored token already moved on, adopts it
// instead of refreshing again, since refreshing would replay an already-redeemed refresh token.
const rotate = async (store: ClaudeStore, id: string, spent: string | undefined, refresh: RefreshFn): Promise<string | undefined> =>
    refreshes.run(id, () =>
        store.withRefreshLock(id, async () => {
            const current = await store.read(id);
            if (current === undefined || current.revokedAt !== undefined) {
                return undefined;
            }
            if (current.accessToken !== spent) {
                store.logger.debug({ account: id }, "claude token already rotated by another holder, adopting it");
                return current.accessToken;
            }
            if (current.refreshToken === undefined) {
                return current.accessToken;
            }
            try {
                const refreshed = await refresh(current.refreshToken);
                const next: StoredAccount = { ...current, ...refreshed, refreshToken: refreshed.refreshToken ?? current.refreshToken };
                await store.write(next);
                store.logger.info({ account: id, expiresAt: next.expiresAt }, "claude token refreshed");
                return next.accessToken;
            } catch (error) {
                if (!(error instanceof TokenRequestError) || !error.invalidGrant) {
                    throw error;
                }
                // Terminal: recorded so nothing retries this token, since replaying it revokes every sibling token too.
                await store.write({
                    ...current,
                    revokedAt: Date.now(),
                    revokedReason: "Claude sign-in was revoked, reconnect to keep using this account.",
                });
                store.logger.warn({ account: id }, "claude refresh token rejected (invalid_grant), marked revoked");
                return undefined;
            }
        }),
    );

// Returns a usable access token, refreshing and persisting first if expired or close to it. undefined when unconnected
// or revoked; callers then fall back to the container's ANTHROPIC_API_KEY/CLAUDE_CODE_OAUTH_TOKEN env.
export const ensureFreshToken = async (store: ClaudeStore, id: string, refresh: RefreshFn = refreshTokens): Promise<string | undefined> => {
    // Waits for any in-flight rotation first, so a new turn never snapshots the token that rotation is superseding.
    await refreshes.joined(id)?.catch(() => undefined);
    const account = await store.read(id);
    if (account === undefined || account.revokedAt !== undefined) {
        return undefined;
    }
    if (usable(account) || account.refreshToken === undefined) {
        return account.accessToken;
    }
    // Live turns hold this exact token (ROTATE_REGARDLESS_MS); a starting turn resolves through this same path too.
    if (deferrable(account, Date.now())) {
        store.logger.debug({ account: id }, "claude token rotation deferred, turns are holding it");
        return account.accessToken;
    }
    // Past the floor with turns holding it: they 401 and are resumed; logged so the collision is visible.
    const breaking = holders.get(id) ?? 0;
    if (breaking > 0) {
        store.logger.warn(
            { account: id, turns: breaking, expiresAt: account.expiresAt },
            "claude token rotating with turns still holding it: they will be refused and resumed",
        );
    }
    return rotate(store, id, account.accessToken, refresh);
};

// Mints a replacement for a token the API just rejected, regardless of its recorded expiry: the auth re-run's re-mint
// (turn-resume.ts), a runner's borrowed token, and the CLI's mid-turn ask, which the CLI does not make today
// (claude-code-runner.ts OauthRecoveryOptions). Returning the same token back tells the CLI the credential is genuinely dead.
export const replaceRejectedToken = (
    store: ClaudeStore,
    id: string,
    rejected: string,
    refresh: RefreshFn = refreshTokens,
): Promise<string | undefined> => rotate(store, id, rejected, refresh);

// Rotates when nobody holds the token and it is within OPPORTUNISTIC_AHEAD_MS of expiry. Failure is logged and left;
// the token is still valid for hours, and the next gap tries again.
export const rotateWhileQuiet = async (store: ClaudeStore, id: string, refresh: RefreshFn): Promise<void> => {
    if ((holders.get(id) ?? 0) > 0) {
        return;
    }
    const account = await store.read(id);
    if (account === undefined || account.revokedAt !== undefined || account.refreshToken === undefined) {
        return;
    }
    if (account.expiresAt === undefined || account.expiresAt - Date.now() > OPPORTUNISTIC_AHEAD_MS) {
        return;
    }
    await rotate(store, id, account.accessToken, refresh).catch((error: unknown) =>
        store.logger.warn({ err: error, account: id }, "claude quiet-moment refresh failed, the next gap retries"),
    );
};

// When an account next wants a look, `now` being just after one: the start of the window its rotation hunts a quiet gap
// in; inside the window, the lazy refresh's moment and then the moment rotation goes ahead past held turns, or `retryMs`
// on where no turn holds it, since the look just made then rotated nothing (its refresh failed). A turn holding it
// rotates it as the last one lets go (holdAccount). Undefined where nothing will need refreshing: no expiry, no refresh
// token, revoked.
export const refreshDueAt = (account: StoredAccount, now: number, retryMs: number): number | undefined => {
    if (account.revokedAt !== undefined || account.refreshToken === undefined || account.expiresAt === undefined) {
        return undefined;
    }
    const quietFrom = account.expiresAt - OPPORTUNISTIC_AHEAD_MS;
    if (quietFrom > now) {
        return quietFrom;
    }
    const next = [account.expiresAt - REFRESH_AHEAD_MS, account.expiresAt - ROTATE_REGARDLESS_MS].find((at) => at > now) ?? now + retryMs;
    return (holders.get(account.id) ?? 0) > 0 ? next : Math.min(next, now + retryMs);
};
