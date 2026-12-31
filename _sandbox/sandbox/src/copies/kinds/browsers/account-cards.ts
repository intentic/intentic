import { errorMessage } from "@intentic/base/errors";
import { type BrowserConfig, type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import { capabilityCtx } from "../../../capabilities/capability.js";
import { contributionFor, contributionRegistry } from "../../../capabilities/contributions.js";
import { hasSession, profileOwner } from "../../../browser/sessions/session-store.js";
import type { Services } from "../../../composition.js";
import { applyAndStore, convergeAfterConnectionChange, uninstallConnection } from "../../../hub/connection-install.js";
import { boundsReader, BoundsSchema, stricter, writeBounds } from "../bounds.js";

/* THE CARDS OF THE CONNECTIONS PAGE THAT LIVE IN A BROWSER PROFILE: an identity with the accounts opened under it, or one
 * account by itself. They go with the profile, each under the limits its password is under. */

const CardSchema = z.object({
    entry: CapabilitySchema.refine(({ kind }) => kind === "browser" || kind === "identity", "not an account"),
    bounds: BoundsSchema,
    // It was signed in when it was read.
    connected: z.boolean(),
});
export type AccountCard = z.infer<typeof CardSchema>;
export const AccountCardsSchema = z.array(CardSchema).max(500);

export interface AccountCards {
    // Every profile that has cards, by its owner, an identity before the accounts opened under it.
    readonly byOwner: () => Promise<ReadonlyMap<string, readonly AccountCard[]>>;
    // The site an account is on, as its card names it.
    readonly siteOf: (card: AccountCard) => Promise<string>;
    // The cards of these names that are here now.
    readonly standing: (ids: readonly string[]) => Promise<AccountCard[]>;
    // Puts the cards here, and answers which it could not, each in words.
    readonly place: (cards: readonly AccountCard[]) => Promise<string[]>;
    // Takes these out again and puts back what stood under their names.
    readonly unplace: (ids: readonly string[], before: readonly AccountCard[]) => Promise<void>;
}

const isAccount = ({ kind }: Capability): boolean => kind === "browser" || kind === "identity";
const identityFirst = (one: AccountCard, other: AccountCard): number => Number(one.entry.kind === "browser") - Number(other.entry.kind === "browser");

// What a card names of the sandbox it came from: a mailbox its codes are read from, the exit it browses by.
const NAMED = ["mailbox", "exit"] as const;

export const accountCards = (services: Services): AccountCards => {
    const read = async (keep: (entry: Capability) => boolean): Promise<AccountCard[]> => {
        const [entries, bounds] = await Promise.all([services.capabilities.list(), boundsReader(services)]);
        const cards = entries
            .filter((entry) => isAccount(entry) && keep(entry))
            .map(async (entry) => ({ entry, bounds: bounds("capability", entry.id), connected: await hasSession(services.workspace.root, entry.id) }));
        return (await Promise.all(cards)).toSorted(identityFirst);
    };

    // Without a mailbox or an exit this sandbox does not have, which would refuse the whole card.
    const fitted = async (entry: Capability): Promise<{ readonly entry: Capability; readonly missing: readonly string[] }> => {
        const config: Record<string, unknown> = { ...entry.config };
        const missing: string[] = [];
        for (const field of NAMED) {
            const named = config[field];
            if (typeof named === "string" && named !== "" && (await services.capabilities.get(named)) === undefined) {
                delete config[field];
                missing.push(named);
            }
        }
        return { entry: CapabilitySchema.parse({ ...entry, config }), missing };
    };

    const apply = async (entry: Capability): Promise<void> => {
        if (entry.kind === "browser" && contributionFor(await contributionRegistry(services), "browser", entry.config) === undefined) {
            throw new Error(`the extension that signs in to ${entry.config.platform} is not here. Copy it first, then copy this again.`);
        }
        for await (const _ of applyAndStore(services, capabilityCtx(services), entry)) {
            // what it logs is for whoever adds one by hand.
        }
        await convergeAfterConnectionChange(services, entry.kind);
    };

    return {
        byOwner: async () => Map.groupBy(await read(() => true), ({ entry }) => profileOwner(entry)),
        siteOf: async ({ entry }) => {
            const tile = entry.kind === "browser" ? contributionFor(await contributionRegistry(services), "browser", entry.config)?.spec : undefined;
            return tile?.catalog.name ?? (entry.kind === "browser" ? (entry.config as BrowserConfig).platform : entry.id);
        },
        standing: async (ids) => await read(({ id }) => ids.includes(id)),
        place: async (cards) => {
            const problems: string[] = [];
            for (const card of cards.toSorted(identityFirst)) {
                const { entry, missing } = await fitted(card.entry);
                const [was] = await read(({ id }) => id === entry.id);
                // The limits first, so its password is never here without them.
                await writeBounds(services, "capability", entry.id, stricter(card.bounds, was?.bounds ?? {}, was !== undefined));
                try {
                    await apply(entry);
                } catch (error) {
                    // An identity's accounts are nothing without it; one account that cannot be here costs only itself.
                    if (entry.kind === "identity" || cards.length === 1) {
                        throw new Error(`${entry.id} cannot be added here: ${errorMessage(error)}`, { cause: error });
                    }
                    problems.push(`${entry.id} was left out: ${errorMessage(error)}`);
                    continue;
                }
                problems.push(...missing.map((name) => `${entry.id} used "${name}" there, which is not connected here.`));
            }
            return problems;
        },
        unplace: async (ids, before) => {
            const kept = new Map(before.map((card) => [card.entry.id, card]));
            const here = await read(({ id }) => ids.includes(id));
            // The accounts before the identity they are under.
            for (const { entry } of here.toReversed().filter(({ entry: card }) => !kept.has(card.id))) {
                await uninstallConnection(services, capabilityCtx(services), entry);
                await writeBounds(services, "capability", entry.id, {});
            }
            for (const { entry, bounds } of before) {
                await writeBounds(services, "capability", entry.id, bounds);
                // One that cannot be applied now is stored as it was, which is how it stood.
                await apply(entry).catch(async () => await services.capabilities.upsert(entry));
            }
        },
    };
};
