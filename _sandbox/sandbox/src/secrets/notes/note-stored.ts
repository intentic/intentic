import type { SecretGroupPick } from "@intentic/sandbox-contract/policy/secrets/secret-groups";
import type { SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { holdsRightBearer } from "../../auth/owner-gates.js";
import type { Services } from "../../composition.js";
import { turnClaimOf } from "../../seams/workload-stamp.js";

// The doors that store a secret, and the `group` route, saying who asked and what they said of it (secret-notes.ts).

const claimOf = (headers: Headers) => turnClaimOf((name) => headers.get(name) ?? undefined);

/** Who a group named on this call is filed as: a person's own request (no agent header, no turn named, and a bearer that
 *  runs secrets: the owner, Full access, a member given Secrets) as the owner's; anything else the route admits (the
 *  agent's CLI, a panel's token) as an agent's, which never replaces a person's pick. Refuses nobody: a turn named
 *  without its proof is still an agent's call, and filed as one. A loopback daemon has one person, and its agent's CLI
 *  still sends the agent header. */
export const filedBy = async (services: Pick<Services, "auth">, headers: Headers): Promise<SecretGroupPick["by"]> => {
    const agent = headers.get("x-intentic-agent") !== null || claimOf(headers).kind !== "none";
    return !agent && (await holdsRightBearer(services, headers, "secrets")) ? "owner" : "agent";
};

/** The conversation a call proves it comes from, for a secret's provenance; undefined for a person's, and for a name
 *  without its proof, which is not believed. */
export const provenConversation = (headers: Headers): string | undefined => {
    const claim = claimOf(headers);
    return claim.kind === "proven" ? claim.conversationId : undefined;
};

export interface StoredNote {
    readonly about: SecretAbout;
    // "first": only where nothing was recorded yet (secret-notes.ts `setAbout`).
    readonly keep?: "first" | undefined;
    // The group the caller named as it stored the secret, and who that caller is.
    readonly group?: SecretGroupPick | undefined;
}

/** Notes what was said of a secret just stored. Never throws: the value is stored by then and stays stored, and a note is
 *  display only, so one that cannot be written costs its line on the Secrets page and a warning in the log. */
export const noteStored = async (services: Pick<Services, "secretNotes" | "logger">, key: string, note: StoredNote): Promise<void> => {
    try {
        await services.secretNotes.setAbout(key, note.about, note.keep);
        if (note.group !== undefined) {
            await services.secretNotes.setGroup(key, note.group.name, note.group.by);
        }
    } catch (error) {
        services.logger.warn({ err: error }, `secrets: what was said of ${key} as it was stored could not be kept`);
    }
};
