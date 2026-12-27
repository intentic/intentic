import { randomBytes } from "node:crypto";
import { mapPool } from "@intentic/base/async";
import {
    acceptSession,
    createReplayWindow,
    fingerprintOf,
    fromBase64Url,
    type ReplayWindow,
    type SessionKey,
    sessionConfirm,
} from "@intentic/sandbox-contract/s2s";
import {
    S2S_REFUSAL_STATUS,
    S2S_SESSION_TTL_MS,
    type S2sCopyAsk,
    type S2sCopyError,
    type S2sCopyListed,
    type S2sCopyMeasured,
    type S2sCopySealed,
    type S2sCopySessionOpen,
    type S2sCopySource,
    type S2sRefusal,
    type S2sRefusalCode,
    type S2sSessionAnswer,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../../opt.js";
import type { S2sIdentity } from "../../../s2s/identity/s2s-identity.js";
import type { ListedItem } from "../../kind.js";
import { type Found, type Inventory, listingUnder } from "../inventory.js";
import { itemWords } from "../item-words.js";
import type { CopyThreads } from "../threads/copy-threads.js";
import { answeringOf, type AskOpened, COPY_SKEW_MS, type CopyRoute, CopyRefusal, openAsk, sealedLines } from "../wire/asks.js";
import type { CopyOffers, OfferRow } from "./offers.js";
import type { Packs } from "./packs.js";

/* THE DOOR A COPY READS THIS SANDBOX THROUGH, the side copied from.
 * - A SESSION is opened over an offer, by the one key the offer names: the request is signed under that key and sealed to
 *   one of this sandbox's, so neither the ticket nor the relay between them opens anything. The offer is looked up again
 *   on every ask, so ending it ends what is under way.
 * - AN ASK is held to where its copy stands: looking (`list`, `measure`, `children`, `begin`) while the offer lasts; reading
 *   (`pack`, `bytes`) only the items `begin` named, for as long as that copy runs.
 * - CREDENTIALS: whether an item holds any is this sandbox's own word, read when the copy begins, never the asker's. One
 *   that does goes only when the offer lets credentials go and the asker took them, or, for a kind that can, without them.
 * Every answer after the session's is a sealed stream; a refusal before it is in the clear, in words, never 401. */

export type DoorRefused = { readonly status: (typeof S2S_REFUSAL_STATUS)[S2sRefusalCode]; readonly body: S2sRefusal };
export type SessionOpened = { readonly status: 200; readonly body: S2sSessionAnswer } | DoorRefused;
export type AskAnswered = { readonly status: 200; readonly stream: ReadableStream<Uint8Array> } | DoorRefused;

export interface CopyDoor {
    readonly open: (request: S2sCopySessionOpen) => Promise<SessionOpened>;
    readonly ask: (route: CopyRoute, session: string, sealed: S2sCopySealed, signal: AbortSignal) => Promise<AskAnswered>;
    // Ends what an offer has open here.
    readonly drop: (offer: string) => Promise<void>;
}

export interface CopyDoorDeps {
    readonly identity: () => Pick<S2sIdentity, "openWith">;
    readonly self: () => Promise<{ readonly name: string; readonly sandboxId?: string }>;
    readonly offers: CopyOffers;
    readonly inventory: Inventory;
    readonly packs: Packs;
    readonly threads: Pick<CopyThreads, "send">;
    // Said on every read, so the sandbox does not go to sleep under a copy.
    readonly working: () => void;
    readonly changed: () => void;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// How many items are measured side by side: each may walk a large folder, on a disk everyone here shares.
const MEASURE_AT_ONCE = 4;

const refused = (code: S2sRefusalCode, error: string): DoorRefused => ({ status: S2S_REFUSAL_STATUS[code], body: { error, code } });

const ENDED = "The other sandbox no longer lets this one copy from it.";
const NO_CREDENTIALS = "It holds sign-ins or keys, and those were not offered.";

interface HeldSession {
    readonly key: SessionKey;
    readonly offer: string;
    readonly expiresAt: number;
    readonly replay: ReplayWindow;
    // Everything answered under it, ended with the offer.
    readonly ending: AbortController;
}

// Read as fast as the network takes it, and told when nobody reads it any more.
const streamed = (chunks: AsyncGenerator<Uint8Array, void>): ReadableStream<Uint8Array> =>
    new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            const step = await chunks.next();
            if (step.done === true) {
                controller.close();
            } else {
                controller.enqueue(step.value);
            }
        },
        cancel: () => {
            // It ends once what it waits on now does, which the request's own end stops too.
            void chunks.return();
        },
    });

const listedOf = ({ kind, item }: Found): S2sCopyListed => {
    const { held: _held, parts, ...told } = item;
    return {
        ...told,
        ...opt("parts", parts === undefined ? undefined : [...parts]),
        kind: kind.kind,
        ...opt("withoutCredentials", kind.withoutCredentials),
    };
};

export const createCopyDoor = (deps: CopyDoorDeps): CopyDoor => {
    const { offers, inventory, packs, now, logger } = deps;
    const sessions = new Map<string, HeldSession>();
    const openings = createReplayWindow(COPY_SKEW_MS);

    const swept = (): void => {
        for (const [id, session] of sessions) {
            if (session.expiresAt <= now()) {
                sessions.delete(id);
            }
        }
    };

    const open: CopyDoor["open"] = async ({ ticket, keys, open: request }) => {
        const offer = await offers.find(ticket);
        if (offer === undefined) {
            return refused("grant", ENDED);
        }
        // The key says who asks, and the offer is for one key.
        if (fingerprintOf(keys) !== offer.fingerprint || request.fromFp !== offer.fingerprint) {
            return refused("not_contact", "This offer is for another sandbox.");
        }
        const accepted = acceptSession(request, { caller: keys, keys: await deps.identity().openWith(), now: now(), skewMs: COPY_SKEW_MS });
        if (!accepted.ok) {
            const words = {
                version: ["malformed", "The two sandboxes do not speak the same version. Update both."],
                signature: ["signature", "The request is not signed by the sandbox the offer is for."],
                stale: ["replay", "The clocks of the two sandboxes are too far apart."],
                recipient: ["recipient", "This is not the sandbox the offer came from."],
                malformed: ["malformed", "The request does not open."],
            } as const satisfies Record<typeof accepted.reason, readonly [S2sRefusalCode, string]>;
            const [code, text] = words[accepted.reason];
            return refused(code, text);
        }
        if (openings.admit(request.nonce, request.at, now()) !== "fresh") {
            return refused("replay", "This request was seen before.");
        }
        swept();
        const id = randomBytes(18).toString("hex");
        const expiresAt = now() + S2S_SESSION_TTL_MS;
        sessions.set(id, { key: accepted.key, offer: offer.id, expiresAt, replay: createReplayWindow(COPY_SKEW_MS), ending: new AbortController() });
        logger.info({ offer: offer.id, to: offer.to.name }, "copies: another sandbox opened a session");
        return { status: 200, body: { session: id, expiresAt, confirm: sessionConfirm(accepted.key, id) } };
    };

    const looking = (offer: OfferRow): void => {
        if (offer.expiresAt <= now()) {
            throw new CopyRefusal(ENDED);
        }
    };

    const grantOf = (offer: OfferRow, job: string): OfferRow["grants"][number] => {
        const grant = offer.grants.find((held) => held.job === job && held.until > now());
        if (grant === undefined) {
            throw new CopyRefusal(ENDED);
        }
        return grant;
    };

    const list = async function* (offer: OfferRow, signal: AbortSignal): AsyncGenerator<unknown, void> {
        yield { ...(await deps.self()), salt: offer.salt, credentials: offer.credentials, until: offer.expiresAt } satisfies S2sCopySource;
        for (const found of (await inventory.list(listingUnder(saltOf(offer), signal))).values()) {
            yield listedOf(found);
        }
    };

    const measure = async function* (offer: OfferRow, ids: readonly string[], signal: AbortSignal): AsyncGenerator<unknown, void> {
        const listing = listingUnder(saltOf(offer), signal);
        const ready: S2sCopyMeasured[] = [];
        const measuring: { wake?: (() => void) | undefined; over: boolean } = { over: false };
        const all = mapPool(ids, MEASURE_AT_ONCE, async (id) => {
            const kind = inventory.kindOf(id);
            if (kind?.measure === undefined || signal.aborted) {
                return;
            }
            try {
                const { parts, ...measured } = await kind.measure(id, listing);
                ready.push({ id, ...measured, ...opt("parts", parts === undefined ? undefined : [...parts]) });
                measuring.wake?.();
            } catch (error) {
                // It stays without a size; copying it says what is wrong with it.
                logger.warn({ err: error, item: id }, "copies: measuring an item failed");
            }
        }).finally(() => {
            measuring.over = true;
            measuring.wake?.();
        });
        while (!measuring.over || ready.length > 0) {
            const next = ready.shift();
            if (next !== undefined) {
                yield next;
                continue;
            }
            await new Promise<void>((resolve) => {
                measuring.wake = resolve;
            });
            measuring.wake = undefined;
        }
        await all;
    };

    const children = async function* (offer: OfferRow, id: string, signal: AbortSignal): AsyncGenerator<unknown, void> {
        for (const found of (await inventory.children(id, listingUnder(saltOf(offer), signal))).values()) {
            yield listedOf(found);
        }
    };

    // The items as this sandbox lists them itself: what a copy names has to be there, and whether it holds credentials is
    // read here.
    const begin = async function* (offer: OfferRow, ask: Extract<S2sCopyAsk, { ask: "begin" }>, signal: AbortSignal): AsyncGenerator<unknown, void> {
        const listing = listingUnder(saltOf(offer), signal);
        const here = await inventory.list(listing);
        const inside = new Map<string, ReadonlyMap<string, Found>>();
        for (const parent of new Set(ask.items.flatMap(({ of }) => of ?? []))) {
            inside.set(parent, await inventory.children(parent, listing));
        }
        const items = ask.items.flatMap(({ id, of }): { id: string; credentials: boolean }[] => {
            const item: ListedItem | undefined = (here.get(id) ?? (of === undefined ? undefined : inside.get(of)?.get(id)))?.item;
            return item === undefined ? [] : [{ id, credentials: item.credentials }];
        });
        await offers.grant(offer.id, { job: ask.job, credentials: offer.credentials && ask.credentials, items });
        logger.info(
            { offer: offer.id, to: offer.to.name, items: items.length, credentials: offer.credentials && ask.credentials },
            "copies: a copy to another sandbox began",
        );
        deps.changed();
        yield { begun: items.map(({ id }) => id) };
    };

    const pack = (offer: OfferRow, job: string, id: string, signal: AbortSignal): AsyncGenerator<unknown, void> => {
        const grant = grantOf(offer, job);
        const item = grant.items.find((held) => held.id === id);
        const kind = inventory.kindOf(id);
        if (item === undefined || kind === undefined) {
            throw new CopyRefusal("It is not on the other sandbox any more.", "failed");
        }
        if (item.credentials && !grant.credentials && kind.withoutCredentials !== true) {
            throw new CopyRefusal(NO_CREDENTIALS, "failed");
        }
        return packs.packed({ offer: offer.id, job }, kind, id, grant.credentials, signal);
    };

    const end = async function* (offer: OfferRow, job: string): AsyncGenerator<unknown, void> {
        await packs.releaseAll(offer.id, job);
        await offers.end(offer.id, job);
        deps.changed();
        yield { ended: true };
    };

    const answerTo = async function* (
        offer: OfferRow,
        ask: Exclude<S2sCopyAsk, { ask: "bytes" }>,
        signal: AbortSignal,
    ): AsyncGenerator<unknown, void> {
        switch (ask.ask) {
            case "list":
                looking(offer);
                yield* list(offer, signal);
                return;
            case "measure":
                looking(offer);
                yield* measure(offer, ask.ids, signal);
                return;
            case "children":
                looking(offer);
                yield* children(offer, ask.id, signal);
                return;
            case "begin":
                looking(offer);
                yield* begin(offer, ask, signal);
                return;
            case "pack":
                yield* pack(offer, ask.job, ask.id, signal);
                return;
            case "release":
                await packs.release(offer.id, ask.pack);
                yield { released: true };
                return;
            case "end":
                yield* end(offer, ask.job);
                return;
        }
    };

    const wordsOf = (error: unknown): S2sCopyError => {
        if (error instanceof CopyRefusal) {
            return { error: error.message, code: error.code };
        }
        logger.warn({ err: error }, "copies: an ask of another sandbox failed");
        return { error: itemWords(error, "there"), code: "failed" };
    };

    const unopened = (why: Extract<AskOpened, { ok: false }>["why"]): DoorRefused => {
        switch (why) {
            case "stale":
                return refused("replay", "The clocks of the two sandboxes are too far apart.");
            case "replay":
                return refused("replay", "This request was seen before.");
            case "unknown":
                return refused("unknown_kind", "The other sandbox needs an update before it can be copied from this way.");
            default:
                return refused("signature", "The request does not open under this session.");
        }
    };

    const ask: CopyDoor["ask"] = async (route, sessionId, sealed, signal) => {
        const session = sessions.get(sessionId);
        if (session === undefined || session.expiresAt <= now()) {
            return refused("session", "This session ended. Open a new one.");
        }
        const offer = await offers.find(session.offer);
        if (offer === undefined) {
            sessions.delete(sessionId);
            return refused("grant", ENDED);
        }
        const context = { session: sessionId, route };
        const opened = openAsk(session.key, context, sealed, now(), session.replay);
        if (!opened.ok) {
            return unopened(opened.why);
        }
        deps.working();
        const answering = answeringOf(context, sealed.nonce);
        const until = AbortSignal.any([signal, session.ending.signal]);
        const asked = opened.ask;
        // An offer ended while it was answered is a no, whatever broke off for it.
        const words = (error: unknown): S2sCopyError => (session.ending.signal.aborted ? { error: ENDED, code: "refused" } : wordsOf(error));
        if (asked.ask !== "bytes") {
            return { status: 200, stream: streamed(sealedLines(answerTo(offer, asked, until), session.key, answering, words)) };
        }
        try {
            const { root, files } = packs.files(offer.id, asked.pack, asked.tree, asked.want);
            return { status: 200, stream: deps.threads.send({ session: session.key, answering, root, files }, until) };
        } catch (error) {
            // Not sealed lines: whoever asked for bytes reads records. The code alone tells it to pack again.
            const { error: text, code } = wordsOf(error);
            return refused(code === "gone" ? "task" : "grant", text);
        }
    };

    return {
        open,
        ask,
        drop: async (offer) => {
            for (const [id, session] of sessions) {
                if (session.offer === offer) {
                    sessions.delete(id);
                    session.ending.abort();
                }
            }
            await packs.releaseAll(offer);
        },
    };
};

const saltOf = (offer: OfferRow): Uint8Array => fromBase64Url(offer.salt) ?? new Uint8Array();
