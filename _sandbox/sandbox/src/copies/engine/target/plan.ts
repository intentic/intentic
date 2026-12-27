import { randomBytes } from "node:crypto";
import { mapPool } from "@intentic/base/async";
import { orgCopyRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import {
    type S2sCopyListed,
    S2sCopyListedSchema,
    S2sCopyMeasuredSchema,
    type S2sCopyMeasured,
    S2sCopySourceSchema,
    type S2sCopySource,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { type CopyItem, type CopyItemKind, CopyItemKindSchema, type CopyPlan } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { fromBase64Url } from "@intentic/sandbox-contract/s2s";
import type { Logger } from "pino";
import { present } from "../../../opt.js";
import type { CopyListing, ListedItem } from "../../kind.js";
import { type Found, type Inventory, listingUnder } from "../inventory.js";
import { CopyRefusal } from "../wire/asks.js";
import type { CopyLink, Link } from "./link.js";

/* WHAT THE OTHER SANDBOX HAS, BESIDE WHAT IS HERE. The list comes at once, from both sides' own listings; what takes a walk
 * to know (a folder's size, whether two of them are the same) is measured after it on both sides together, and the plan
 * changes as it comes in. An item here under the same name counts as different until it is known to be the same, so nothing
 * is ever replaced for not having been measured yet. The plan lives in memory: it is a look, and looking again is a press. */

interface Held {
    readonly theirs: S2sCopyListed;
    readonly kind: CopyItemKind;
    here: ListedItem | undefined;
    // The expandable item it was found inside.
    readonly of?: string;
}

export interface PlanDeps {
    readonly inventory: Inventory;
    readonly policy: () => Promise<OrgPolicy | undefined>;
    readonly freeBytes: () => Promise<number | undefined>;
    readonly changed: () => void;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

export interface LivePlan {
    readonly token: string;
    readonly link: Link;
    readonly view: () => CopyPlan;
    // The item as it stands, of the plan or of a folder opened in it.
    readonly item: (id: string) => { readonly item: CopyItem; readonly of?: string } | undefined;
    readonly children: (id: string) => Promise<readonly CopyItem[]>;
    readonly close: () => void;
}

// Reading a list from two stores, never a walk: longer means the source is not answering.
const LIST_MS = 60_000;
// How long opening a folder waits for its parts' sizes: what is not known by then comes without.
const CHILDREN_MEASURE_MS = 2500;
const HERE_AT_ONCE = 2;

const NOT_OFFERED = "It holds sign-ins or keys, and those were not offered.";

const isMeasured = (item: { readonly fingerprint?: string | undefined; readonly parts?: readonly string[] | undefined }): boolean =>
    item.fingerprint !== undefined || item.parts !== undefined;

const sameHere = (theirs: S2sCopyListed, here: ListedItem): boolean => {
    if (theirs.parts !== undefined && here.parts !== undefined) {
        const have = new Set(here.parts);
        return theirs.parts.every((part) => have.has(part));
    }
    return theirs.fingerprint !== undefined && theirs.fingerprint === here.fingerprint;
};

interface Weighing {
    readonly credentials: boolean;
    readonly policy: OrgPolicy | undefined;
    // Who is looking: an organisation's admins pass its locks.
    readonly email: string | undefined;
}

/** One item as the plan shows it: whether it is here, whether it can come, and whether "Everything" takes it. */
const weighed = ({ theirs, kind, here }: Pick<Held, "theirs" | "kind" | "here">, { credentials, policy, email }: Weighing): CopyItem => {
    const same = here !== undefined && sameHere(theirs, here);
    const reason =
        theirs.blocked ??
        (theirs.credentials && !credentials && theirs.withoutCredentials !== true ? NOT_OFFERED : undefined) ??
        // The same thing asks nothing of anyone, so nothing here holds it.
        (same ? undefined : (orgCopyRefusal(policy, kind, email)?.error ?? here?.held));
    // What is only added to replaces nothing here, so what is missing of it is simply new.
    const adds = theirs.parts !== undefined && here?.parts !== undefined;
    const state = reason !== undefined ? "blocked" : same ? "same" : here === undefined || adds ? "new" : "changed";
    const { id, label, detail, mark, bytes, changedAt, buildSteps } = theirs;
    return {
        id,
        kind,
        label,
        ...present({ detail, mark, bytes, changedAt, buildSteps, reason: reason?.slice(0, 300) }),
        credentials: theirs.credentials,
        state,
        ...(state === "changed" && here !== undefined ? { here: present({ bytes: here.bytes, changedAt: here.changedAt }) } : {}),
        recommended: state === "new" && theirs.recommended !== false,
        signInAgain: theirs.signInAgain ?? false,
        expandable: theirs.expandable ?? false,
    };
};

const readList = async (
    link: CopyLink,
    signal: AbortSignal,
): Promise<{ readonly source: S2sCopySource; readonly items: readonly S2sCopyListed[] }> => {
    let source: S2sCopySource | undefined;
    const items: S2sCopyListed[] = [];
    for await (const line of link.lines({ ask: "list" }, signal)) {
        if (source === undefined) {
            source = S2sCopySourceSchema.safeParse(line).data;
            if (source === undefined) {
                break;
            }
        } else {
            // One item this build cannot read is left out, not the list.
            const item = S2sCopyListedSchema.safeParse(line).data;
            if (item !== undefined) {
                items.push(item);
            }
        }
    }
    if (source === undefined) {
        throw new CopyRefusal("The other sandbox answered something this one does not understand. Update both.");
    }
    return { source, items };
};

export const readPlan = async (deps: PlanDeps, link: Link, far: CopyLink, email: string | undefined): Promise<LivePlan> => {
    const { inventory, now, logger } = deps;
    const closing = new AbortController();
    const { source, items } = await readList(far, AbortSignal.any([closing.signal, AbortSignal.timeout(LIST_MS)]));
    const listing: CopyListing = listingUnder(fromBase64Url(source.salt) ?? new Uint8Array(), closing.signal);
    const here = await inventory.list(listing);
    const weighing: Weighing = { credentials: source.credentials, policy: await deps.policy(), email };
    const token = randomBytes(18).toString("hex");
    const readAt = now();
    const freeBytes = await deps.freeBytes();
    const held = new Map<string, Held>();
    // Those of the plan itself, without what a folder opened since brought.
    const top: string[] = [];
    let measuring = false;

    const heldAs = (theirs: S2sCopyListed, found: Found | undefined, of?: string): Held | undefined => {
        const kind = CopyItemKindSchema.safeParse(theirs.kind).data;
        // A kind this build does not have: a newer sandbox has more to give than this one can take.
        if (kind === undefined || inventory.kindOf(theirs.id)?.kind !== kind) {
            return undefined;
        }
        return { theirs, kind, here: found?.item, ...(of === undefined ? {} : { of }) };
    };
    for (const theirs of items) {
        const row = heldAs(theirs, here.get(theirs.id));
        if (row !== undefined && !held.has(theirs.id)) {
            held.set(theirs.id, row);
            top.push(theirs.id);
        }
    }

    const measuredThere = (measured: S2sCopyMeasured): void => {
        const row = held.get(measured.id);
        if (row !== undefined) {
            held.set(measured.id, { ...row, theirs: { ...row.theirs, ...present(measured) } });
            deps.changed();
        }
    };

    const measureHere = async (ids: readonly string[], signal: AbortSignal): Promise<void> =>
        mapPool(ids, HERE_AT_ONCE, async (id) => {
            const row = held.get(id);
            const kind = inventory.kindOf(id);
            if (row?.here === undefined || isMeasured(row.here) || kind?.measure === undefined || signal.aborted) {
                return;
            }
            try {
                const measured = await kind.measure(id, { ...listing, signal });
                const known = held.get(id);
                if (known?.here !== undefined) {
                    known.here = { ...known.here, ...present(measured) };
                    deps.changed();
                }
            } catch (error) {
                logger.warn({ err: error, item: id }, "copies: measuring an item here failed");
            }
        });

    // Both sides at once: the source's folders over the wire, this one's own, each side a few at a time.
    const measure = async (ids: readonly string[], signal: AbortSignal): Promise<void> => {
        const there = ids.filter((id) => {
            const row = held.get(id);
            return row !== undefined && row.theirs.blocked === undefined && (!isMeasured(row.theirs) || row.theirs.bytes === undefined);
        });
        await Promise.all([
            measureHere(ids, signal),
            (async () => {
                if (there.length === 0) {
                    return;
                }
                for await (const line of far.lines({ ask: "measure", ids: there }, signal)) {
                    const measured = S2sCopyMeasuredSchema.safeParse(line).data;
                    if (measured !== undefined) {
                        measuredThere(measured);
                    }
                }
            })(),
        ]);
    };

    measuring = true;
    void measure(top, closing.signal)
        .catch((error: unknown) => {
            if (!closing.signal.aborted) {
                // The sizes it has stay; the rest show none.
                logger.info({ err: error }, "copies: measuring what the other sandbox has stopped early");
            }
        })
        .finally(() => {
            measuring = false;
            deps.changed();
        });

    const itemOf = (id: string): CopyItem | undefined => {
        const row = held.get(id);
        return row === undefined ? undefined : weighed(row, weighing);
    };

    return {
        token,
        link,
        view: () => ({
            token,
            from: link.from,
            items: top.flatMap((id) => itemOf(id) ?? []),
            measuring,
            credentials: source.credentials,
            ...present({ freeBytes }),
            readAt,
            expiresAt: source.until,
        }),
        item: (id) => {
            const item = itemOf(id);
            const of = held.get(id)?.of;
            return item === undefined ? undefined : { item, ...(of === undefined ? {} : { of }) };
        },
        children: async (id) => {
            const parent = held.get(id);
            if (parent?.theirs.expandable !== true) {
                return [];
            }
            const signal = AbortSignal.any([closing.signal, AbortSignal.timeout(LIST_MS)]);
            const inside = parent.here === undefined ? new Map<string, Found>() : await inventory.children(id, { ...listing, signal });
            const ids: string[] = [];
            for await (const line of far.lines({ ask: "children", id }, signal)) {
                const theirs = S2sCopyListedSchema.safeParse(line).data;
                const row = theirs === undefined ? undefined : heldAs(theirs, inside.get(theirs.id), id);
                if (row !== undefined) {
                    held.set(row.theirs.id, row);
                    ids.push(row.theirs.id);
                }
            }
            const brief = AbortSignal.any([closing.signal, AbortSignal.timeout(CHILDREN_MEASURE_MS)]);
            // out of time: what is not known yet is shown without its size.
            await measure(ids, brief).catch(() => undefined);
            return ids.flatMap((child) => itemOf(child) ?? []);
        },
        close: () => closing.abort(new Error("the plan was put away")),
    };
};
