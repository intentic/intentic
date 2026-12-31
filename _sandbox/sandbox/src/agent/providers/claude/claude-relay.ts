import { type RelayCredentials, tokenDigest } from "../../../privacy/gateway/current-credential.js";
import { type ClaudeStore, currentToken, type RefreshFn, refreshTokens, replaceRejectedToken } from "./claude-credentials.js";

// What the privacy gateway stands in for a stored Claude account's turn (privacy/gateway/current-credential.ts): which
// turns are still running, and each account's current token, from this sandbox's store or, for an account a runner
// borrowed, from what its parent last lent.

// The tokens running turns were given, by digest: how many turns hold each, and the token the gateway last sent in its
// place.
const running = new Map<string, { holders: number; sent?: string }>();

/**
 * A runtime was given `token` and runs until the answer is called, once, in its finally: until then the gateway sends
 * the account's current token in place of this one.
 */
export const holdToken = (token: string): (() => void) => holdDigest(tokenDigest(token));

/** The same for a runtime an earlier daemon gave a token this one knows by its digest alone (agent/run/held). */
export const holdDigest = (digest: string): (() => void) => {
    const entry = running.get(digest) ?? { holders: 0 };
    entry.holders += 1;
    running.set(digest, entry);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        entry.holders -= 1;
        if (entry.holders <= 0 && running.get(digest) === entry) {
            running.delete(digest);
        }
    };
};

/**
 * The token a running turn given `token` last had its requests sent with, which is what a refusal it ended on refused:
 * the account's current one, once a rotation went past the one it started with. `token` itself when the gateway has
 * sent nothing for it, or the turn no longer holds it.
 */
export const servedFor = (token: string): string => running.get(tokenDigest(token))?.sent ?? token;

/** The Claude accounts a runner borrowed from its parent (runners/runner-credentials.ts), whose tokens rotate there. */
export interface BorrowedClaude {
    // The token last lent for the account; undefined for one the parent never lent, which is this runner's own.
    readonly lent: (account: string) => string | undefined;
    // The parent's replacement for `rejected`, through its re-mint door.
    readonly remint: (account: string, rejected: string) => Promise<string | undefined>;
}

export interface RelayCredentialDeps {
    readonly claudeStore: ClaudeStore;
    readonly runnerParent: { readonly current?: { readonly claude?: BorrowedClaude } };
    // The token endpoint a re-mint asks; Anthropic's unless a test stands in for it.
    readonly refresh?: RefreshFn;
}

/** The gateway's source of current tokens: the parent's for an account it lent this runner, this sandbox's store else. */
export const relayCredentials = (deps: RelayCredentialDeps): RelayCredentials => {
    const borrowed = (account: string): BorrowedClaude | undefined => {
        const parent = deps.runnerParent.current?.claude;
        return parent?.lent(account) === undefined ? undefined : parent;
    };
    return {
        held: (digest) => running.has(digest),
        sent: (digest, token) => {
            const entry = running.get(digest);
            if (entry !== undefined) {
                entry.sent = token;
            }
        },
        current: async (account) => borrowed(account)?.lent(account) ?? (await currentToken(deps.claudeStore, account)),
        replace: (account, rejected) =>
            borrowed(account)?.remint(account, rejected) ?? replaceRejectedToken(deps.claudeStore, account, rejected, deps.refresh ?? refreshTokens),
    };
};
