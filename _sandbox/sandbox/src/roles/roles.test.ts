import { type Capability, deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE, type Role } from "@intentic/sandbox-contract/schemas/roles";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import {
    capRole,
    roleCapabilities,
    roleCliEnv,
    roleDisallowedTools,
    roleFence,
    roleNote,
    rolePrompt,
    roleWithheldAccounts,
    turnRole,
    unattendedAccountsNote,
} from "./roles.js";

const browser = (id: string): Capability => ({ id, kind: "browser", config: { platform: "reddit" } });
const connector = (id: string): Capability => ({ id, kind: "cli", config: { provider: id } });

const ACCOUNTS: Capability[] = [
    browser("reddit-work"),
    browser("reddit-personal"),
    // The owner's own browser holds every session they have, and an identity's every account born from it. 2026-10-25: an
    // X-only role's automation reached for the owner's Brave.
    { id: "chrome", kind: "webext", config: { platform: "chrome", read: "on", act: "on", screenshot: "off", cookies: "off", scripts: "off", confirm: "sensitive" } },
    { id: "main", kind: "identity", config: { email: "me@gmail.com", openAccounts: "off" } },
];
const OTHERS: Capability[] = [
    connector("github"),
    { id: "laptop", kind: "device", config: { ...deviceScopesOn(["shell", "write"]), platform: "linux" } },
    { id: "linear", kind: "mcp", config: { url: "https://a/mcp" } },
    { id: "pi", kind: "agent", config: { command: "pi" } },
    { id: "fleet", kind: "fleet", config: { token: "itk_x" } },
];
const INSTALLED = [...ACCOUNTS, ...OTHERS];
const idsOf = (capabilities: readonly Capability[]): string[] => capabilities.map(({ id }) => id);

const CAST: Role[] = [
    { id: "work", label: "Work Reddit", capabilities: ["reddit-work"] },
    { id: "browsing", capabilities: ["chrome", "main"] },
    { id: "mute", capabilities: [] },
    // Written by hand before the built-ins' ids were reserved: neither may shadow the built-in.
    { id: FULL_ACCESS_ROLE, capabilities: [] },
    { id: NO_ACCOUNTS_ROLE, capabilities: ["reddit-work"] },
];
const wear = (actsAs: string | undefined, unattended = true, ceiling?: ToolCeiling) => capRole(turnRole({ roles: CAST, actsAs, unattended }), ceiling);

test.each<[string | undefined, boolean, string, string[]]>([
    [undefined, false, "full-access", idsOf(ACCOUNTS)],
    [undefined, true, "no-accounts", []],
    [FULL_ACCESS_ROLE, true, "full-access", idsOf(ACCOUNTS)],
    [NO_ACCOUNTS_ROLE, false, "no-accounts", []],
    ["work", false, "role", ["reddit-work"]],
    ["work", true, "role", ["reddit-work"]],
    ["browsing", true, "role", ["chrome", "main"]],
    ["mute", false, "role", []],
])("a turn naming %p (unattended: %p) wears %s: the accounts it names, everything that is no account, and every tool", (actsAs, unattended, reason, accounts) => {
    const role = wear(actsAs, unattended);
    expect(role.reason).toBe(reason as typeof role.reason);
    expect(idsOf(roleCapabilities(INSTALLED, role))).toEqual([...accounts, ...idsOf(OTHERS)]);
    // A skill file stays on disk for every turn, so an account's goes with its tools, and nothing else is taken away.
    const withheld = idsOf(ACCOUNTS).filter((id) => !accounts.includes(id));
    expect(roleDisallowedTools(role, INSTALLED)).toEqual(withheld.map((id) => `Skill(${id})`));
});

// Otherwise a visitor chat pinned to a deleted card would regain a shell for anonymous visitors.
test("naming a role no card carries denies everything: accounts, connectors, their credentials and every tool", () => {
    const role = wear("studio", false);
    expect(role.reason).toBe("unknown-role");
    expect(roleCapabilities(INSTALLED, role)).toEqual([]);
    expect(role.powers).toMatchObject({ files: "none", shell: false, code: false });
    expect(roleDisallowedTools(role, [])).toEqual(expect.arrayContaining(["Bash", "Read", "Write", "WebFetch", "Agent"]));
    const cliEnv = { GITHUB_TOKEN_GITHUB: "gh-secret", KOMODO_KEY_KOMODO: "k", KOMODO_SECRET_KOMODO: "s", PATH: "/usr/bin" };
    const suffix = (id: string): string => id.toUpperCase();
    expect(roleCliEnv(cliEnv, [connector("github"), connector("komodo")], role, suffix)).toEqual({ PATH: "/usr/bin" });
    expect(roleCliEnv(cliEnv, [connector("github"), connector("komodo")], wear("work"), suffix)).toEqual(cliEnv);
});

test("the shelves a role's access holds back become the tools taken out of the turn", () => {
    const readOnly = roleDisallowedTools(wear("mute", true, { files: "read", shell: false, web: false, delegate: false }), []);
    expect(readOnly).not.toContain("Read");
    expect(readOnly).toEqual(expect.arrayContaining(["Edit", "Write", "Bash", "WebFetch", "Agent"]));
    expect(roleDisallowedTools(wear("mute", true, { files: "none" }), [])).toEqual(expect.arrayContaining(["Read", "Grep", "Glob", "Edit", "Write"]));
});

test("a ceiling caps a built-in and a card alike, the making of sandboxes with the sandbox shelf, and no account", () => {
    const capped = wear(undefined, false, { files: "read", shell: false, sandbox: false });
    expect(capped.powers).toEqual({ ...wear(undefined, false).powers, files: "read", shell: false, sandbox: false });
    expect(idsOf(roleCapabilities(INSTALLED, capped))).toEqual(idsOf(INSTALLED).filter((id) => id !== "fleet"));
    const card = wear("work", true, { shell: false });
    expect(card.powers.shell).toBe(false);
    expect(idsOf(roleCapabilities(ACCOUNTS, card))).toEqual(["reddit-work"]);
});

test("the conversation's own fence holds under a built-in, is narrowed by a card's, and is said in the card's note", () => {
    expect(turnRole({ roles: CAST, actsAs: FULL_ACCESS_ROLE, unattended: false, fence: ["web"] }).fence).toEqual(["web"]);
    const fenced = turnRole({ roles: CAST, actsAs: "work", unattended: true, fence: ["apps"], roleFence: ["apps/web", "docs"] });
    expect(fenced.fence).toEqual(["apps/web"]);
    expect(roleNote(fenced)).toMatch(/Work Reddit.*apps\/web/s);
    expect(roleNote(wear(undefined))).toBeUndefined();
});

test.each([
    ["no card", undefined, undefined, { mode: "custom", systemPrompt: "Sandbox." }],
    ["a card that says nothing", {}, undefined, { mode: "custom", systemPrompt: "Sandbox." }],
    ["a card with its own", { systemPromptMode: "custom" }, "Release notes.", { mode: "custom", systemPrompt: "Release notes." }],
    // Mid-edit, not a decision to run on a blank prompt.
    ["custom with nothing written yet", { systemPromptMode: "custom" }, undefined, { mode: "custom", systemPrompt: "Sandbox." }],
    ["a card on a built-in base", { systemPromptMode: "claude" }, undefined, { mode: "claude", systemPrompt: "" }],
] as const)("the prompt of %s", (_who, card, written, expected) => {
    const role = card === undefined ? undefined : { id: "guest", capabilities: [], ...card };
    expect(rolePrompt(role, written, { systemPromptMode: "custom", systemPrompt: "Sandbox." })).toEqual({ ...expected });
});

// From inside the turn a withheld account and a broken one look identical; silence about it cost an hour.
test("a turn wearing No accounts is told which accounts it lost, and nobody else is told anything", () => {
    const noteFor = (role: ReturnType<typeof wear>, installed: readonly Capability[]) => unattendedAccountsNote(role, roleWithheldAccounts(installed, role));
    for (const role of [wear(undefined), wear(NO_ACCOUNTS_ROLE, false)]) {
        const text = noteFor(role, INSTALLED)?.text ?? "";
        expect(idsOf(INSTALLED).filter((id) => text.includes(`\`${id}\``))).toEqual(idsOf(ACCOUNTS));
        expect(noteFor(role, OTHERS)).toBeUndefined();
    }
    expect(noteFor(wear(undefined, false), INSTALLED)).toBeUndefined();
    expect(noteFor(wear("work"), INSTALLED)).toBeUndefined();
});

// The folders a role's access fences it to: the areas of every profile listing the card, held together.
describe("roleFence", () => {
    const areas = [
        { id: "web", folders: ["apps/web"] },
        { id: "apps", folders: ["apps"] },
        { id: "docs", folders: ["docs"] },
    ];

    it("is no fence of its own for a card no profile lists, a profile naming no areas, a built-in or no role", () => {
        expect(roleFence("writer", [{ roles: ["other"], areas: ["web"] }], areas)).toBeUndefined();
        expect(roleFence("writer", [{ roles: ["writer"] }], areas)).toBeUndefined();
        expect(roleFence(FULL_ACCESS_ROLE, [{ roles: [FULL_ACCESS_ROLE], areas: ["web"] }], areas)).toBeUndefined();
        expect(roleFence(undefined, [{ roles: ["writer"], areas: ["web"] }], areas)).toBeUndefined();
    });

    it("is the folders of the areas a listing profile names, and the narrower of two profiles", () => {
        expect(roleFence("writer", [{ roles: ["writer"], areas: ["web", "docs"] }], areas)).toEqual(["apps/web", "docs"]);
        expect(roleFence("writer", [{ roles: ["writer"], areas: ["apps"] }, { roles: ["writer", "x"], areas: ["web"] }], areas)).toEqual(["apps/web"]);
    });

    // Fail-shut, like a person's areas: an area that no longer exists fences to nothing, never to everything.
    it("fences to nothing when the areas it names are gone", () => {
        expect(roleFence("writer", [{ roles: ["writer"], areas: ["gone"] }], areas)).toEqual([]);
    });
});
