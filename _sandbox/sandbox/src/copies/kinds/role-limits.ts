import { type AccessProfile, type AccessProfileEntry, AccessProfileSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { z } from "zod";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { present } from "../../opt.js";
import { accountItems, type AiAccountKindDeps } from "./ai-account-kind.js";

/* WHAT A ROLE MAY REACH AT MOST. A sandbox keeps it off the workspace, as the access profiles that list the role, and a
   role with none reaches everything, so the limits go with the role. Here they are held beside any the role already has:
   it is then under all of them, which can only narrow. What a profile says about people (whether they run agents, where
   they edit) means nothing for a role and stays. */

export const RoleLimitSchema = AccessProfileSchema.pick({
    id: true,
    label: true,
    brief: true,
    areas: true,
    credentials: true,
    aiAccounts: true,
    tools: true,
});
export type RoleLimit = z.infer<typeof RoleLimitSchema>;

export type RoleLimitDeps = AiAccountKindDeps & Pick<Services, "accessProfiles">;

type Narrowing = Pick<RoleLimit, "areas" | "credentials" | "aiAccounts" | "tools">;

const narrowingOf = ({ areas, credentials, aiAccounts, tools }: Partial<Narrowing>): Narrowing => present({ areas, credentials, aiAccounts, tools });

/** The narrowing alone: what a profile is called differs without limiting anything differently. */
export const limitKey = (limit: Partial<Narrowing>): string => canon(narrowingOf(limit));

// An account's id is its own sandbox's, so a list of them travels as who they are. One not here stays as it came, which
// names nobody: the role is held off accounts rather than let onto all.
const renamed = <T extends Narrowing>(limit: T, names: ReadonlyMap<string, string>): T =>
    limit.aiAccounts === undefined
        ? limit
        : { ...limit, aiAccounts: limit.aiAccounts.map((key) => (names.get(key) ?? key).slice(0, 300)).toSorted() };

export const roleLimitsReader = async (deps: RoleLimitDeps): Promise<(role: string) => RoleLimit[]> => {
    const profiles = (await deps.accessProfiles.list()).filter((profile) => (profile.roles ?? []).length > 0 && limitKey(profile) !== canon({}));
    const names = profiles.some((profile) => profile.aiAccounts !== undefined) ? await accountItems(deps) : new Map<string, string>();
    return (role) =>
        profiles.filter((profile) => profile.roles?.includes(role) === true).map((profile) => renamed(RoleLimitSchema.parse(profile), names));
};

const ownProfile = ({ origin: _origin, ...profile }: AccessProfileEntry): AccessProfile => profile;

/** The profiles to write so that `role` is held to all of `limits` here, worked out against the ones there are. */
export const limitWrites = async (
    deps: RoleLimitDeps,
    role: string,
    limits: readonly RoleLimit[],
): Promise<{ readonly writes: AccessProfile[]; readonly unknownAccounts: boolean }> => {
    if (limits.length === 0) {
        return { writes: [], unknownAccounts: false };
    }
    const here = new Map((await deps.accessProfiles.list()).map((profile) => [profile.id, profile]));
    const local = new Map([...(await accountItems(deps))].map(([key, item]) => [item, key]));
    const writes: AccessProfile[] = [];
    let unknownAccounts = false;
    for (const sent of limits) {
        const limit = renamed(sent, local);
        unknownAccounts ||= limit.aiAccounts?.some((key) => key.startsWith("ai-account:")) === true;
        const names = [
            limit.id,
            ...Array.from({ length: 50 }, (_, at) => `${role}-${limit.id}`.slice(0, 55) + (at === 0 ? "" : `-${String(at + 1)}`)),
        ];
        // One of that name that says something else is somebody's own: this one goes beside it.
        const id = names.find((name) => {
            const held = here.get(name);
            return held === undefined || (limitKey(held) === limitKey(limit) && (held.origin === "sandbox" || held.roles?.includes(role) === true));
        });
        if (id === undefined) {
            throw new Error(`This sandbox has too many access profiles called ${limit.id}. Rename one, then copy again.`);
        }
        const held = here.get(id);
        if (held?.roles?.includes(role) === true) {
            continue;
        }
        const write: AccessProfile =
            held === undefined ? { ...limit, id, roles: [role] } : { ...ownProfile(held), roles: [...(held.roles ?? []), role] };
        writes.push(write);
        here.set(id, { ...write, origin: "sandbox" });
    }
    return { writes, unknownAccounts };
};

/** Takes the role out of the profiles that were written for it, and a profile that was made for it alone away. */
export const undoLimitWrites = async (
    deps: Pick<Services, "accessProfiles">,
    role: string,
    written: readonly { readonly id: string; readonly made: boolean }[],
): Promise<void> => {
    for (const { id, made } of written) {
        const held = await deps.accessProfiles.get(id);
        if (held === undefined || held.origin === "org") {
            continue;
        }
        const roles = (held.roles ?? []).filter((name) => name !== role);
        await (made && roles.length === 0 ? deps.accessProfiles.remove(id) : deps.accessProfiles.upsert({ ...ownProfile(held), roles }));
    }
};
