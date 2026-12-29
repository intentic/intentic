import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { GIT_HOOKS_OFF, gitAuthHeader, gitHeaderEnv } from "@intentic/base/git";
import { shellQuote } from "@intentic/sandbox-run/quote";
import type { CapabilityCtx } from "./capability.js";
import { type GitReader, gitReaderFor, type GitSource } from "./credentials/git-connection.js";
import { readRemoteRefs } from "./remote-refs.js";

// Dot-prefixed so it can never collide with an id (ids start alphanumeric); cloning lands here so a half-cloned
// checkout is never visible at the live dir.
const stagingName = (id: string): string => `.${id}.cloning`;

// Where `keepPrevious` sets the outgoing checkout aside: one version back, revertible once validation (which only
// catches broken, not wrong) can no longer help. Dot-prefixed like the staging name.
export const previousDir = (root: string, id: string): string => join(root, `.${id}.previous`);

// One checkout's clones, swaps and deletion run one at a time. An install, an update and a secret rotation each reach
// checkoutInto, whose first step clears the one staging dir they share, so two at once would clone over each other;
// a revert and a removal move or delete the same live dir. Keyed by the live dir, so a plugin and an extension of one
// id never wait on each other. Not reentrant: a task holding it must not call checkoutInto for the same dir.
const checkoutLock = keyedLock<string>();

export const withCheckoutLock = <T>(root: string, id: string, task: () => Promise<T>): Promise<T> => checkoutLock(join(root, id), task);

/**
 * What an install clones with (git-connection.ts), asked of the remote first when a GitHub or GitLab card lends it: a
 * clone that fails says only that git exited, where `ls-remote` says whether the card's token cannot see the repository,
 * and the refusal names that card (remote-refs.ts).
 */
export const installReader = async (ctx: Pick<CapabilityCtx, "capabilities" | "workspace">, source: GitSource): Promise<GitReader> => {
    const reader = await gitReaderFor(ctx.capabilities, source);
    if (reader.connection !== undefined) {
        await readRemoteRefs(ctx.workspace.root, source.url, reader.token, undefined, reader.connection);
    }
    return reader;
};

/** The header a daemon-side clone (`services.git.clone`) authorizes with, read the way an install reads. */
export const cloneAuth = async (
    capabilities: CapabilityCtx["capabilities"],
    source: GitSource,
): Promise<{ readonly authHeader: string } | undefined> => {
    const { token } = await gitReaderFor(capabilities, source);
    return token === undefined ? undefined : { authHeader: gitAuthHeader(token) };
};

export interface CheckoutOptions {
    readonly url: string;
    readonly ref?: string | undefined;
    readonly token?: string | undefined;
    // Inspects the staged checkout before it replaces the live dir; throw to abort the swap.
    readonly validate?: ((staging: string) => Promise<void>) | undefined;
    // Runs after validation, before the live dir changes; stops the outgoing processes only once validation passes.
    readonly beforeSwap?: (() => Promise<void>) | undefined;
    // Keeps the outgoing checkout at previousDir() instead of deleting it, so a bad release can be reverted.
    readonly keepPrevious?: boolean | undefined;
}

// Clones `url` into `<root>/<id>`: stage, optional detached checkout of a pinned ref (full clone; a shallow one can't
// reach an arbitrary sha), optional validate, quiesce, swap. A failure leaves no debris; the previous checkout stays
// live until the swap. A second call for the same checkout waits for the first to finish (withCheckoutLock). The staging
// dir is in the workspace, where a jailed turn could put a hook into it between the clone and the checkout, so neither
// runs hooks while one may be there (Services.repoHooksOff).
export const checkoutInto = async (ctx: CapabilityCtx, session: string, root: string, id: string, options: CheckoutOptions): Promise<void> =>
    withCheckoutLock(root, id, async () => cloneAndSwap(ctx, session, root, id, options));

const cloneAndSwap = async (ctx: CapabilityCtx, session: string, root: string, id: string, options: CheckoutOptions): Promise<void> => {
    const staging = join(root, stagingName(id));
    await ctx.files.mkdir(root);
    // A crashed earlier run may leave a stale staging dir; clear it before cloning.
    await ctx.files.remove(staging);
    const git = ["git", ...((await ctx.repoHooksOff()) === undefined ? [] : GIT_HOOKS_OFF)].join(" ");
    try {
        await ctx.terminalRun.run(session, `${git} clone ${shellQuote(options.url)} ${shellQuote(stagingName(id))}`, {
            cwd: root,
            window: "clone",
            // The token rides the environment, so it never lands in the URL, .git/config or the persisted pane log.
            ...(options.token !== undefined ? { env: gitHeaderEnv(gitAuthHeader(options.token)) } : {}),
        });
        if (options.ref !== undefined) {
            await ctx.terminalRun.run(session, `${git} checkout --detach -q ${shellQuote(options.ref)}`, { cwd: staging, window: "checkout" });
        }
        await options.validate?.(staging);
    } catch (error) {
        await ctx.files.remove(staging);
        throw error;
    }
    await options.beforeSwap?.();
    const live = join(root, id);
    if (options.keepPrevious === true) {
        const previous = previousDir(root, id);
        await ctx.files.remove(previous);
        // ENOENT means a first install with nothing to keep; other errors must abort rather than drop the revert copy.
        try {
            await ctx.files.move(live, previous);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                throw error;
            }
        }
    } else {
        await ctx.files.remove(live);
    }
    await ctx.files.move(staging, live);
};
