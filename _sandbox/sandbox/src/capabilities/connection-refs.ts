import { CAPABILITY_CATALOG, type CapabilityInstanceLike, contributionEntry, danglingConnections, instancesOf } from "@intentic/capability-catalog";
import { contributionDiscriminator, fieldApplies } from "@intentic/extension-manifest";
import { collidesWithReservedServer } from "@intentic/sandbox-contract/policy/reserved-servers";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import { contributionFor, contributionRegistry, type ResolvedContribution } from "./contributions.js";

// An add whose answers name another connection (a field declaring `connection`: a disk's `via`, an identity's mailbox
// and exit) must name one that exists, of the kind the field asks for. The form only offers those; this is the same
// rule for every other caller (the agent's CLI, a script), whose typo would otherwise be stored as a reference to
// nothing and found only when the disk will not mount.

/** The card a connection was added from: its contribution's (with the core fields its kind adds), else the built-in tile. */
export const tileOf = (registry: ReadonlyMap<string, ResolvedContribution>, capability: Capability) =>
    [...[...registry.values()].map((resolved) => contributionEntry(resolved.spec)), ...CAPABILITY_CATALOG].find(
        (tile) => instancesOf(tile, [capability]).length > 0,
    );

/** Every connection this one names that is not here, each as a sentence; none when it can work. */
export const missingConnections = async (services: Services, capability: Capability): Promise<readonly string[]> => {
    const { config } = capability;
    const fields = tileOf(await contributionRegistry(services), capability)?.fields ?? [];
    if (!fields.some((field) => field.connection !== undefined)) {
        return [];
    }
    return danglingConnections(fields, config, await services.capabilities.list(), (field) => fieldApplies(field, config));
};

export const refuseDanglingConnections = async (services: Services, capability: Capability): Promise<void> => {
    const refused = await missingConnections(services, capability);
    if (refused.length > 0) {
        throw new ORPCError("BAD_REQUEST", { message: `${refused.join("; ")}: pick one of the connections listed on its card, or leave it empty` });
    }
};

// Refuses an id that would become a `mcp__<id>__` server name shadowing one of the daemon's own tools; a no-op for the
// kinds and ids that mint no server. Kept off the handlers' own complexity as a throw, since a shadow is not a rename.
export const refuseReservedServerId = (kind: string, id: string): void => {
    if (collidesWithReservedServer(kind, id)) {
        throw new ORPCError("CONFLICT", {
            message: `"${id}" is a name the sandbox reserves for one of its own tools; give this ${kind} connection a different id`,
        });
    }
};

// The card a connection was added from, as its kind's pinned discriminator names it; "" for a kind whose cards pin none.
const cardOf = (capability: CapabilityInstanceLike): string => {
    const key = contributionDiscriminator(capability.kind);
    return key === undefined ? "" : String(capability.config[key] ?? "");
};

// Refuses an add whose id another tile's connection holds. Ids are one namespace across every tile and `add` is an
// upsert, so it used to save straight over it: a Windows PC added under a Linux PC's name re-platformed that machine,
// and a Linux PC added under an SSH connection's name dropped the SSH one without its handler ever removing what it had
// installed. An edit is the same kind and, where a kind's cards pin a discriminator (`platform`, `provider`), the same
// card (cardOf); anything else is a different connection that needs a name of its own.
export const refuseOtherTilesId = async (services: Services, input: Capability): Promise<void> => {
    const held = await services.capabilities.get(input.id);
    if (held === undefined || (held.kind === input.kind && cardOf(held) === cardOf(input))) {
        return;
    }
    const tile = contributionFor(await contributionRegistry(services), held.kind, held.config)?.spec.catalog.name ?? held.kind;
    throw new ORPCError("CONFLICT", {
        message: `"${input.id}" is already your ${tile} connection; give this one another name, or remove "${input.id}" first`,
    });
};
