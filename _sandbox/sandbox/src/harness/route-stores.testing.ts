import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Member, MembersStore } from "../auth/auth.js";
import { heldRow, memberRow } from "../auth/members/member-row.js";
import type { AutomationRecord } from "../automations/automations-store.js";
import type { RolesStore } from "../roles/roles-store.js";
import type { SshKeyStore } from "../capabilities/ssh-key-store.js";
import type { AccessProfile, AccessProfileEntry } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import { type AccessProfiles, heldTo } from "../auth/principals/access-profiles-store.js";
import type { ServicesStore } from "../auth/principals/services-store.js";
import type { SandboxSettingsStore } from "../settings/settings-store.js";
import { holdsAt, revisionOf } from "../store/record-revision.js";

// In-memory stores, one real implementation per persistence seam the routes and the turn read, so a suite can seed
// state and read back what a route wrote without touching the filesystem. A store a slice holds lives beside that
// slice's fake instead (`<slice>.testing.ts`); these are the rest.

// An in-memory roles store, the sandbox's named roles, without the fs.
export const memoryRolesStore = (initial: Role[] = []): RolesStore => {
    let roles = [...initial];
    const upsertAt = async (role: Role, base: string | undefined): Promise<string> => {
        holdsAt(roles.find((existing) => existing.id === role.id), base);
        roles = [...roles.filter((existing) => existing.id !== role.id), role];
        return revisionOf(role);
    };
    return {
        list: async () => roles,
        get: async (id) => roles.find((role) => role.id === id),
        upsert: async (role) => {
            await upsertAt(role, undefined);
        },
        upsertAt,
        remove: async (id) => {
            const next = roles.filter((role) => role.id !== id);
            const existed = next.length !== roles.length;
            roles = next;
            return existed;
        },
    };
};

// The settings in memory, those left out of `initial` at their defaults.
export const memorySettingsStore = (initial: Readonly<Record<string, unknown>> = {}): SandboxSettingsStore => {
    let held = SandboxSettingsSchema.parse(initial);
    const listeners = new Set<() => void>();
    const patch = async (change: (current: SandboxSettings) => Partial<SandboxSettings>) => {
        const before = held;
        const fields = change(before);
        if (Object.keys(fields).length > 0) {
            held = { ...before, ...fields };
            for (const listener of listeners) {
                listener();
            }
        }
        return { before, after: held };
    };
    return {
        get: async () => held,
        load: async () => ({ settings: held, unreadable: false }),
        set: (settings) => patch(() => settings),
        patch,
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};

// In-memory services (access/services-store.ts): who unattended work runs as.
export const memoryServicesStore = (initial: Service[] = []): ServicesStore => {
    let services = [...initial];
    const upsertAt = async (service: Service, base: string | undefined): Promise<string> => {
        holdsAt(services.find((existing) => existing.id === service.id), base);
        services = [...services.filter((existing) => existing.id !== service.id), service];
        return revisionOf(service);
    };
    return {
        list: async () => services,
        get: async (id) => services.find((service) => service.id === id),
        upsert: async (service) => {
            await upsertAt(service, undefined);
        },
        upsertAt,
        remove: async (id) => {
            const next = services.filter((service) => service.id !== id);
            const existed = next.length !== services.length;
            services = next;
            return existed;
        },
    };
};

// In-memory access profiles (access/access-profiles-store.ts): the sandbox's own, then `org` ones an organisation's
// policy would bring, which read as read-only and hide a local one with their id.
export const memoryAccessProfiles = (initial: AccessProfile[] = [], org: AccessProfile[] = []): AccessProfiles => {
    let own = [...initial];
    const upsertAt = async (profile: AccessProfile, base: string | undefined): Promise<string> => {
        holdsAt(own.find((existing) => existing.id === profile.id), base);
        own = [...own.filter((existing) => existing.id !== profile.id), profile];
        return revisionOf(profile);
    };
    const list = async (): Promise<AccessProfileEntry[]> => {
        const held = new Set(org.map((profile) => profile.id));
        return [
            ...own.filter((profile) => !held.has(profile.id)).map((profile): AccessProfileEntry => ({ ...profile, origin: "sandbox" })),
            ...org.map((profile): AccessProfileEntry => ({ ...profile, origin: "org" })),
        ];
    };
    return {
        list,
        get: async (id) => (await list()).find((profile) => profile.id === id),
        upsert: async (profile) => {
            await upsertAt(profile, undefined);
        },
        upsertAt,
        holdRole: async (role, id) => {
            own = own.map((profile) => heldTo(profile, role, profile.id === id));
        },
        remove: async (id) => {
            const next = own.filter((profile) => profile.id !== id);
            const existed = next.length !== own.length;
            own = next;
            return existed;
        },
    };
};

// An in-memory roster, the identities allowed besides the owner and what each was granted, without the fs. `profiles` is
// what rows holding a shared access are read through, as the file's are.
export const memoryMembersStore = (initial: Member[] = [], profiles?: Pick<AccessProfiles, "list">): MembersStore => {
    let members = [...initial];
    const list = async (): Promise<Member[]> => {
        const named = await profiles?.list();
        return named === undefined ? members : members.map((member) => heldRow(member, named));
    };
    return {
        list,
        add: async (email, grant, base) => {
            const previous = (await list()).find((member) => member.email === email);
            holdsAt(previous, base);
            members = [...members.filter((member) => member.email !== email), memberRow(email, grant, previous)];
        },
        remove: async (email) => {
            members = members.filter((member) => member.email !== email);
        },
    };
};

/* One automation as the store is handed it, every required field answered, so a case names only what it is about. */
export const automationConfig = (id: string, extra: Partial<Automation> = {}): Automation => ({
    id,
    trigger: { kind: "schedule", cron: "* * * * *" },
    prompt: `wake:${id}`,
    models: [{ provider: "claude", model: "claude-sonnet-4-6" }],
    enabled: true,
    ...extra,
});

// The same automation as the store hands it BACK: with its run history, empty until something fires it.
export const automationRecord = (id: string, extra: Partial<AutomationRecord> = {}): AutomationRecord => ({
    ...automationConfig(id),
    runs: [],
    ...extra,
});


// An in-memory ssh key store: the route suites' sandbox holds whatever keys a test files, and none to begin with.
export const memorySshKeyStore = (initial: Record<string, string> = {}): SshKeyStore => {
    const keys = new Map(Object.entries(initial));
    return {
        dir: "/nonexistent/ssh-keys",
        pathOf: (alias) => `/nonexistent/ssh-keys/${alias}`,
        put: async (alias, privateKey) => {
            keys.set(alias, privateKey);
        },
        get: async (alias) => keys.get(alias),
        has: async (alias) => keys.has(alias),
        remove: async (alias) => {
            keys.delete(alias);
        },
        aliases: async () => [...keys.keys()].toSorted(),
    };
};
