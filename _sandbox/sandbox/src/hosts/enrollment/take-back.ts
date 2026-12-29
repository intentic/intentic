import type { AccessEnded } from "@intentic/sandbox-contract/schemas/members";
import { rosterCaller, sameEmail } from "../../auth/members/member-caller.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import type { SyncMode } from "../../peers/enrollment.js";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { revokeFiles } from "./file-access.js";
import { nameOf } from "./install-records.js";
import { type Paired, pairsAt } from "./paired-by.js";

/* WHAT GOES WITH A PERSON'S ACCESS, OF THE COMPUTERS THEY PAIRED (paired-by.ts): each file grant they no longer hold the
   access for, with its key and its open streams, which follow the records (file-access.ts `installRules`), and every pairing
   of theirs nobody has spent. Somebody else's stay, the owner's always among them. A grant that names nobody stays too, and
   is named in the answer where the person could have made it: whoever removed them can tell whose laptop that is, and
   this sandbox cannot. */

type TakesBack = Pick<Services, "config" | "events" | "hosts" | "logger" | "members" | "ownerEmail" | "syncPairings">;

const takeBack = async (services: TakesBack, { email, was }: DomainEventMap["access.revoked"]): Promise<AccessEnded> => {
    const owner = await services.ownerEmail();
    if (owner === undefined) {
        // Nobody signs in here, so nobody is named.
        return {};
    }
    // A roster this build cannot read lists nobody, and nothing is taken away on that word.
    await services.members.requireReadable?.();
    const tier = rosterCaller(owner, await services.members.list(), email)?.tier;
    const ended = ({ mode, mintedBy }: Paired): boolean => mintedBy !== undefined && sameEmail(mintedBy, email) && !pairsAt(tier, mode);
    services.syncPairings.drop(ended);
    const computers = await revokeFiles(services, ({ files }) => files !== undefined && ended(files));
    // The modes this change took from them: held before it, or before anybody can say, and not now.
    const lost = (mode: SyncMode): boolean => !pairsAt(tier, mode) && (was === undefined ? tier === undefined : pairsAt(was, mode));
    const unnamed = (await services.hosts.records()).value
        .filter(({ files }) => files !== undefined && files.mintedBy === undefined && lost(files.mode))
        .map(nameOf);
    if (computers.length > 0) {
        services.logger.info({ computers }, "hosts: took back the computers of a person whose access here ended or was lowered");
    }
    return { ...opt("computers", computers.length === 0 ? undefined : computers), ...opt("unnamed", unnamed.length === 0 ? undefined : unnamed) };
};

/** Subscribes the taking back; composition.ts `wireReactions` calls it once. */
export const takeBackPaired = (services: TakesBack): void => {
    services.events.subscribe("access.revoked", (revoked) => {
        const ended = takeBack(services, revoked).catch((error: Error) => {
            services.logger.warn(
                { err: error },
                "hosts: the computers of a person whose access ended could not be taken back; none of them is let in while the person is not",
            );
            return {};
        });
        revoked.ended?.(ended);
    });
};
