import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { createPrincipalChain } from "../../../../access/principal-chain.js";
import type { Member } from "../../../../auth/auth.js";
import type { Service } from "@intentic/sandbox-contract/schemas/services";
import { type JailAccess, type JailAccessDeps, jailAccessOf, stillCovers } from "./jail-access.js";

// Whether a conversation may still reach what the jail its command runs in was given: anything less ends the jail, and
// anything that cannot be told reads as less.

const OWNER = "ada@example.com";
const GUEST = "bob@example.com";

interface Held {
    readonly roster?: readonly Member[];
    readonly people?: readonly string[];
    readonly services?: readonly string[];
    readonly known?: readonly Service[];
    readonly unreadable?: boolean;
}
const depsOf = ({ roster = [], people = [GUEST], services = [], known = [], unreadable = false }: Held): JailAccessDeps => {
    const list = async (): Promise<Member[]> => {
        if (unreadable) {
            throw new Error("the roster is torn");
        }
        return [...roster];
    };
    const entry = () => ({ identity: { people, services }, social: {} });
    const ownerEmail = async () => OWNER;
    return { members: { list }, ownerEmail, agents: { entry }, principalChain: createPrincipalChain({ members: { list }, ownerEmail, entry, services: { list: async () => known } }) };
};
const accessOf = async (held: Held): Promise<JailAccess | undefined> => jailAccessOf(depsOf(held), "conv-1");
const guest = (over: Partial<Member> = {}): Held => ({ roster: [{ email: GUEST, tier: "collaborator", agents: "run", ...over }] });
const survives = async (before: Held, now: Held): Promise<boolean> => stillCovers(await accessOf(now), (await accessOf(before)) ?? []);

test("the owner's conversation is held to nothing, and so is a person's with Full access", async () => {
    expect(await accessOf({ people: [OWNER] })).toEqual([]);
    expect(await accessOf(guest({ tier: "maintainer" }))).toEqual([{ credentials: "all", aiAccounts: "all" }]);
});

test("the same access, and any more of it, keeps the jail", async () => {
    const some = guest({ areas: ["site/"], credentials: { capabilities: ["github"], secrets: ["K"] }, aiAccounts: ["claude:work"] });
    expect(await survives(some, some)).toBe(true);
    expect(await survives(some, guest({ areas: ["site/", "docs/"], credentials: { capabilities: ["github", "npm"], secrets: ["K"] }, aiAccounts: ["claude:work", "codex"] }))).toBe(true);
    expect(await survives(guest({ areas: ["site/docs/"] }), guest({ areas: ["site/"], edit: ["site/"], manages: ["people"] }))).toBe(true);
    expect(await survives(some, guest())).toBe(true);
    expect(await survives(some, guest({ tier: "maintainer" }))).toBe(true);
});

test.each<[string, Held, Held]>([
    ["the person is off the roster", guest(), { roster: [] }],
    ["Full access taken back", guest({ tier: "maintainer" }), guest()],
    ["a folder less", guest({ areas: ["site/", "docs/"] }), guest({ areas: ["site/"] })],
    ["a folder inside the one they had", guest({ areas: ["site/"] }), guest({ areas: ["site/docs/"] })],
    ["the whole workspace no more", guest(), guest({ areas: ["site/"] })],
    ["fewer folders to change files in", guest({ edit: ["site/", "docs/"] }), guest({ edit: ["site/"] })],
    ["a part of the sandbox less to run", guest({ manages: ["people"] }), guest()],
    ["a connection less", guest(), guest({ credentials: { capabilities: ["github"], secrets: [] } })],
    ["a secret less", guest({ credentials: { capabilities: [], secrets: ["K", "L"] } }), guest({ credentials: { capabilities: [], secrets: ["K"] } })],
    ["an AI account less", guest({ aiAccounts: ["claude", "codex"] }), guest({ aiAccounts: ["claude"] })],
    ["a tool shelf switched off", guest(), guest({ tools: { shell: false } })],
    ["no agents of their own any more", guest(), guest({ tier: "viewer", agents: "off" })],
    ["somebody else, held to less, has joined it", { people: [OWNER] }, { people: [OWNER, GUEST], ...guest({ areas: ["site/"] }) }],
    ["the service it runs as is gone", { people: [], services: ["bot"], known: [{ id: "bot", steward: OWNER }] }, { people: [], services: ["bot"] }],
    ["the roster cannot be read", guest(), { ...guest(), unreadable: true }],
])("less than before ends it: %s", async (_why, before, now) => {
    expect(await survives(before, before)).toBe(true);
    expect(await survives(before, now)).toBe(false);
});

test("an access that could not be read as the jail was made is no answer at all, so its jobs are not kept by it", async () => {
    expect(await accessOf({ ...guest(), unreadable: true })).toBeUndefined();
});

test("a ceiling of tools covers another only where every shelf it closes was closed", () => {
    const held = (tools: ToolCeiling | undefined): JailAccess => [{ credentials: "all", aiAccounts: "all", ...(tools === undefined ? {} : { tools }) }];
    const covers = (now: ToolCeiling | undefined, before: ToolCeiling | undefined): boolean => stillCovers(held(now), held(before));
    expect(covers({ files: "read" }, undefined)).toBe(false);
    expect(covers({ files: "read" }, { files: "read", shell: false })).toBe(true);
    expect(covers({ shell: false }, { files: "read" })).toBe(false);
    expect(covers({ extensions: ["a"] }, { extensions: ["a", "b"] })).toBe(false);
    expect(covers({ extensions: ["a", "b"] }, { extensions: ["a"] })).toBe(true);
    expect(covers(undefined, { shell: false })).toBe(true);
});
