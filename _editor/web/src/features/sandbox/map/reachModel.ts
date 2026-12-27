import type { ControlScope, ControlTokenSummary } from "@intentic/sandbox-contract/policy/control-scopes";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { accessFence, type Fence, fenceIntersection, pathInsideFolder } from "@intentic/sandbox-contract/policy/fence-paths";
import { isSignedInAccount, roleAllowsCapability } from "@intentic/sandbox-contract/policy/role-capability";
import { fenceHoldsRole } from "@intentic/sandbox-contract/policy/role-home";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { CapabilityKind } from "@intentic/sandbox-contract/schemas/capabilities";
import { type Member, memberAccess, REACHABLE_CREDENTIAL_KINDS } from "@intentic/sandbox-contract/schemas/members";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import type { S2sContact, S2sGrants, S2sTaskGrant } from "@intentic/sandbox-contract/schemas/s2s";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";

// Pure, language-free reach graph joins incoming principals to the box's folders, roles, credentials and external connections.
// Derive people from memberAccess/fenceHoldsRole/credential reach; chat-only access is further limited by reachable roles.
// Control tokens are unfenced at their scope tier; a contact's tasks run unattended as their role, or without an account when they name none.
// The composable gathers data, views translate ids and reachLighting computes focus; lit reach must match daemon authorization.

/** How a principal reaches a node: changes it by hand, reads it, acts through it, or acts through it only as a role. */
export type ReachHow = `edit` | `see` | `use` | `through`;

export type GroupKey = `services` | `accounts` | `machines` | `sandboxes` | `network` | `models`;

/** The order the outward groups stand in, nearest-to-the-work first. */
const GROUP_ORDER: readonly GroupKey[] = [`services`, `accounts`, `machines`, `sandboxes`, `network`, `models`];

export type NodeKind = `folder` | `rest` | `role` | `secret` | `capability` | `model` | `port` | `outbox` | `session`;

export type NodeTone = `success` | `warning` | `danger` | `info` | `neutral`;

export interface MapNode {
    readonly id: string;
    readonly kind: NodeKind;
    readonly label: string;
    /** A second, quieter name: the tile a named connection came from, a model's account count. */
    readonly detail?: string | undefined;
    readonly logo?: string | undefined;
    readonly icon?: string | undefined;
    /** Its own health, in the board's words; absent where it has none worth a dot. */
    readonly state?: string | undefined;
    readonly tone: NodeTone;
    /** A browser window open on it right now. */
    readonly live?: boolean | undefined;
    /** The capability kind, for a connection; where its page is and which rule decides it. */
    readonly capabilityKind?: CapabilityKind;
    /** The record's own id (a role's, a connection's), for the link to the page that edits it. */
    readonly ref?: string;
    /** A model source's provider, whose own mark draws it. */
    readonly provider?: AgentProvider | undefined;
}

export interface MapGroup {
    readonly key: GroupKey;
    readonly nodes: readonly MapNode[];
}

/** The kinds of way in, in the order the map lists them. */
export const PRINCIPAL_KINDS = [`person`, `token`, `contact`] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export interface Principal {
    readonly id: string;
    readonly kind: PrincipalKind;
    /** An address for a person, a label for a token, a name for a contact. */
    readonly label: string;
    /** The tier a person's grant makes; `owner` for the owner. */
    readonly tier?: MemberTier;
    /** The signed-in reader. */
    readonly self?: boolean;
    readonly scope?: ControlScope;
    /** What a contact may do here (its grants); the role its tasks wear is among them. */
    readonly grants?: S2sGrants | undefined;
    /** `invited`: the grant stands and they have not signed in yet. `inert`: it holds nothing (expired, its minter gone,
     *  its role gone). */
    readonly status: `active` | `invited` | `inert`;
    /** Why an inert principal holds nothing. */
    readonly inert?: `expired` | `minter` | `role` | `invite` | undefined;
    /** Tasks a contact has handed over that wait for a yes here. */
    readonly waiting?: number | undefined;
    readonly reach: ReadonlyMap<string, ReachHow>;
}

export interface ReachMap {
    readonly principals: readonly Principal[];
    /** The workspace as access splits it: each folder some access names, then the rest. */
    readonly ground: readonly MapNode[];
    readonly roles: readonly MapNode[];
    readonly secrets: readonly MapNode[];
    readonly groups: readonly MapGroup[];
    /** Every node by id, inside the box and out. */
    readonly nodes: ReadonlyMap<string, MapNode>;
    /** Whether the roster of people could be read; below the owner it cannot, and the map says who it leaves out. */
    readonly rosterRead: boolean;
}

/** A connection as the capabilities board already words it (connectionRows.ts), with the kind the rules read. */
export interface ReachCapability {
    readonly id: string;
    readonly kind: CapabilityKind;
    readonly title: string;
    readonly tile?: string | undefined;
    readonly logo?: string | undefined;
    readonly icon: string;
    readonly state: string;
    readonly tone: NodeTone;
    /** For a site account, the identity whose browser it was born in (`config.identity`). */
    readonly identity?: string | undefined;
}

export interface ReachModelSource {
    readonly id: string;
    readonly provider?: AgentProvider | undefined;
    readonly label: string;
    readonly detail?: string | undefined;
    readonly logo?: string | undefined;
    readonly icon?: string | undefined;
    readonly tone: NodeTone;
}

export interface ReachInput {
    /** Every folder an access names (`foldersNamed`), workspace-relative. */
    readonly folders: readonly string[];
    readonly roles: readonly Role[];
    /** The access profiles, for what each card may reach: the ones whose `roles` list it. Undefined when the reader may not
     *  list them, where every card is drawn reaching whatever its accounts and its holder's access allow. */
    readonly profiles?: readonly AccessProfile[] | undefined;
    readonly capabilities: readonly ReachCapability[];
    /** Stored secrets the owner keeps or the sandbox made (not a connection's own, which ride its connection). */
    readonly secrets: readonly string[];
    readonly models: readonly ReachModelSource[];
    /** Undefined when the roster is not the reader's to read. */
    readonly roster?: { readonly owner?: string | undefined; readonly members: readonly Member[] } | undefined;
    /** Addresses whose invite has not been taken up yet, and those whose invite ran out. */
    readonly invited?: ReadonlySet<string>;
    readonly expired?: ReadonlySet<string>;
    readonly tokens?: readonly ControlTokenSummary[] | undefined;
    /** The other sandboxes that are contacts here, and the ids of those whose tasks wait for a yes, once per task. */
    readonly contacts?: readonly S2sContact[] | undefined;
    readonly waiting?: readonly string[];
    /** The signed-in reader: their address and tier, so they appear even when the roster is not theirs to read. */
    readonly self?: { readonly email: string; readonly tier: MemberTier } | undefined;
    /** Ids of signed-in capabilities with a browser window open now, and whether a signed-out one is open. */
    readonly liveAccounts?: ReadonlySet<string>;
    readonly anonymousBrowser?: boolean;
    /** Ports reachable from outside right now, and files in the public outbox. */
    readonly publicPorts?: readonly { readonly port: number; readonly title: string }[];
    readonly outboxFiles?: number;
    readonly now: number;
}

// Which outward group a connection stands in: its kind's row (policy/capability-kinds.ts). A kind this build does not
// know (a newer daemon's) has no row and stands with the services.
const groupOfKind = (kind: CapabilityKind): GroupKey => traitsOf(kind)?.group ?? `services`;

const REST_ID = `rest`;
export const folderId = (folder: string): string => `folder:${folder}`;
/** Whether a node id names the workspace's own ground: a folder some access names, or the rest of it. */
export const isGround = (id: string): boolean => id === REST_ID || id.startsWith(folderId(``));
export const roleId = (id: string): string => `role:${id}`;
export const capabilityId = (id: string): string => `cap:${id}`;
export const secretId = (name: string): string => `secret:${name}`;
export const contactId = (id: string): string => `contact:${id}`;

/** The folders these accesses name between them, which is all that divides the workspace's ground. */
export const foldersNamed = (accesses: readonly Pick<AccessProfile, `areas` | `edit`>[]): string[] =>
    [...new Set(accesses.flatMap(({ areas, edit }) => accessFence([...(areas ?? []), ...(edit === undefined || edit === `all` ? [] : edit)]) ?? []))].toSorted(
        (left, right) => left.localeCompare(right),
    );

// Whether a fence and a folder share any ground: one holds the other, either way round.
const overlaps = (fence: Fence, folder: string): boolean =>
    fence === undefined || fence.some((held) => pathInsideFolder(held, folder) || pathInsideFolder(folder, held));

// What a credential reach decides: only the kinds a member's reach can withhold; the rest hold nothing to withhold.
const decides = (kind: CapabilityKind): boolean => REACHABLE_CREDENTIAL_KINDS.includes(kind);

// What a card's reach is read from: the profiles listing it.
type CardAccess = Pick<ReachInput, `profiles`>;

/** The access profiles that hold a card: those whose `roles` list it. */
const heldBy = (input: CardAccess, role: Role): AccessProfile[] =>
    (input.profiles ?? []).filter((profile) => profile.roles?.includes(role.id) === true);

/** Whether a card's turns may run commands: no profile holding it takes the shell away. */
const roleShell = (input: CardAccess, role: Role): boolean => heldBy(input, role).every((profile) => profile.tools?.shell !== false);

/** The folders a card's access fences it to, its profiles' own held together; undefined is the whole workspace. */
export const roleFence = (input: CardAccess, role: Role): Fence =>
    heldBy(input, role).reduce<Fence>((fence, profile) => fenceIntersection(fence, accessFence(profile.areas)), undefined);

// Whether one profile holding a card lets it act through a connection: its credentials, and the shelf that decides one
// (the sandbox shelf, for the owner's account), as the daemon caps them.
const profileAllows = (profile: AccessProfile, capability: Pick<ReachCapability, `id` | `kind`>): boolean => {
    const credited = profile.credentials === undefined || !decides(capability.kind) || profile.credentials.capabilities.includes(capability.id);
    return credited && (capability.kind !== `fleet` || profile.tools?.sandbox !== false);
};

/** Whether a role lets a turn act through this connection: the accounts it speaks through (the daemon's own rule,
 *  shared through the contract), then every access profile listing it. */
export const roleAllows = (input: CardAccess, role: Role, capability: Pick<ReachCapability, `id` | `kind`>): boolean =>
    roleAllowsCapability(capability, role.capabilities) && heldBy(input, role).every((profile) => profileAllows(profile, capability));

/** The stored secrets a card's turns may spend: through the shell, and only those every profile holding it lists. */
export const roleSecrets = (input: CardAccess, role: Role, secrets: readonly string[]): string[] => {
    if (!roleShell(input, role)) {
        return [];
    }
    const held = heldBy(input, role);
    return secrets.filter((name) => held.every((profile) => profile.credentials === undefined || profile.credentials.secrets.includes(name)));
};

interface Credentials {
    readonly capabilities: ReadonlySet<string>;
    readonly secrets: ReadonlySet<string>;
}

// Builds one principal's reach from the parts every kind of principal is made of: where it works, which roles it may
// wear, whether it runs turns at all, and how it reaches what the turns spend.
interface ReachParts {
    /** Folders it changes by hand, and folders it reads (undefined: the whole workspace). */
    readonly edit: Fence | `none`;
    readonly see: Fence | `none`;
    readonly roles: readonly Role[];
    /** `direct`: its turns act through anything its credentials allow. `roles`: only what those roles allow.
     *  `none`: it starts no turn. */
    readonly turns: `direct` | `roles` | `none`;
    /** `through` marks everything outward as reached only inside something narrower (a role, one conversation). */
    readonly how: `use` | `through`;
    /** Undefined: every credential. */
    readonly credentials?: Credentials | undefined;
    /** A turn nobody watches with no role named holds no signed-in account. */
    readonly accountsDenied?: boolean;
}

/** The ground a fence reaches: the folders it shares any of, and the rest of the workspace only where nothing fences it. */
export const groundOf = (folders: readonly string[], fence: Fence): string[] => [
    ...folders.filter((folder) => overlaps(fence, folder)).map(folderId),
    ...(fence === undefined ? [REST_ID] : []),
];

// The ground a fence reaches, at one strength; the stronger answer wins, since editing a folder is also seeing it.
const markGround = (reach: Map<string, ReachHow>, folders: readonly string[], fence: Fence | `none`, how: `see` | `edit`): void => {
    if (fence === `none`) {
        return;
    }
    for (const id of groundOf(folders, fence)) {
        if (reach.get(id) !== `edit`) {
            reach.set(id, how);
        }
    }
};

// Whether a principal's turns may act through one connection: its credentials first, then a watcher-less turn's missing
// accounts, then (for one who acts only as a role) whether any role it may wear allows it.
const turnsReach = (input: CardAccess, parts: ReachParts, capability: ReachCapability): boolean => {
    const credited = parts.credentials === undefined || !decides(capability.kind) || parts.credentials.capabilities.has(capability.id);
    const signedIn = parts.accountsDenied !== true || !isSignedInAccount(capability.kind);
    const worn = parts.turns !== `roles` || parts.roles.some((role) => roleAllows(input, role, capability));
    return credited && signedIn && worn;
};

const build = (input: ReachInput, parts: ReachParts): Map<string, ReachHow> => {
    const reach = new Map<string, ReachHow>();
    markGround(reach, input.folders, parts.see, `see`);
    markGround(reach, input.folders, parts.edit, `edit`);
    if (parts.turns === `none`) {
        return reach;
    }
    const outward = [
        ...input.capabilities.filter((capability) => turnsReach(input, parts, capability)).map((capability) => capabilityId(capability.id)),
        ...input.secrets.filter((name) => parts.credentials === undefined || parts.credentials.secrets.has(name)).map(secretId),
        ...input.models.map((model) => model.id),
        // What its turns can put in front of the internet: anyone who runs turns can publish.
        ...networkIds(input),
    ];
    for (const role of parts.roles) {
        reach.set(roleId(role.id), `use`);
    }
    for (const id of outward) {
        reach.set(id, parts.how);
    }
    return reach;
};

const networkIds = (input: ReachInput): string[] => [
    ...(input.publicPorts ?? []).map((port) => `port:${port.port}`),
    ...((input.outboxFiles ?? 0) > 0 ? [`outbox`] : []),
];

const EVERYTHING: Omit<ReachParts, `roles`> = { edit: undefined, see: undefined, turns: `direct`, how: `use` };

const lower = (email: string): string => email.toLowerCase();

const personReach = (input: ReachInput, member: Member): Map<string, ReachHow> => {
    const access = memberAccess(member);
    if (access.manage) {
        return build(input, { ...EVERYTHING, roles: input.roles });
    }
    const see = accessFence(access.see);
    const edit = access.edit === `none` ? `none` : access.edit === `all` ? see : accessFence(access.edit);
    const credentials =
        member.credentials === undefined
            ? undefined
            : { capabilities: new Set(member.credentials.capabilities), secrets: new Set(member.credentials.secrets) };
    return build(input, {
        see,
        edit,
        roles: input.roles.filter((card) => fenceHoldsRole(see, card)),
        turns: access.agents === `off` ? `none` : access.agents === `chat` ? `roles` : `direct`,
        // Somebody who only chats acts through whichever card they talk to.
        how: access.agents === `chat` ? `through` : `use`,
        credentials,
    });
};

// A control token carries no identity, so no fence and no credential limit: its scope is the whole of what narrows it.
const tokenReach = (input: ReachInput, scope: ControlScope): Map<string, ReachHow> => {
    switch (scope) {
        case `read`:
            return build(input, { ...EVERYTHING, edit: `none`, turns: `none`, roles: [] });
        // One conversation: whatever that conversation reaches, and nothing beside it.
        case `editor`:
            return build(input, { ...EVERYTHING, edit: `none`, how: `through`, roles: input.roles });
        case `drive`:
        case `land`:
            return build(input, { ...EVERYTHING, edit: `none`, roles: input.roles });
    }
};

// The turns a contact's tasks start: as the role its grant names, inside the folders that role is fenced to.
const taskReach = (input: ReachInput, { actsAs }: S2sTaskGrant): Map<string, ReachHow> => {
    // Unpinned: the full toolbox, the whole workspace, and no signed-in account, since nobody here is watching.
    if (actsAs === undefined) {
        return build(input, { ...EVERYTHING, edit: `none`, roles: [], accountsDenied: true });
    }
    const role = input.roles.find((card) => card.id === actsAs);
    return role === undefined ? new Map() : build(input, { see: roleFence(input, role), edit: `none`, roles: [role], turns: `roles`, how: `through` });
};

// What a contact's grants open here: its tasks' turns, the folders it reads or changes by call, and, when it may operate
// the sandbox, all of it, as the owner's own terminal does. Messages, reports and records reach nothing the map draws.
const contactReach = (input: ReachInput, { task, files, operate }: S2sGrants): Map<string, ReachHow> => {
    const reach = task === undefined ? new Map<string, ReachHow>() : taskReach(input, task);
    markGround(reach, input.folders, files === undefined ? `none` : files.folders, files?.write === true ? `edit` : `see`);
    markGround(reach, input.folders, operate ? undefined : `none`, `edit`);
    return reach;
};

const tokenInert = (input: ReachInput, token: ControlTokenSummary): `expired` | `minter` | undefined => {
    if (token.expiresAt !== undefined && token.expiresAt <= input.now) {
        return `expired`;
    }
    // A token works only while whoever minted it still holds the operating tier (control-tokens.ts `minterBound`); the
    // roster says so only to the reader allowed to read it.
    const minter = token.createdBy === undefined ? undefined : lower(token.createdBy);
    // A roster that does not name its owner cannot say whether the minter still manages: say nothing rather than guess.
    const owner = input.roster?.owner ?? (input.self?.tier === `owner` ? input.self.email : undefined);
    if (minter === undefined || input.roster === undefined || owner === undefined || lower(owner) === minter) {
        return undefined;
    }
    return input.roster.members.some((member) => lower(member.email) === minter && memberAccess(member).manage) ? undefined : `minter`;
};

// The reader first, then the owner, then by how much they may do.
const TIER_RANK = { owner: 0, maintainer: 1, writer: 2, collaborator: 3, guest: 4, viewer: 5 } as const satisfies Record<MemberTier, number>;

const memberRow = (input: ReachInput, member: Member, selfEmail: string | undefined): Principal => {
    const address = lower(member.email);
    const expired = input.expired?.has(address) === true;
    const invited = input.invited?.has(address) === true;
    return {
        id: `person:${address}`,
        kind: `person`,
        label: member.email,
        tier: memberAccess(member).manage ? `maintainer` : member.tier,
        self: address === selfEmail,
        status: expired ? `inert` : invited ? `invited` : `active`,
        inert: expired ? `invite` : undefined,
        reach: personReach(input, member),
    };
};

// Below the owner the roster is not the reader's: they still stand on the map as themselves, at their own tier.
const selfRow = (input: ReachInput, self: { readonly email: string; readonly tier: MemberTier }): Principal => ({
    id: `person:${lower(self.email)}`,
    kind: `person`,
    label: self.email,
    tier: self.tier,
    self: true,
    status: `active`,
    reach: self.tier === `maintainer` ? build(input, { ...EVERYTHING, roles: input.roles }) : new Map(),
});

const people = (input: ReachInput): Principal[] => {
    const selfEmail = input.self === undefined ? undefined : lower(input.self.email);
    const owner = input.roster?.owner ?? (input.self?.tier === `owner` ? input.self.email : undefined);
    const rows: Principal[] = [];
    if (owner !== undefined) {
        const reach = build(input, { ...EVERYTHING, roles: input.roles });
        rows.push({ id: `person:${lower(owner)}`, kind: `person`, label: owner, tier: `owner`, self: lower(owner) === selfEmail, status: `active`, reach });
    }
    for (const member of input.roster?.members ?? []) {
        if (!rows.some((row) => row.id === `person:${lower(member.email)}`)) {
            rows.push(memberRow(input, member, selfEmail));
        }
    }
    if (input.roster === undefined && input.self !== undefined && input.self.tier !== `owner`) {
        rows.push(selfRow(input, input.self));
    }
    return rows.toSorted(
        (left, right) =>
            Number(right.self === true) - Number(left.self === true) ||
            TIER_RANK[left.tier ?? `viewer`] - TIER_RANK[right.tier ?? `viewer`] ||
            left.label.localeCompare(right.label),
    );
};

const SCOPE_RANK = { land: 0, drive: 1, editor: 2, read: 3 } as const satisfies Record<ControlScope, number>;

const tokens = (input: ReachInput): Principal[] =>
    (input.tokens ?? [])
        .toSorted((left, right) => SCOPE_RANK[left.scope] - SCOPE_RANK[right.scope] || left.label.localeCompare(right.label))
        .map((token) => {
            const inert = tokenInert(input, token);
            return {
                id: `token:${token.id}`,
                kind: `token` as const,
                label: token.label,
                scope: token.scope,
                status: inert === undefined ? (`active` as const) : (`inert` as const),
                inert,
                reach: inert === undefined ? tokenReach(input, token.scope) : new Map<string, ReachHow>(),
            };
        });

// The sandboxes that may do something here: accepted contacts that speak as themselves, a person's own route being that
// person's reach, drawn on their row. One that only exchanges messages gets in nowhere, so it is not on the map.
const contacts = (input: ReachInput): Principal[] =>
    (input.contacts ?? [])
        .filter(({ state, scope, grants }) => state === `accepted` && scope.kind === `sandbox` && (grants.task !== undefined || grants.files !== undefined || grants.records || grants.operate))
        .toSorted((left, right) => left.name.localeCompare(right.name))
        .map(({ id, name, grants }) => {
            const actsAs = grants.task?.actsAs;
            const lost = actsAs !== undefined && !input.roles.some((card) => card.id === actsAs);
            const waiting = (input.waiting ?? []).filter((contact) => contact === id).length;
            const reach = contactReach(input, grants);
            // Its tasks are refused once their role is gone; whatever else it was granted still stands.
            const inert = lost && reach.size === 0;
            return {
                id: contactId(id),
                kind: `contact` as const,
                label: name,
                grants,
                status: inert ? (`inert` as const) : (`active` as const),
                inert: inert ? (`role` as const) : undefined,
                waiting: waiting > 0 ? waiting : undefined,
                reach,
            };
        });

const groundNodes = (input: ReachInput): MapNode[] => [
    ...input.folders.map((folder) => ({ id: folderId(folder), kind: `folder` as const, label: folder, icon: `folder`, tone: `neutral` as const })),
    // Whatever no access names, or the whole workspace where none names a folder: only the unfenced reach it.
    { id: REST_ID, kind: `rest` as const, label: REST_ID, icon: `folder-open`, tone: `neutral` as const },
];

const roleNodes = (input: ReachInput): MapNode[] =>
    input.roles.map((role) => ({
        id: roleId(role.id),
        kind: `role` as const,
        label: role.label ?? role.id,
        detail: role.brief,
        tone: `neutral` as const,
        ref: role.id,
    }));

const capabilityNode = (capability: ReachCapability, live: boolean): MapNode => ({
    id: capabilityId(capability.id),
    kind: `capability`,
    label: capability.title,
    detail: capability.tile,
    logo: capability.logo,
    icon: capability.icon,
    state: capability.state,
    tone: capability.tone,
    live,
    capabilityKind: capability.kind,
    ref: capability.id,
});

// Healthy first would bury what needs a look under what does not: trouble rises within its group.
const TONE_RANK = { danger: 0, warning: 1, info: 2, neutral: 3, success: 4 } as const satisfies Record<NodeTone, number>;

const outward = (input: ReachInput): MapGroup[] => {
    const byGroup = new Map<GroupKey, MapNode[]>(GROUP_ORDER.map((key) => [key, []]));
    for (const capability of input.capabilities) {
        byGroup.get(groupOfKind(capability.kind))?.push(capabilityNode(capability, input.liveAccounts?.has(capability.id) === true));
    }
    for (const nodes of byGroup.values()) {
        nodes.sort((left, right) => TONE_RANK[left.tone] - TONE_RANK[right.tone] || left.label.localeCompare(right.label));
    }
    if (input.anonymousBrowser === true) {
        byGroup.get(`accounts`)?.push({ id: `session:anonymous`, kind: `session`, label: `session:anonymous`, icon: `globe`, tone: `neutral`, live: true });
    }
    byGroup.get(`network`)?.push(
        ...(input.publicPorts ?? []).map((port) => ({
            id: `port:${port.port}`,
            kind: `port` as const,
            label: String(port.port),
            detail: port.title,
            icon: `broadcast-tower`,
            tone: `warning` as const,
        })),
        ...((input.outboxFiles ?? 0) > 0
            ? [{ id: `outbox`, kind: `outbox` as const, label: `outbox`, detail: String(input.outboxFiles), icon: `share`, tone: `warning` as const }]
            : []),
    );
    byGroup.get(`models`)?.push(...input.models.map((model) => ({ ...model, kind: `model` as const })));
    return GROUP_ORDER.map((key) => ({ key, nodes: byGroup.get(key) ?? [] })).filter((group) => group.nodes.length > 0);
};

export const buildReachMap = (input: ReachInput): ReachMap => {
    const ground = groundNodes(input);
    const roles = roleNodes(input);
    const secrets: MapNode[] = input.secrets.map((name) => ({ id: secretId(name), kind: `secret`, label: name, icon: `key`, tone: `neutral` }));
    const groups = outward(input);
    const nodes = new Map<string, MapNode>([...ground, ...roles, ...secrets, ...groups.flatMap((group) => group.nodes)].map((node) => [node.id, node]));
    return {
        principals: [...people(input), ...tokens(input), ...contacts(input)],
        ground,
        roles,
        secrets,
        groups,
        nodes,
        rosterRead: input.roster !== undefined,
    };
};
