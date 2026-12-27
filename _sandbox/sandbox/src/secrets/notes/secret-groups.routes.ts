import { secretsContract } from "@intentic/sandbox-contract/contracts/secrets.contract";
import { type SecretGroupFacts, type SecretGroupPick, withSecretGroups } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import type { StackGrant } from "@intentic/sandbox-contract/schemas/stack-grants";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { noteAudit } from "../../audit/audit-http.js";
import type { Services } from "../../composition.js";
import { stackGrants } from "../stack-grants/stack-grants.js";
import { filedBy } from "./note-stored.js";
import type { SecretNote } from "./secret-notes.js";

// WHICH GROUP THE SECRETS PAGE LISTS EACH ENTRY UNDER (2026-12-16): the inventory's join, and the one edit. The group is
// worked out over the whole inventory (policy/secrets/secret-groups.ts, which the demo daemon runs too), from a pick a person or
// an agent made (secret-notes.ts), the managed stacks' grants, the paired computers and each connection's kind.

type Deps = Pick<Services, "secretNotes" | "grants" | "logger">;

// What the inventory joins besides the entries themselves. A display surface: an unreadable file costs only its facts,
// said in the log, never the answer.
export interface GroupingRead {
    readonly notes: Readonly<Record<string, SecretNote>>;
    readonly grants: readonly StackGrant[];
}

export const readGrouping = async (services: Deps): Promise<GroupingRead> => {
    const [notes, grants] = await Promise.all([
        services.secretNotes.all().catch((error: Error): GroupingRead["notes"] => {
            services.logger.warn({ err: error }, "secrets inventory: the secret notes could not be read, so no group anybody picked shows");
            return {};
        }),
        stackGrants(services.grants).catch((error: Error): readonly StackGrant[] => {
            services.logger.warn({ err: error }, "secrets inventory: the stack grants could not be read, so no secret is grouped by its stack");
            return [];
        }),
    ]);
    return { notes, grants };
};

/** The entries with each one's group and what was said of it joined on: run last, over the whole list, since a group
 *  counts the other entries' hosts and names. */
export const withGrouping = (entries: readonly SecretInventoryEntry[], read: GroupingRead, capabilities: readonly Capability[]): SecretInventoryEntry[] => {
    const picks = new Map<string, SecretGroupPick>();
    for (const [key, note] of Object.entries(read.notes)) {
        if (note.group !== undefined) {
            picks.set(key, note.group);
        }
    }
    const facts: SecretGroupFacts = {
        picks,
        stacks: read.grants.map((grant) => ({ stack: grant.stack, secrets: grant.secrets })),
        computers: capabilities.filter((capability) => capability.kind === "device").map((capability) => capability.id),
        kinds: new Map(capabilities.map((capability) => [capability.id, capability.kind])),
    };
    return withSecretGroups(entries, facts).map((entry) => {
        const about = read.notes[entry.key]?.about;
        return about === undefined ? entry : { ...entry, about };
    });
};

// `listed` says whether the inventory has an entry under a key (secrets.routes.ts): a group is for something the page shows.
export const createSecretGroupRoutes = (services: Pick<Services, "auth" | "secretNotes">, listed: (key: string) => Promise<boolean>) => {
    const i = implement(secretsContract).$context<OrpcContext>();
    return {
        // A person's pick from the page, or an agent's from `secrets group`; no group is back to the one worked out.
        group: i.group.handler(async ({ input, context }) => {
            noteAudit({ target: input.key });
            if (!(await listed(input.key))) {
                throw new ORPCError("NOT_FOUND", {
                    message: `nothing here is listed as "${input.key}": name a stored secret, a connection by its id, or a computer's keyring entry, as the Secrets page lists it`,
                });
            }
            if ((await services.secretNotes.setGroup(input.key, input.group, await filedBy(services, context.headers))) === "kept") {
                const held = (await services.secretNotes.all())[input.key]?.group?.name;
                throw new ORPCError("FORBIDDEN", {
                    message: `A person filed "${input.key}" under "${held ?? "a group of their own"}" on the Secrets page, and only a person moves it from there. Leave it where it is.`,
                });
            }
            return { ok: true } as const;
        }),
    };
};
