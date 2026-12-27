import { accessFence, accessFolder, fenceIntersection } from "@intentic/sandbox-contract/policy/fence-paths";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import type { Member } from "../auth/auth.js";
import { opt } from "../opt.js";
import { stewardOf } from "./steward.js";

/* WHETHER A SERVICE MAY STILL RUN, asked before unattended work starts a turn as it.
   A service acts for its steward, so one whose steward left the roster (or no longer runs agents here), whose own record
   is gone, or whose profile is gone would reach nothing: its run is skipped with the reason instead, where the owner reads
   it on the automation's history or the link's task, rather than started and refused at every exit.
   The answer also carries the fence its run is born inside, as the folders a conversation's fence is latched in
   (conversations/actor/identity-latch.ts). */

export type ServiceStanding =
    | { readonly ok: true; readonly service: Service; readonly areas?: readonly string[] }
    | { readonly ok: false; readonly reason: string };

export interface ServiceStandingDeps {
    readonly services: { readonly get: (id: string) => Promise<Service | undefined> };
    readonly accessProfiles: { readonly get: (id: string) => Promise<AccessProfile | undefined> };
    readonly members: { readonly list: () => Promise<readonly Member[]> };
    readonly ownerEmail: () => Promise<string | undefined>;
}

// The fence a service's run is born inside: what its steward may see, held under what its shared access names.
const areasOf = (steward: readonly string[] | undefined, profile: AccessProfile | undefined): { readonly areas?: readonly string[] } =>
    opt("areas", fenceIntersection(accessFence(steward), accessFence(profile?.areas))?.map(accessFolder));

const WHERE = "on Sandbox ▸ Access ▸ People";

/** Whether the service named can run now, and the fence its run is born inside. */
export const serviceStanding = async (deps: ServiceStandingDeps, id: string): Promise<ServiceStanding> => {
    const service = await deps.services.get(id);
    if (service === undefined) {
        return { ok: false, reason: `It runs as the bot "${id}", which this sandbox no longer has: point it at another bot, or write that one again ${WHERE}.` };
    }
    const name = service.label ?? service.id;
    const [owner, roster, profile] = await Promise.all([
        deps.ownerEmail(),
        deps.members.list(),
        service.profile === undefined ? undefined : deps.accessProfiles.get(service.profile),
    ]);
    if (service.profile !== undefined && profile === undefined) {
        return { ok: false, reason: `It runs as the bot "${name}", whose shared access "${service.profile}" no longer exists: give the bot another ${WHERE}.` };
    }
    const steward = stewardOf(service.steward, owner, roster);
    if (steward.runs) {
        return { ok: true, service, ...areasOf(steward.see, profile) };
    }
    const acting = `It runs as the bot "${name}", which acts for ${service.steward}`;
    return {
        ok: false,
        reason:
            steward.why === "gone"
                ? `${acting}, who no longer has access to this sandbox: pick who it acts for ${WHERE}.`
                : `${acting}, who does not run agents here: have it act for someone who does ${WHERE}.`,
    };
};
