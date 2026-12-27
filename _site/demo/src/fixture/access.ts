import type { InviteRecord } from "@intentic/api-contract";
import {
    type AccessHolder,
    type AccessProfile,
    type AccessProfileEntry,
    type AccessProfileSaved,
    AccessProfileSchema,
    profileAccess,
} from "@intentic/sandbox-contract/schemas/access-profiles";
import { type AccessAsk, type AccessRequest, type Member, type MemberGrant, tierOf } from "@intentic/sandbox-contract/schemas/members";
import { type Service, ServiceSchema } from "@intentic/sandbox-contract/schemas/services";
import type { GrantedTier } from "@intentic/sandbox-contract/schemas/shared";
import { demoRoles } from "../daemon/extensions/roles";
import { demoHomeOnly, demoManages, demoQuiet, demoTier } from "../mode";
import { DEMO_USER } from "../world/account";

// THE SHARED ACCESS ROSTER: the Access tab reads two copies of who may reach this sandbox — the platform's record
// (tier, invite state) and the daemon's enforced grant (the one that knows the fence) — and the tab only makes sense
// when the two agree. One store here, read by both seams (platform.ts, daemon.ts), is what keeps them agreeing
// through a grant, a re-grade and a revoke.

// The daemon's row, an answer only where it was granted, beside what the platform keeps of the invite. One holding a
// shared access says what that access says now (`rowOf`), as the real store reads it (auth/members/member-row.ts).
interface DemoMember extends Member {
    status: InviteRecord["status"];
    invitedAt: string;
}

const ago = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString();

// The reader's own row, when the demo is read below the owner: the tier it is read as and the rights it was given.
const readerRow = (tier: GrantedTier): DemoMember => {
    const row: DemoMember = { email: DEMO_USER.email, tier, status: `accepted`, invitedAt: ago(60) };
    if (tier !== `maintainer` && demoManages.length > 0) {
        row.manages = [...demoManages];
    }
    if (demoHomeOnly) {
        row.agents = `home`;
    }
    return row;
};

// Three states worth seeing at once: an accepted collaborator, a guest kept to the one folder Maya works in, and an
// invite still out. A quiet recording (mode.ts `demoQuiet`) is the ordinary team without that guest, whose row
// carries a folder and the role she talks to: a teammate and an invite are the whole of what sharing is.
// Jo's assistants are held to the code host and the error tracker, and Jo's turns to the second Claude subscription: the
// row says so in its line, and the panel opens on those ticked.
const roster: DemoMember[] = [
    {
        email: `jo@acme.dev`,
        profile: `engineering`,
        tier: `collaborator`,
        status: `accepted`,
        invitedAt: ago(26),
    },
    ...(demoQuiet() ? [] : [{ email: `sam@acme.dev`, tier: `guest` as const, areas: [`web/support/`], status: `accepted` as const, invitedAt: ago(9) }]),
    // Somebody with nothing here but a home conversation, whose agents run no commands: the one whose phone is managed
    // (fixture/phones/phoneRules.ts).
    ...(demoQuiet()
        ? []
        : [{ email: `noa@acme.dev`, tier: `guest` as const, agents: `home` as const, tools: { shell: false as const, code: false as const }, status: `accepted` as const, invitedAt: ago(20) }]),
    { email: `rin@acme.dev`, tier: `viewer`, status: `pending`, invitedAt: ago(1) },
    // Someone the owner made a co-admin, whose access only the owner or Full access changes.
    ...(demoQuiet() ? [] : [{ email: `max@acme.dev`, tier: `maintainer` as const, status: `accepted` as const, invitedAt: ago(40) }]),
    // The reader themselves, when the demo is read below the owner (`?as=`): the roster holds their row too, with the
    // parts of the sandbox they were given (`?manages=`).
    ...(demoTier === `owner` ? [] : [readerRow(demoTier)]),
];

const index = (email: string): number => roster.findIndex((member) => member.email === email.toLowerCase());

// What people have asked the owner for (POST /members/requests): Jo, refused on Secrets, asked to be a maintainer two
// hours ago, which the owner's Access tab lists beside the roster. A quiet recording has nobody waiting.
const requests = new Map<string, AccessRequest>(
    demoQuiet() ? [] : [[`jo@acme.dev`, { email: `jo@acme.dev`, want: `maintainer`, place: `Secrets`, at: Date.now() - 2 * 3_600_000 }]],
);

/** Every open request, newest first. */
export const accessRequests = (): AccessRequest[] => [...requests.values()].sort((left, right) => right.at - left.at);

/** This person's open request, if they have one. */
export const accessRequestOf = (email: string): AccessRequest | undefined => requests.get(email.toLowerCase());

/** Records an ask, replacing any the person made before. */
export const askAccess = (email: string, ask: AccessAsk): void => {
    requests.set(email.toLowerCase(), { email: email.toLowerCase(), ...ask, at: Date.now() });
};

/** Answers a person's request: by a grant, a removal, or the owner dismissing it. */
export const settleAccess = (email: string): void => {
    requests.delete(email.toLowerCase());
};

/** The platform's copy: tier and invite state, never the fence. */
export const inviteRecords = (): InviteRecord[] =>
    roster.map(({ email, tier, status, invitedAt, manages }) => {
        const record: InviteRecord = { email, tier, status, invitedAt };
        if (manages !== undefined) {
            record.manages = [...manages];
        }
        return record;
    });

// A shared access as the answers of whoever holds it, which stand in place of any of their own.
const answersOf = (profile: AccessProfile): Partial<Member> => {
    const { agents, see, edit, lands } = profileAccess(profile);
    return {
        tier: tierOf(profileAccess(profile)),
        agents,
        areas: see === undefined ? undefined : [...see],
        edit: edit === `none` ? undefined : edit === `all` ? edit : [...edit],
        lands,
        credentials: profile.credentials,
        aiAccounts: profile.aiAccounts,
        tools: profile.tools,
        assistants: profile.assistants,
    };
};

/** The daemon's copy: the enforced access, copied so a reader's edits never reach the store. */
export const grants = (): Member[] =>
    roster.map(({ status: _status, invitedAt: _invitedAt, ...row }) => {
        const profile = demoProfiles.find((entry) => entry.id === row.profile);
        return structuredClone(profile === undefined ? row : { ...row, ...answersOf(profile) });
    });

// A grant silent about an answer keeps the row's and `all` lifts it, as the real store writes one.
const kept = <T>(granted: T | `all` | undefined, held: T | undefined): T | undefined => (granted === `all` ? undefined : (granted ?? held));

/** Upsert, as both stores do: granting an address that already holds access re-grades it and replaces its folders. */
export const grantAccess = (grant: MemberGrant): void => {
    const email = grant.email.toLowerCase();
    const at = index(email);
    const held = at === -1 ? undefined : roster[at];
    // Full access is every answer but what its conversations spend.
    const below = grant.tier !== `maintainer`;
    const manages = below ? (grant.manages ?? held?.manages ?? []) : [];
    const row: DemoMember = {
        email,
        tier: grant.tier,
        status: held?.status ?? `pending`,
        invitedAt: held?.invitedAt ?? new Date().toISOString(),
        areas: grant.areas,
        agents: below ? grant.agents : undefined,
        edit: below ? grant.edit : undefined,
        lands: grant.lands === true ? true : undefined,
        emailSignIn: (grant.emailSignIn ?? held?.emailSignIn) === true ? true : undefined,
        credentials: kept(grant.credentials, held?.credentials),
        aiAccounts: kept(grant.aiAccounts, held?.aiAccounts),
        tools: below ? kept(grant.tools, held?.tools) : undefined,
        // The role an assistant wears, kept while they go on working through one.
        assistants: below ? kept(grant.assistants, grant.agents === held?.agents ? held?.assistants : undefined) : undefined,
        profile: below ? grant.profile : undefined,
        manages: manages.length === 0 ? undefined : [...manages],
    };
    if (at === -1) {
        roster.push(row);
    } else {
        roster[at] = row;
    }
};

export const revokeAccess = (email: string): void => {
    const at = index(email);
    if (at !== -1) {
        roster.splice(at, 1);
    }
};

// Sample access for the editor demo; shared by the typed routes and roster writes.
export const demoProfiles: AccessProfileEntry[] = [
    { id: `engineering`, label: `Engineering`, brief: `Build and review with the team’s code tools`, origin: `sandbox`, agents: `run`, credentials: { capabilities: [`github`, `sentry`], secrets: [`SENTRY_DSN`] }, aiAccounts: [`claude:acc_claude_demo_2`], tools: { sandbox: false } },
    { id: `support-chat`, label: `Support chat`, brief: `Ask the roles that start in support`, origin: `sandbox`, agents: `chat`, areas: [`web/support/`], credentials: { capabilities: [], secrets: [] } },
    { id: `org-reader`, label: `Organisation reader`, brief: `Read and search without commands`, origin: `org`, agents: `run`, tools: { files: `read`, shell: false, code: false } },
    // What a role may reach is a profile listing it: Owen posts and reads the site, and runs no command.
    { id: `growth-readonly`, label: `Growth (read-only)`, brief: `Post as the brand, read the marketing site`, origin: `sandbox`, areas: [`web/site/`], tools: { files: `read`, shell: false }, roles: [`owen-growth`] },
];
const demoServices: Service[] = [
    { id: `nightly-review`, label: `Nightly review`, brief: `Review changes overnight`, steward: `ada@acme.dev`, profile: `engineering` },
    { id: `support-desk`, label: `Support desk`, steward: `jo@acme.dev`, profile: `support-chat` },
];
// Everyone an access holds: people, then bots, then the roles it lists.
const holdersOf = ({ id, roles = [] }: AccessProfile): AccessHolder[] => [
    ...roster.filter((member) => member.profile === id).map(({ email }) => ({ kind: `person` as const, id: email, name: email })),
    ...demoServices.filter((service) => service.profile === id).map((service) => ({ kind: `bot` as const, id: service.id, name: service.label ?? service.id })),
    ...demoRoles.filter((role) => roles.includes(role.id)).map((role) => ({ kind: `role` as const, id: role.id, name: role.label ?? role.id })),
];
const ownOf = (id: string): AccessProfileEntry | undefined => {
    const found = demoProfiles.find((entry) => entry.id === id);
    if (found?.origin === `org`) {
        throw new Error(`Managed by the organisation`);
    }
    return found;
};
const saveProfile = (asked: AccessProfile): AccessProfileSaved => {
    const profile: AccessProfileEntry = { ...AccessProfileSchema.parse(asked), origin: `sandbox` };
    const held = ownOf(profile.id);
    if (held === undefined) {
        demoProfiles.push(profile);
    } else {
        demoProfiles[demoProfiles.indexOf(held)] = profile;
    }
    // A shared access never manages, so its tier is never a maintainer's; narrowed here rather than asserted.
    const tier = tierOf(profileAccess(profile));
    return { ok: true, holders: tier === `maintainer` ? [] : roster.filter((member) => member.profile === profile.id).map(({ email }) => ({ email, tier })) };
};
// The one that holds a role and no other of the sandbox's own, or none.
const holdRole = (role: string, id: string | undefined): void => {
    for (const profile of demoProfiles.filter((entry) => entry.origin !== `org`)) {
        const others = (profile.roles ?? []).filter((entry) => entry !== role);
        profile.roles = profile.id === id ? [...others, role] : others;
    }
};
const removeProfile = (id: string): void => {
    if (roster.some((member) => member.profile === id) || demoServices.some((service) => service.profile === id)) {
        throw new Error(`Profile is held by a person or service`);
    }
    const held = ownOf(id);
    if (held !== undefined) {
        demoProfiles.splice(demoProfiles.indexOf(held), 1);
    }
};
const saveDemoService = (asked: Service): void => {
    const service = ServiceSchema.parse(asked);
    const at = demoServices.findIndex((entry) => entry.id === service.id);
    if (at === -1) {
        demoServices.push(service);
    } else {
        demoServices[at] = service;
    }
};
const removeDemoService = (id: string): void => {
    const at = demoServices.findIndex((entry) => entry.id === id);
    if (at !== -1) {
        demoServices.splice(at, 1);
    }
};

// The daemon's `/access/profiles` and `/access/services` routes over the stores above, spread into the fixture router
// (daemon/procedures.ts) beside the rest.
export const accessDoors = {
    accessProfiles: {
        list: () => ({ profiles: demoProfiles.map((profile) => ({ ...profile, holders: holdersOf(profile) })) }),
        save: (profile: AccessProfile) => saveProfile(profile),
        hold: ({ role, profile }: { readonly role: string; readonly profile?: string | undefined }) => {
            holdRole(role, profile);
            return { ok: true as const };
        },
        remove: ({ id }: { readonly id: string }) => {
            removeProfile(id);
            return { ok: true as const };
        },
    },
    services: {
        list: () => ({ services: demoServices }),
        save: (service: Service) => {
            saveDemoService(service);
            return { ok: true as const };
        },
        remove: ({ id }: { readonly id: string }) => {
            removeDemoService(id);
            return { ok: true as const };
        },
    },
};
