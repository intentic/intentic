import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CopyNext } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { type BrokerRule, BrokerRuleSchema } from "@intentic/extension-manifest";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { brokerOf } from "../../capabilities/broker/broker-routes.js";
import { type CardPolicy, CredentialDeliverySchema } from "../../capabilities/broker/broker-policy.js";
import { capabilityCtx } from "../../capabilities/capability.js";
import { missingConnections, refuseOtherTilesId, refuseReservedServerId, tileOf } from "../../capabilities/connection-refs.js";
import { contributionFor, contributionRegistry, contributionSecretField, type ResolvedContribution } from "../../capabilities/contributions.js";
import { secretFieldsOf } from "../../capabilities/credentials/secret-fields.js";
import type { Services } from "../../composition.js";
import { canon, withoutCredentials } from "../../definition/definition.js";
import { composeEnvironment, rebuildNeeded } from "../../environment/overlay.js";
import { applyAndStore, convergeAfterConnectionChange, uninstallConnection } from "../../hub/connection-install.js";
import { cardRefusal } from "../../hub/hub-items.js";
import { opt } from "../../opt.js";
import type { CopyKind, ListedItem, Placing } from "../kind.js";
import { type Bounds, BoundsSchema, boundsReader, stricter, writeBounds } from "./bounds.js";
import { keptAs } from "./kept.js";

/* THE CONNECTIONS PAGE, a card at a time with its credential and the limits that credential is under. Left out: a browser
   account and an identity, whose sign-in is the browser profile they go with (the `browser` kind, which places the card by
   `placeConnection`); an extension's own install, which is the `extension` kind; what a card learned here (whether it is
   connected, what it was last asked). */

const ELSEWHERE: ReadonlySet<Capability["kind"]> = new Set(["browser", "identity", "extension"]);

const PolicySchema = z.object({ rules: z.array(BrokerRuleSchema).optional(), delivery: CredentialDeliverySchema.optional() });

export const ConnectionDocumentSchema = z.object({
    entry: CapabilitySchema,
    bounds: BoundsSchema,
    policy: PolicySchema,
    // What the entry arrives without, and so what is left to do here.
    without: z.enum(["add-credential", "sign-in"]).optional(),
});
export type ConnectionDocument = z.infer<typeof ConnectionDocumentSchema>;

export const ConnectionBeforeSchema = z.object({ entry: CapabilitySchema.optional(), bounds: BoundsSchema, policy: PolicySchema });
export type ConnectionBefore = z.infer<typeof ConnectionBeforeSchema>;

type Connectors = ReadonlyMap<string, ResolvedContribution>;

// Paired with one sandbox by a key made for it, or a key the platform made for that sandbox alone.
const boundThere = (entry: Capability): string | undefined => {
    if (entry.kind === "device" || entry.kind === "webext" || entry.kind === "phone") {
        return "It is paired with one sandbox at a time. Connect it to this one as well.";
    }
    if (entry.kind === "fleet" && entry.config.tokenId !== undefined) {
        return "Its key was made for the other sandbox alone. Connect it here to get one of its own.";
    }
    return undefined;
};

const linkedByPhone = (entry: Capability, connectors: Connectors): boolean => {
    const spec = entry.kind === "cli" ? contributionFor(connectors, "cli", entry.config)?.spec : undefined;
    // One that also takes a key is connected by it.
    return spec?.kind === "cli" && spec.status?.from === "listener" && contributionSecretField(spec) === undefined;
};

// A sign-in the provider renews would be renewed in two places and end one of them, so it is made again here.
const signsInAgain = (entry: Capability, connectors: Connectors): boolean =>
    cardRefusal(entry, connectors) !== undefined || linkedByPhone(entry, connectors);

// The switch that dials a tunnel, starts an exit or mounts a disk by itself is each sandbox's own: two of them on one
// tunnel key take the line from each other.
const BY_ITSELF = ["autoConnect", "autoStart", "autoMount"] as const;
const switchedOff = (entry: Capability): Capability => {
    const config: Record<string, unknown> = entry.config;
    const on = BY_ITSELF.filter((key) => config[key] === "on");
    return on.length === 0
        ? entry
        : CapabilitySchema.parse({ ...entry, config: { ...config, ...Object.fromEntries(on.map((key) => [key, "off"])) } });
};

// A graphics card is the machine's: Docker arrives without the switch that asks for one, which refuses where there is none.
const travelling = (entry: Capability): Capability => (entry.kind === "docker" ? { ...entry, config: { ...entry.config, gpu: "off" } } : entry);

const shapeKey = (entry: Capability, connectors: Connectors): string => {
    const secret = new Set(secretFieldsOf(entry, connectors));
    return canon({
        kind: entry.kind,
        config: Object.fromEntries(Object.entries(switchedOff(travelling(entry)).config).filter(([key]) => !secret.has(key))),
    });
};

const holdsCredential = (entry: Capability, connectors: Connectors): boolean => {
    const config: Record<string, unknown> = entry.config;
    return secretFieldsOf(entry, connectors).some((key) => config[key] !== undefined && config[key] !== "");
};

const connectionDocument = async (services: Services, id: string, credentials: boolean): Promise<ConnectionDocument> => {
    const [entry, connectors, bounds, policy] = await Promise.all([
        services.capabilities.get(id),
        contributionRegistry(services),
        boundsReader(services),
        services.credentialPolicy.of(id),
    ]);
    if (entry === undefined) {
        throw new Error("This connection is no longer there.");
    }
    const refused = boundThere(entry);
    if (refused !== undefined) {
        throw new Error(refused);
    }
    const limits = { bounds: bounds("capability", id), policy: PolicySchema.parse(policy) };
    const again = signsInAgain(entry, connectors);
    if (again || (!credentials && holdsCredential(entry, connectors))) {
        const shape = withoutCredentials(travelling(entry), connectors);
        if (shape === undefined) {
            throw new Error("This connection is nothing without its key, so it goes only when keys and passwords may.");
        }
        return { entry: shape, ...limits, without: again ? "sign-in" : "add-credential" };
    }
    return { entry: travelling(entry), ...limits };
};

const connectionBefore = async (services: Services, id: string): Promise<ConnectionBefore> => {
    const [entry, bounds, policy] = await Promise.all([services.capabilities.get(id), boundsReader(services), services.credentialPolicy.of(id)]);
    return { ...opt("entry", entry), bounds: bounds("capability", id), policy: PolicySchema.parse(policy) };
};

// Both lists of requests held at once: a refusal of either refuses, then a question of either asks. What one lets through as
// an exception to a later rule is asked about here, which is the strict side to be wrong on.
const stricterRules = (theirs: readonly BrokerRule[], ours: readonly BrokerRule[]): readonly BrokerRule[] => {
    if (theirs.length === 0 || ours.length === 0 || canon(theirs) === canon(ours)) {
        return theirs.length === 0 ? ours : theirs;
    }
    const both = [...new Map([...theirs, ...ours].map((rule) => [canon(rule), rule] as const)).values()];
    return [...both.filter((rule) => rule.action === "deny"), ...both.filter((rule) => rule.action === "ask")];
};

const stricterPolicy = (theirs: CardPolicy, ours: CardPolicy, connector: readonly BrokerRule[]): CardPolicy => {
    const raw = theirs.delivery === "raw" && ours.delivery === "raw";
    const rules =
        theirs.rules === undefined && ours.rules === undefined ? undefined : stricterRules(theirs.rules ?? connector, ours.rules ?? connector);
    return { ...opt("rules", rules), ...opt("delivery", raw ? ("raw" as const) : undefined) };
};

const writeLimits = async (services: Services, id: string, bounds: Bounds, policy: CardPolicy): Promise<void> => {
    await writeBounds(services, "capability", id, bounds);
    await services.credentialPolicy.setRules(id, policy.rules);
    await services.credentialPolicy.setDelivery(id, policy.delivery ?? "gateway");
};

type Say = (now: { readonly detail?: string }) => void;

const apply = async (services: Services, entry: Capability, say: Say): Promise<void> => {
    for await (const frame of applyAndStore(services, capabilityCtx(services), entry)) {
        const said = frame["message"];
        if (frame.kind === "log" && typeof said === "string") {
            say({ detail: said.slice(0, 200) });
        }
    }
    await convergeAfterConnectionChange(services, entry.kind);
};

const store = async (services: Services, entry: Capability): Promise<void> => {
    await services.capabilities.upsert(entry);
    await convergeAfterConnectionChange(services, entry.kind);
};

const needsRebuild = async (services: Services, entry: Capability): Promise<boolean> =>
    (await services.environmentSources.capabilityFragments(entry)).length > 0 && (await rebuildNeeded(services));

// A tunnel, an exit or a disk that cannot start here, and a program that is not here yet, are still worth having: the card
// stands on the page, switched off or saying what it misses.
const applyOrStand = async (services: Services, entry: Capability, say: Say): Promise<CopyNext | undefined> => {
    const off = switchedOff(entry);
    // Never dialled for the person: the other sandbox may be on that tunnel now.
    const first = entry.kind === "vpn" ? off : entry;
    try {
        await apply(services, first, say);
    } catch (failure) {
        if (off === first && entry.kind !== "agent") {
            throw failure;
        }
        await (entry.kind === "agent" ? store(services, entry) : apply(services, off, say));
        return { kind: "turn-on", note: `It could not start here: ${errorMessage(failure)}`.slice(0, 300) };
    }
    if (await needsRebuild(services, first)) {
        return { kind: "rebuild" };
    }
    return first === entry ? undefined : { kind: "turn-on", note: "It is off here, so it does not take the line from the other sandbox." };
};

/** Puts a connection in place with its limits, over the one that was here, and says what is left to do about it. */
const placeConnection = async (
    services: Services,
    { entry, bounds, policy, without }: ConnectionDocument,
    was: ConnectionBefore,
    say: Say,
): Promise<CopyNext | undefined> => {
    refuseReservedServerId(entry.kind, entry.id);
    await refuseOtherTilesId(services, entry);
    const missing = await missingConnections(services, entry);
    if (missing.length > 0) {
        throw new Error(`${missing.join("; ")}. Connect it here first, then copy this again.`);
    }
    const connectors = await contributionRegistry(services);
    const spec = contributionFor(connectors, entry.kind, entry.config)?.spec;
    const connector = (spec === undefined ? undefined : brokerOf(spec)?.rules) ?? [];
    // The limits first, so the credential is never here without them.
    await writeLimits(
        services,
        entry.id,
        stricter(bounds, was.bounds, was.entry !== undefined),
        was.entry === undefined ? policy : stricterPolicy(policy, was.policy, connector),
    );
    if (without === undefined) {
        return await applyOrStand(services, entry, say);
    }
    // The credential that was here serves the same card, and only the same: over a changed address it would be sent there.
    if (was.entry !== undefined && holdsCredential(was.entry, connectors) && shapeKey(was.entry, connectors) === shapeKey(entry, connectors)) {
        return undefined;
    }
    await store(services, switchedOff(entry));
    return { kind: without, ...opt("note", linkedByPhone(entry, connectors) ? "Link it again from its card on Connections." : undefined) };
};

/** Undoes `placeConnection`: the card that was here back with its own limits, or the new one gone. */
const unplaceConnection = async (services: Services, id: string, was: ConnectionBefore): Promise<void> => {
    await writeLimits(services, id, was.bounds, was.policy);
    if (was.entry !== undefined) {
        const back = was.entry;
        // One that cannot be applied now (its server is away) is stored as it was, which is how it stood.
        await apply(services, back, () => {}).catch(async () => await store(services, back));
        return;
    }
    const here = await services.capabilities.get(id);
    if (here !== undefined) {
        await uninstallConnection(services, capabilityCtx(services), here);
    }
};

const idOf = (id: string): string => id.slice("connection:".length);

// What another card names comes before it: a disk is mounted over its tunnel.
const ORDER: readonly Capability["kind"][] = ["vpn", "exit"];
const inOrder = (left: Capability, right: Capability): number => ORDER.indexOf(right.kind) - ORDER.indexOf(left.kind);

export const connectionKind = (services: Services): CopyKind => {
    const kept = keptAs(services, ConnectionBeforeSchema);
    return {
        kind: "connection",
        withoutCredentials: true,
        // One manifest, and handlers that write the same config files.
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const [entries, connectors, bounds] = await Promise.all([
                services.capabilities.list(),
                contributionRegistry(services),
                boundsReader(services),
            ]);
            const own = entries.filter((entry) => !ELSEWHERE.has(entry.kind)).toSorted(inOrder);
            return await Promise.all(
                own.map(async (entry): Promise<ListedItem> => {
                    const again = signsInAgain(entry, connectors);
                    const blocked = boundThere(entry);
                    const compared = again ? withoutCredentials(travelling(entry), connectors) : travelling(entry);
                    const limits = canon({
                        bounds: bounds("capability", entry.id),
                        policy: PolicySchema.parse(await services.credentialPolicy.of(entry.id)),
                    });
                    return {
                        id: `connection:${entry.id}`,
                        label: entry.id,
                        detail: tileOf(connectors, entry)?.name ?? entry.kind,
                        credentials: again || holdsCredential(entry, connectors),
                        ...(again ? { signInAgain: true } : {}),
                        ...opt("blocked", blocked),
                        // The weights are downloaded again and the wallet spends the same money: picked by hand.
                        ...(entry.kind === "localmodel" || entry.kind === "wallet" ? { recommended: false } : {}),
                        ...(blocked === undefined
                            ? { fingerprint: fingerprint(canon(compared === undefined ? entry : switchedOff(compared)), limits) }
                            : {}),
                    };
                }),
            );
        },
        pack: async (id, { credentials }) => ({ document: await connectionDocument(services, idOf(id), credentials), trees: [] }),
        place: async (placing: Placing) => {
            const document = ConnectionDocumentSchema.parse(placing.document);
            const { was, undo } = await kept.before(placing, async () => await connectionBefore(services, document.entry.id));
            const next = await placeConnection(services, document, was, placing.say);
            // The Docker Engine cannot be taken out again: its containers would go with it.
            return { ...(was.entry === undefined && document.entry.kind === "docker" ? {} : { undo }), ...opt("next", next) };
        },
        undo: async (id, undo) => await unplaceConnection(services, idOf(id), await kept.open(id, undo)),
        settle: async () => {
            await composeEnvironment(services);
        },
    };
};
