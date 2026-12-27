import { orgCopyRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { CopiesState, CopyItem, CopyJob, CopyOffer, CopyPlan, CopySource } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import type { Logger } from "pino";
import { opt, present } from "../../opt.js";
import { orgTakingOutRefusal } from "../../portability/taking-out.js";
import type { S2sIdentity } from "../../s2s/identity/s2s-identity.js";
import type { CopyKind } from "../kind.js";
import { inventoryOf } from "./inventory.js";
import { type CopyDoor, createCopyDoor } from "./source/copy-door.js";
import { openCopyOffers } from "./source/offers.js";
import { createPacks } from "./source/packs.js";
import { diskRoom, type VolumeRoom } from "./target/disk-room.js";
import { openJobStore } from "./target/job-store.js";
import { type CopyJobs, createCopyJobs, type StartItem } from "./target/jobs.js";
import { type CopyLink, createLink, type Link, type LinkDeps, linkFrom } from "./target/link.js";
import { type LivePlan, readPlan } from "./target/plan.js";
import { copyStreams, placingSlots } from "./target/run-items.js";
import type { CopyThreads } from "./threads/copy-threads.js";
import { offerWord, readOfferWord, readRequestWord, requestWord } from "./words.js";

/* COPYING BETWEEN SANDBOXES, both halves in one place: what the routes (copies.routes.ts) call, over the side copied from
 * (source/) and the side copied to (target/). It knows kinds only by their interface (kind.ts), and no kind knows it. */

/** A press that cannot be done as it stands, in words for the person who made it. */
export class CopyInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CopyInputError";
    }
}

export interface CopiesEngineDeps {
    // Read when first needed: a kind's own needs are composed beside this.
    readonly kinds: () => readonly CopyKind[];
    readonly historyRoot: string;
    readonly workspaceRoot: string;
    readonly identity: () => Pick<S2sIdentity, "current" | "document" | "openWith">;
    // What the platform calls this sandbox, by which the editor draws it.
    readonly sandboxId: () => Promise<string | undefined>;
    readonly policy: () => Promise<OrgPolicy | undefined>;
    // The key the notes of a copy are sealed under (job-store.ts).
    readonly key: () => Promise<Uint8Array>;
    readonly network: Pick<LinkDeps, "urlOf" | "hostProblem" | "fetchIdentity" | "fetch">;
    readonly threads: CopyThreads;
    readonly hold: (label: string) => () => void;
    readonly changed: () => void;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    // For a suite: a disk of its own size, and a source looked for without the waits.
    readonly volume?: (path: string) => Promise<VolumeRoom>;
    readonly backoff?: { readonly floorMs: number; readonly capMs: number };
}

export interface CopiesEngine extends Pick<CopyJobs, "retry" | "undo" | "cancel"> {
    readonly state: () => Promise<CopiesState>;
    readonly request: () => Promise<string>;
    readonly offer: (request: string, credentials: boolean, email: string | undefined) => Promise<CopyOffer>;
    readonly revoke: (offer: string) => Promise<void>;
    // `from`: what the person's list calls the other sandbox, over what it calls itself.
    readonly plan: (offer: string, email: string | undefined, from?: CopySource) => Promise<CopyPlan>;
    readonly children: (token: string, id: string) => Promise<readonly CopyItem[]>;
    readonly start: (
        input: { readonly token: string; readonly items: readonly string[]; readonly credentials: boolean },
        email: string | undefined,
    ) => Promise<CopyJob>;
    readonly dismiss: () => Promise<void>;
    readonly door: Pick<CopyDoor, "open" | "ask">;
    // Goes on with what the last process left.
    readonly resume: () => Promise<void>;
    readonly stop: () => Promise<void>;
}

// How long this sandbox stays awake after it was last read from: a copy asks again well within it, and one that ended or
// lost its way does not hold a machine up.
const SERVING_MS = 2 * 60 * 1000;

const servingHold = (hold: CopiesEngineDeps["hold"]): { readonly working: () => void; readonly stop: () => void } => {
    let release: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
        clearTimeout(timer);
        release?.();
        release = undefined;
    };
    return {
        working: () => {
            release ??= hold("Another sandbox is copying from here");
            clearTimeout(timer);
            timer = setTimeout(stop, SERVING_MS);
            timer.unref();
        },
        stop,
    };
};

export const createCopiesEngine = (deps: CopiesEngineDeps): CopiesEngine => {
    const { now, logger, changed } = deps;
    let inventory: ReturnType<typeof inventoryOf> | undefined;
    // Through one object, so both halves see the same kinds, made on the first ask.
    const kinds = (): ReturnType<typeof inventoryOf> => (inventory ??= inventoryOf(deps.kinds(), logger));
    const items: ReturnType<typeof inventoryOf> = {
        list: async (listing) => kinds().list(listing),
        children: async (id, listing) => kinds().children(id, listing),
        kindOf: (id) => kinds().kindOf(id),
        rankOf: (id) => kinds().rankOf(id),
    };
    const offers = openCopyOffers(deps.historyRoot, now);
    const room = diskRoom(deps.volume);
    const serving = servingHold(deps.hold);
    const door = createCopyDoor({
        identity: deps.identity,
        self: async () => ({ name: (await deps.identity().document()).name, ...opt("sandboxId", await deps.sandboxId()) }),
        offers,
        inventory: items,
        packs: createPacks(logger),
        threads: deps.threads,
        working: serving.working,
        changed,
        now,
        logger,
    });
    const linkTo = (link: Link): CopyLink => createLink({ ...deps.network, identity: deps.identity, threads: deps.threads, now }, link);
    const jobs = createCopyJobs({
        inventory: items,
        store: openJobStore({ historyRoot: deps.historyRoot, workspaceRoot: deps.workspaceRoot, key: deps.key }),
        room,
        streams: copyStreams(),
        placing: placingSlots(),
        changed,
        now,
        logger,
        ...opt("backoff", deps.backoff),
        linkTo,
        hold: deps.hold,
        workspaceRoot: deps.workspaceRoot,
    });
    let plan: LivePlan | undefined;

    const forget = (): void => {
        plan?.close();
        plan = undefined;
    };

    // The plan a token names, while it is the one being looked at and its offer lasts.
    const planOf = (token: string): LivePlan => {
        if (plan === undefined || plan.token !== token || plan.view().expiresAt <= now()) {
            throw new CopyInputError("This list is no longer current. Open it again.");
        }
        return plan;
    };

    return {
        state: async () => ({
            ...(plan === undefined ? {} : { plan: plan.view() }),
            jobs: [...jobs.views()],
            offers: (await offers.live()).map(({ id, to, credentials, expiresAt, grants }) => ({
                id,
                to,
                credentials,
                until: Math.max(expiresAt, ...grants.map(({ until }) => until)),
                copying: grants.length > 0,
            })),
        }),
        request: async () => {
            const identity = deps.identity();
            const [{ fingerprint }, { host, name }, sandboxId, policy] = [
                await identity.current(),
                await identity.document(),
                await deps.sandboxId(),
                await deps.policy(),
            ];
            return requestWord({ v: 1, fingerprint, host, name, ...present({ sandboxId, org: policy?.orgId }) });
        },
        offer: async (word, credentials, email) => {
            const request = readRequestWord(word);
            if (request === undefined) {
                throw new CopyInputError("This is not a request of another sandbox. Update both, then try again.");
            }
            const { fingerprint, host, name } = await deps
                .identity()
                .document()
                .then(async (document) => ({ ...document, fingerprint: (await deps.identity().current()).fingerprint }));
            if (request.fingerprint === fingerprint) {
                throw new CopyInputError("A sandbox can't copy from itself.");
            }
            const refusal = orgTakingOutRefusal(await deps.policy(), { toOrg: request.org, credentials }, email);
            if (refusal !== undefined) {
                throw new CopyInputError(refusal);
            }
            const row = await offers.add({
                fingerprint: request.fingerprint,
                to: { name: request.name, ...opt("sandboxId", request.sandboxId) },
                credentials,
                ...opt("by", email),
            });
            logger.info({ offer: row.id, to: request.name, credentials }, "copies: offered to another sandbox");
            changed();
            return {
                offer: offerWord({
                    v: 1,
                    fingerprint,
                    host,
                    name,
                    ...opt("sandboxId", await deps.sandboxId()),
                    ticket: row.id,
                    for: request.fingerprint,
                }),
                expiresAt: row.expiresAt,
            };
        },
        revoke: async (offer) => {
            if (await offers.remove(offer)) {
                logger.info({ offer }, "copies: an offer was ended");
                await door.drop(offer);
                changed();
            }
        },
        plan: async (word, email, from) => {
            const offer = readOfferWord(word);
            if (offer === undefined) {
                throw new CopyInputError("This is not an offer of another sandbox. Update both, then try again.");
            }
            if (!(await deps.identity().openWith()).some(({ fingerprint }) => fingerprint === offer.for)) {
                throw new CopyInputError("This offer is for another sandbox.");
            }
            const link = { ...(await linkFrom(deps.network, offer)), ...present({ from }) };
            const freeBytes = async (): Promise<number | undefined> =>
                await room.usable(deps.workspaceRoot).then(
                    (free) => Math.max(0, Math.floor(free)),
                    () => undefined,
                );
            const next = await readPlan({ inventory: items, policy: deps.policy, freeBytes, changed, now, logger }, link, linkTo(link), email);
            forget();
            plan = next;
            changed();
            return next.view();
        },
        children: async (token, id) => await planOf(token).children(id),
        start: async ({ token, items: ids, credentials }, email) => {
            const current = planOf(token);
            const offered = current.view().credentials;
            const policy = await deps.policy();
            const picked = [...new Set(ids)].map((id) => {
                const found = current.item(id);
                if (found === undefined) {
                    throw new CopyInputError("Something picked is not in the list any more. Open it again.");
                }
                return found;
            });
            const named = new Set(picked.map(({ item }) => item.id));
            // Inside something that is picked whole, at any depth.
            const covered = (of: string | undefined): boolean => of !== undefined && (named.has(of) || covered(current.item(of)?.of));
            const starting = picked
                .filter(({ of }) => !covered(of))
                .map(({ item, of }): StartItem => {
                    const locked = item.state === "same" ? undefined : orgCopyRefusal(policy, item.kind, email)?.error;
                    if (item.state === "blocked" || locked !== undefined) {
                        throw new CopyInputError(`${item.label}: ${locked ?? item.reason ?? "it can't be copied."}`);
                    }
                    if (item.credentials && !(credentials && offered) && items.kindOf(item.id)?.withoutCredentials !== true) {
                        throw new CopyInputError(`${item.label} holds sign-ins or keys. Copy it with them, or leave it out.`);
                    }
                    const { id, kind, label, mark, bytes, buildSteps } = item;
                    return {
                        item: { id, kind, label, ...present({ mark, bytes, of, buildSteps, replaces: item.state === "changed" ? true : undefined }) },
                        same: item.state === "same",
                    };
                });
            const job = await jobs.start(current.link, starting, credentials && offered);
            return job;
        },
        retry: jobs.retry,
        undo: jobs.undo,
        cancel: jobs.cancel,
        dismiss: async () => {
            forget();
            await jobs.dismiss();
        },
        door,
        resume: jobs.resume,
        stop: async () => {
            forget();
            serving.stop();
            await jobs.stop();
            await deps.threads.close();
        },
    };
};
