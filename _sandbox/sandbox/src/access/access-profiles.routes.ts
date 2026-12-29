import { accessProfilesContract } from "@intentic/sandbox-contract/contracts/access-profiles.contract";
import { type AccessProfile, type AccessProfileSaved, AccessProfileSchema, profileAccess } from "@intentic/sandbox-contract/schemas/access-profiles";
import { holdsRight } from "@intentic/sandbox-contract/schemas/members";
import { accessFolders } from "@intentic/sandbox-contract/policy/fence-paths";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import type { Services } from "../composition.js";
import type { Member } from "../auth/auth.js";
import { endedAnswer, endedTogether, revokeHeld } from "../auth/members/revoke-held.js";
import { opt } from "../opt.js";
import { revised, staleAs } from "../store/record-revision.js";
import { holdersOf } from "./holders.js";
import { refuseAccess } from "./refuse-access.js";

// The access profiles. A maintainer reads them, to point a service at one; writing one
// changes what everybody holding it may do, so the writes are for whoever runs people and access, as the roster's
// are: the owner, Full access, or a member given People & access, who never rewrites the profile they hold.

export type AccessProfilesRoutesDeps = Pick<Services, "accessProfiles" | "services" | "members" | "roles" | "auth" | "wsTickets" | "mediaTickets" | "events"> &
    Partial<Pick<Services, "orgPolicy">>;

const refuseUnlessPeople = async (services: AccessProfilesRoutesDeps, { actor: { reach } }: OrpcContext, id: string): Promise<void> => {
    if (!holdsRight(reach, "people")) {
        throw new ORPCError("FORBIDDEN", { message: "only someone who runs people and access decides what a shared access lets its holders reach" });
    }
    if (reach.tier === "owner" || reach.tier === "maintainer") {
        return;
    }
    const email = reach.email?.toLowerCase();
    if ((await services.members.list()).some((member) => member.email.toLowerCase() === email && member.profile === id)) {
        throw new ORPCError("FORBIDDEN", { message: `"${id}" is the profile your own access comes from: the owner or someone with Full access changes it` });
    }
};

const refuseOrgProfile = async (services: AccessProfilesRoutesDeps, id: string): Promise<void> => {
    if ((await services.accessProfiles.get(id))?.origin === "org") {
        throw new ORPCError("FORBIDDEN", { message: `"${id}" is your organisation's profile: it is changed on the organisation's console, not here` });
    }
};

// The people a profile holds, with the tier it makes for them, and what their browsers still hold of the access it was
// before closed, as a re-grade closes it, with what went with it. `before` is the roster as it read until the save. A
// profile never manages (profileAccess), so its tier is never a maintainer's.
const settleHolders = async (services: AccessProfilesRoutesDeps, id: string, before: readonly Member[]): Promise<Pick<AccessProfileSaved, "holders" | "ended">> => {
    services.auth?.connections.revokeBots();
    const holders = (await services.members.list()).flatMap(({ email, tier, profile }) => (profile !== id || tier === "maintainer" ? [] : [{ email, tier }]));
    const ended = await Promise.all(holders.map(({ email }) => revokeHeld(services, email, before.find((member) => member.email === email)?.tier)));
    return { holders: holders.map(({ email, tier }) => ({ email: email.toLowerCase(), tier })), ...endedAnswer(endedTogether(ended)) };
};

const HOLDER_WORDS = { person: (name: string) => name, bot: (name: string) => `the service "${name}"`, role: (name: string) => `the role "${name}"` } as const;

export const createAccessProfilesRoutes = (services: AccessProfilesRoutesDeps) => {
    const i = implement(accessProfilesContract).$context<OrpcContext>();
    const ensureChanges = async (context: OrpcContext, id: string): Promise<void> => {
        await refuseUnlessPeople(services, context, id);
        await refuseOrgProfile(services, id);
    };
    return {
        list: i.list.handler(async () => {
            const [profiles, holders] = await Promise.all([services.accessProfiles.list(), holdersOf(services)]);
            return { profiles: profiles.map(({ origin, ...profile }) => ({ ...revised(profile), origin, holders: [...(holders.get(profile.id) ?? [])] })) };
        }),
        save: i.save.handler(async ({ input: { revision: base, ...sent }, context, errors }) => {
            await ensureChanges(context, sent.id);
            const profile: AccessProfile = {
                ...sent,
                ...opt("areas", sent.areas === undefined ? undefined : accessFolders(sent.areas)),
                ...opt("edit", Array.isArray(sent.edit) ? accessFolders(sent.edit) : sent.edit),
            };
            const refused = await refuseAccess(services, { access: profileAccess(profile), assistants: profile.assistants, by: context.identity?.email });
            if (refused !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: refused });
            }
            const before = await services.members.list();
            const revision = await services.accessProfiles.upsertAt(profile, base).catch(staleAs(errors.CONFLICT, AccessProfileSchema));
            noteAudit({ target: profile.id, details: { areas: profile.areas ?? "all", agents: profile.agents ?? "run" } });
            return { ok: true as const, revision, ...(await settleHolders(services, profile.id, before)) };
        }),
        hold: i.hold.handler(async ({ input: { role, profile: id }, context }) => {
            const left = (await services.accessProfiles.list()).filter((profile) => profile.origin === "sandbox" && profile.roles?.includes(role) === true);
            // Asked about the ones it leaves too, and with nothing to leave or join, still of whoever may change any.
            for (const changed of new Set([id ?? "", ...left.map((profile) => profile.id)])) {
                await ensureChanges(context, changed);
            }
            if (id !== undefined && (await services.accessProfiles.get(id)) === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `no such shared access: ${id}` });
            }
            await services.accessProfiles.holdRole(role, id);
            noteAudit({ target: id ?? "none", details: { role, from: left.map((profile) => profile.id) } });
            return { ok: true as const };
        }),
        remove: i.remove.handler(async ({ input, context }) => {
            await ensureChanges(context, input.id);
            // Named holders, not a count: every name here is one the owner may already read on the Access page. A role
            // it lists counts too: taking the profile away would widen every conversation wearing that role.
            const holders = ((await holdersOf(services)).get(input.id) ?? []).map(({ kind, name }) => HOLDER_WORDS[kind](name));
            if (holders.length > 0) {
                throw new ORPCError("CONFLICT", { message: `still held by ${holders.join(", ")}; move them off it first` });
            }
            noteAudit({ target: input.id });
            await services.accessProfiles.remove(input.id);
            return { ok: true as const };
        }),
    };
};
