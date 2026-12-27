import type { ControlTokenSummary } from "@intentic/sandbox-contract/policy/control-scopes";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Member } from "@intentic/sandbox-contract/schemas/members";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type S2sContact, S2sGrantsSchema, type S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import { isIconName } from "@intentic/ui/icons";
import { lightingOf, relationsOf } from "./reachLighting";
import { buildReachMap, foldersNamed, type Principal, type ReachCapability, type ReachInput } from "./reachModel";

// The workspace the cases share: two folders, three roles homed in each and at the root, the access profiles holding two
// of them, and a connection of each kind a rule decides differently. Every case asks the map what the daemon would let
// one principal do.

const NOW = 1_800_000_000_000;

const roles: Role[] = [
    { id: `maya`, label: `Maya`, capabilities: [`gmail-support`], workspace: { startIn: `web/support` } },
    { id: `owen`, label: `Owen`, capabilities: [`x-brand`], workspace: { startIn: `web/site` } },
    { id: `priya`, label: `Priya`, capabilities: [] },
];

// Maya is fenced to the support desk; Owen may spend GitHub and no other connector (accounts stay his).
const profiles: AccessProfile[] = [
    { id: `support-only`, areas: [`web/support/`], roles: [`maya`] },
    {
        id: `github-only`,
        credentials: { capabilities: [`github`, `x-brand`, `gmail-support`, `support-id`], secrets: [`SENTRY_DSN`, `STRIPE_KEY`] },
        roles: [`owen`],
    },
];

const capability = (id: string, kind: ReachCapability[`kind`], extra: Partial<ReachCapability> = {}): ReachCapability => ({
    id,
    kind,
    title: id,
    icon: `bolt`,
    state: `Connected`,
    tone: `success`,
    ...extra,
});

const capabilities: ReachCapability[] = [
    capability(`github`, `cli`),
    capability(`postgres`, `cli`, { tone: `danger`, state: `Error` }),
    capability(`gmail-support`, `browser`, { identity: `support-id` }),
    capability(`x-brand`, `browser`),
    capability(`support-id`, `identity`),
    capability(`docker`, `docker`),
];

const member = (row: Member): Member => row;

const input = (over: Partial<ReachInput> = {}): ReachInput => ({
    folders: [`web/site`, `web/support`],
    roles,
    profiles,
    capabilities,
    secrets: [`SENTRY_DSN`, `STRIPE_KEY`],
    models: [{ id: `model:claude`, label: `Claude`, tone: `success` }],
    roster: {
        owner: `ada@acme.dev`,
        members: [
            member({ email: `jo@acme.dev`, tier: `collaborator`, credentials: { capabilities: [`github`], secrets: [`SENTRY_DSN`] } }),
            member({ email: `sam@acme.dev`, tier: `guest`, areas: [`web/support/`] }),
            member({ email: `rin@acme.dev`, tier: `viewer` }),
            member({ email: `wes@acme.dev`, tier: `writer`, areas: [`web/site/`, `web/support/`], edit: [`web/site/`] }),
            member({ email: `max@acme.dev`, tier: `maintainer` }),
        ],
    },
    self: { email: `ada@acme.dev`, tier: `owner` },
    now: NOW,
    ...over,
});

const principal = (map: ReturnType<typeof buildReachMap>, id: string): Principal => {
    const found = map.principals.find((entry) => entry.id === id);
    if (found === undefined) {
        throw new Error(`no principal ${id}`);
    }
    return found;
};

const reached = (who: Principal): Record<string, string> =>
    Object.fromEntries([...who.reach].toSorted(([left], [right]) => left.localeCompare(right)));

it(`gives public ports and shared files distinct, drawable marks`, () => {
    const { nodes } = buildReachMap(input({ publicPorts: [{ port: 3000, title: `Preview` }], outboxFiles: 1 }));
    const icons = [nodes.get(`port:3000`)?.icon, nodes.get(`outbox`)?.icon];
    expect(icons.every((name) => name !== undefined && isIconName(name))).toBe(true);
    expect(new Set(icons).size).toBe(2);
});

it(`splits the workspace by the folders accesses name, each once, and by nothing where they name none`, () => {
    expect(foldersNamed([{ areas: [`web/support/`, `docs/`] }, { areas: [`docs/`], edit: [`docs/drafts/`] }, { edit: `all` }, {}])).toEqual([`docs`, `docs/drafts`, `web/support`]);
    expect(buildReachMap(input({ folders: [] })).ground.map((node) => node.id)).toEqual([`rest`]);
});

describe(`people`, () => {
    it(`puts the reader first and the owner's reach is everything, editing every folder`, () => {
        const map = buildReachMap(input());
        expect(map.principals.map((entry) => entry.id).slice(0, 2)).toEqual([`person:ada@acme.dev`, `person:max@acme.dev`]);
        const owner = principal(map, `person:ada@acme.dev`);
        expect(owner.self).toBe(true);
        expect(owner.reach.get(`folder:web/support`)).toBe(`edit`);
        expect(owner.reach.get(`rest`)).toBe(`edit`);
        expect(owner.reach.get(`cap:x-brand`)).toBe(`use`);
        expect(owner.reach.get(`role:priya`)).toBe(`use`);
    });

    // Credential reach withholds only the kinds it decides: a connector off the list is out, docker never was a credential.
    it(`holds a collaborator to the credentials on their row, whole workspace seen and nothing edited`, () => {
        const jo = principal(buildReachMap(input()), `person:jo@acme.dev`);
        expect(reached(jo)).toEqual({
            "folder:web/site": `see`,
            "folder:web/support": `see`,
            "cap:docker": `use`,
            "cap:github": `use`,
            "model:claude": `use`,
            "role:maya": `use`,
            "role:owen": `use`,
            "role:priya": `use`,
            rest: `see`,
            "secret:SENTRY_DSN": `use`,
        });
    });

    // A guest talks to the cards its folders hold and reaches only what those cards act through.
    it(`gives a guest only its folder, the role living there, and what that role carries`, () => {
        const sam = principal(buildReachMap(input()), `person:sam@acme.dev`);
        expect(reached(sam)).toEqual({
            "folder:web/support": `see`,
            "cap:docker": `through`,
            "cap:github": `through`,
            "cap:gmail-support": `through`,
            "cap:postgres": `through`,
            "model:claude": `through`,
            "role:maya": `use`,
            "secret:SENTRY_DSN": `through`,
            "secret:STRIPE_KEY": `through`,
        });
    });

    it(`lets a viewer see the workspace and reach nothing an agent would spend`, () => {
        const rin = principal(buildReachMap(input()), `person:rin@acme.dev`);
        expect(reached(rin)).toEqual({ "folder:web/site": `see`, "folder:web/support": `see`, rest: `see` });
    });

    it(`tells where a writer edits from where they only look`, () => {
        const wes = principal(buildReachMap(input()), `person:wes@acme.dev`);
        expect(wes.reach.get(`folder:web/site`)).toBe(`edit`);
        expect(wes.reach.get(`folder:web/support`)).toBe(`see`);
        expect(wes.reach.has(`rest`)).toBe(false);
        // Owen lives in the site, Maya in support; Priya lives at the root, which only the unfenced hold.
        expect(wes.reach.has(`role:owen`)).toBe(true);
        expect(wes.reach.has(`role:priya`)).toBe(false);
    });

    // Below the owner the roster is unreadable, and the reader still stands on the map as themselves.
    it(`draws a maintainer who cannot read the roster as themselves alone`, () => {
        const map = buildReachMap(input({ roster: undefined, self: { email: `max@acme.dev`, tier: `maintainer` } }));
        expect(map.rosterRead).toBe(false);
        expect(map.principals.filter((entry) => entry.kind === `person`).map((entry) => entry.label)).toEqual([`max@acme.dev`]);
        expect(principal(map, `person:max@acme.dev`).reach.get(`cap:postgres`)).toBe(`use`);
    });
});

describe(`control tokens`, () => {
    const token = (over: Partial<ControlTokenSummary>): ControlTokenSummary => ({ id: `t`, label: `ci`, scope: `drive`, createdAt: 0, ...over });

    it(`reaches by its rung: read sees, drive acts, editor acts inside its one conversation`, () => {
        const map = buildReachMap(
            input({ tokens: [token({ id: `r`, scope: `read` }), token({ id: `d`, scope: `drive` }), token({ id: `e`, scope: `editor` })] }),
        );
        expect(reached(principal(map, `token:r`))).toEqual({ "folder:web/site": `see`, "folder:web/support": `see`, rest: `see` });
        expect(principal(map, `token:d`).reach.get(`cap:x-brand`)).toBe(`use`);
        expect(principal(map, `token:d`).reach.get(`folder:web/site`)).toBe(`see`);
        expect(principal(map, `token:e`).reach.get(`cap:github`)).toBe(`through`);
        // The strongest rung first.
        expect(map.principals.filter((entry) => entry.kind === `token`).map((entry) => entry.scope)).toEqual([`drive`, `editor`, `read`]);
    });

    it(`holds nothing once it expired or its minter lost the operating tier`, () => {
        const map = buildReachMap(
            input({
                tokens: [
                    token({ id: `old`, expiresAt: NOW - 1 }),
                    token({ id: `orphan`, createdBy: `jo@acme.dev` }),
                    token({ id: `kept`, createdBy: `max@acme.dev` }),
                ],
            }),
        );
        expect(principal(map, `token:old`).status).toBe(`inert`);
        expect(principal(map, `token:old`).reach.size).toBe(0);
        expect(principal(map, `token:orphan`).status).toBe(`inert`);
        expect(principal(map, `token:orphan`).inert).toBe(`minter`);
        expect(principal(map, `token:kept`).status).toBe(`active`);
    });
});

describe(`contacts`, () => {
    const contact = (id: string, grants: S2sGrantsInput, extra: Partial<S2sContact> = {}): S2sContact => ({
        id,
        address: `${id}.intentic.app`,
        name: id,
        host: `${id}.intentic.app`,
        domains: [],
        fingerprint: `isk1:${`a`.repeat(52)}`,
        scope: { kind: `sandbox` },
        state: `accepted`,
        grants: S2sGrantsSchema.parse(grants),
        holdsWake: false,
        notices: [],
        origin: `paired`,
        createdAt: 0,
        updatedAt: 0,
        ...extra,
    });
    const TASKS = { approve: false, turnsPerHour: 20 };

    it(`works as its role, inside that role's folders, and counts its tasks waiting for a yes`, () => {
        const map = buildReachMap(input({ contacts: [contact(`ops`, { task: { ...TASKS, actsAs: `maya` } })], waiting: [`ops`, `other`, `ops`] }));
        expect(principal(map, `contact:ops`).waiting).toBe(2);
        expect(reached(principal(map, `contact:ops`))).toEqual({
            "folder:web/support": `see`,
            "cap:docker": `through`,
            "cap:github": `through`,
            "cap:gmail-support": `through`,
            "cap:postgres": `through`,
            "model:claude": `through`,
            "role:maya": `use`,
            "secret:SENTRY_DSN": `through`,
            "secret:STRIPE_KEY": `through`,
        });
    });

    // Nobody is watching a contact's task: with no role named it holds no signed-in account, and everything else.
    it(`holds no signed-in account when it names no role, and nothing when its role is gone`, () => {
        const map = buildReachMap(input({ contacts: [contact(`open`, { task: TASKS }), contact(`lost`, { task: { ...TASKS, actsAs: `gone` } })] }));
        const open = principal(map, `contact:open`);
        expect(open.reach.has(`cap:gmail-support`)).toBe(false);
        expect(open.reach.has(`cap:support-id`)).toBe(false);
        expect(open.reach.get(`cap:github`)).toBe(`use`);
        expect(open.reach.get(`rest`)).toBe(`see`);
        expect(principal(map, `contact:lost`).inert).toBe(`role`);
        expect(principal(map, `contact:lost`).reach.size).toBe(0);
    });

    // Neither starts a turn, so neither reaches a connection: the folders shared are the whole of one, the sandbox the other's.
    it(`reaches the folders shared with it, and every folder when it may operate the sandbox`, () => {
        const files = contact(`docs`, { files: { folders: [`web/support`], write: false } });
        const operator = contact(`laptop`, { operate: true });
        const map = buildReachMap(input({ contacts: [files, operator] }));
        expect(reached(principal(map, `contact:docs`))).toEqual({ "folder:web/support": `see` });
        expect(reached(principal(map, `contact:laptop`))).toEqual({ "folder:web/site": `edit`, "folder:web/support": `edit`, rest: `edit` });
    });

    it(`leaves out one that only exchanges messages, one not accepted, and a person's own route`, () => {
        const asked = contact(`asked`, { operate: true }, { state: `pending-in` });
        const route = contact(`mine`, { task: TASKS }, { scope: { kind: `person`, person: `jo@acme.dev` } });
        const map = buildReachMap(input({ contacts: [contact(`chatty`, { message: true, wake: true }), asked, route] }));
        expect(map.principals.filter((entry) => entry.kind === `contact`)).toEqual([]);
    });
});

describe(`the drawing`, () => {
    it(`threads a role to the accounts it carries, and lights where it works`, () => {
        const { lit, threads } = relationsOf(input(), `role:maya`);
        expect(threads).toEqual([`cap:gmail-support`]);
        expect(lit.has(`folder:web/support`)).toBe(true);
        expect(lit.has(`folder:web/site`)).toBe(false);
        // Owen carries only the connectors the profile holding him lists.
        expect(relationsOf(input(), `role:owen`).lit.has(`cap:postgres`)).toBe(false);
        // A profile that takes his commands away takes the stored secrets with them, and one fencing him lights only there.
        const shut = input({ profiles: [{ id: `quiet`, tools: { shell: false }, areas: [`web/site/`], roles: [`owen`] }] });
        const quiet = relationsOf(shut, `role:owen`).lit;
        expect(quiet.has(`secret:SENTRY_DSN`)).toBe(false);
        expect([quiet.has(`folder:web/site`), quiet.has(`folder:web/support`), quiet.has(`rest`)]).toEqual([true, false, false]);
    });

    it(`lights a principal's reach, or a node's holders and ties`, () => {
        const map = buildReachMap(input());
        const sam = lightingOf(map, input(), { kind: `principal`, id: `person:sam@acme.dev` });
        expect(sam.principals.get(`person:sam@acme.dev`)).toBe(`self`);
        expect(sam.nodes.get(`role:maya`)).toBe(`use`);
        expect(sam.nodes.has(`cap:x-brand`)).toBe(false);
        const maya = lightingOf(map, input(), { kind: `node`, id: `role:maya` });
        expect(maya.nodes.get(`role:maya`)).toBe(`self`);
        expect(maya.nodes.get(`cap:gmail-support`)).toBe(`related`);
        expect(maya.principals.get(`person:sam@acme.dev`)).toBe(`use`);
        expect(maya.principals.has(`person:rin@acme.dev`)).toBe(false);
        expect(maya.threads).toEqual([`cap:gmail-support`]);
    });
});
