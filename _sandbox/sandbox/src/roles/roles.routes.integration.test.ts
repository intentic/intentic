import { STATE_DIR } from "@intentic/constants";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Role, RoleConflictSchema } from "@intentic/sandbox-contract/schemas/roles";
import { staleRefusal } from "@intentic/sandbox-contract/schemas/revisions";
import { createApp } from "../app.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { tempWorkspace } from "../harness/route-fakes.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryRolesStore } from "../harness/route-stores.testing.js";
import { memoryAutomationsStore } from "../automations/automations-slice.testing.js";
import type { Member } from "../auth/auth.js";
import type { AutomationRecord } from "../automations/automations-store.js";

// Role kit routes over the real HTTP surface and a real temp workspace: files a loader we don't own reads, so what
// matters is that a save lands where it looks, and no kit can be created for a role that doesn't exist.

const studio: Role = { id: "studio", label: "Studio", capabilities: [] };

const withStore = (roles: Role[] = [studio], automations: AutomationRecord[] = [], people: Member[] = []) => {
    const workspace = tempWorkspace([]);
    const members = { ...services().members, list: async () => people };
    const app = createApp(services({ workspace, roles: memoryRolesStore(roles), automations: memoryAutomationsStore(automations), members }));
    return { client: clientFor(app), root: workspace.root };
};

const MODELS = [{ provider: "claude" as const, model: "claude-sonnet-5" }];
const nightly = (extra: Partial<AutomationRecord>): AutomationRecord => ({
    id: "nightly",
    trigger: { kind: "schedule", cron: "0 3 * * *" },
    prompt: "sweep",
    enabled: true,
    models: MODELS,
    runs: [],
    ...extra,
});

const kitFile = (root: string, ...tail: string[]): Promise<string | undefined> =>
    readFile(join(root, STATE_DIR, "config", "roles", ...tail), "utf8").catch(() => undefined);

test("a saved prompt reads back and an emptied one deletes its file", async () => {
    const { client, root } = withStore();

    await client.roles.savePrompt({ id: "studio", prompt: "You write release notes." });
    expect(await kitFile(root, "studio", "PROMPT.md")).toBe("You write release notes.\n");
    expect(await client.roles.kit({ id: "studio" })).toEqual({ prompt: "You write release notes.", skills: [] });

    await client.roles.savePrompt({ id: "studio", prompt: "   " });
    expect(await kitFile(root, "studio", "PROMPT.md")).toBeUndefined();
});

test("writing a kit for a role that does not exist is refused, and writes nothing", async () => {
    const { client, root } = withStore([]);

    expect(await errorCode(client.roles.savePrompt({ id: "ghost", prompt: "Text." }))).toBe("NOT_FOUND");
    expect(await errorCode(client.roles.saveSkill({ id: "ghost", name: "voice", description: "d", body: "b" }))).toBe("NOT_FOUND");
    expect(await kitFile(root, "ghost", ".claude-plugin", "plugin.json")).toBeUndefined();
});

test("removing a role takes its kit with it", async () => {
    const { client, root } = withStore();
    await client.roles.savePrompt({ id: "studio", prompt: "Text." });

    await client.roles.remove({ id: "studio" });

    expect(await kitFile(root, "studio", "PROMPT.md")).toBeUndefined();
});

// An automation naming a card that is gone runs with nothing on every fire, silently; the remove is where to say so.
test.each<[string, AutomationRecord[], Member[], RegExp]>([
    ["an automation", [nightly({ actsAs: "studio" })], [], /still worn by the automation nightly/],
    ["a sender rule", [nightly({ senders: { rules: [{ ids: ["u1"], actsAs: "studio" }], others: "ignore" } })], [], /still worn by the automation nightly/],
    ["a person's assistant", [], [{ email: "bo@example.com", tier: "guest", agents: "home", assistants: ["studio"] }], /still worn by the assistant of bo@example.com/],
])("a role %s still wears is not removed, and the refusal names who", async (_who, automations, people, refusal) => {
    const { client } = withStore([studio], automations, people);
    await expect(client.roles.remove({ id: "studio" })).rejects.toThrow(refusal);
    expect((await client.roles.list()).roles.map((role) => role.id)).toEqual(["studio"]);
});

test("the built-ins can be neither removed nor taken by a card", async () => {
    const { client } = withStore();

    expect(await errorCode(client.roles.remove({ id: "full-access" }))).toBe("BAD_REQUEST");
    expect(await errorCode(client.roles.save({ id: "no-accounts", capabilities: [] }))).toBe("BAD_REQUEST");
});

// The page's writes are committed as they land: left uncommitted they read as the owner's own edits, and a land touching
// the same file was refused as work only the owner could move.
// A skill an agent's land left in the kit folder, still waiting in Changes, is not the page's to commit: the prompt is
// committed without it.
test("a role's prompt saved beside someone else's uncommitted change to the kit is committed without that change", async () => {
    const workspace = tempWorkspace([]);
    const git = (...args: string[]): string => execFileSync("git", args, { cwd: workspace.root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "--allow-empty", "-m", "Initialize workspace");
    const agentWorktrees = { ...services().agentWorktrees, mainDir: () => workspace.root };
    const client = clientFor(createApp(services({ workspace, roles: memoryRolesStore([studio]), agentWorktrees })));
    const landed = join(workspace.root, STATE_DIR, "config", "roles", "studio", "skills", "notes", "SKILL.md");
    await mkdir(dirname(landed), { recursive: true });
    await writeFile(landed, "---\nname: notes\n---\nTake notes.\n");

    await client.roles.savePrompt({ id: "studio", prompt: "You write release notes." });

    expect(git("log", "-1", "--format=%s")).toBe("Settings: role prompt");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("?? .intentic/config/roles/studio/skills/notes/SKILL.md");
});

// A card is saved whole from the copy the Roles page read (sandbox-contract schemas/revisions.ts), so a save names the
// revision the list gave: a card a second window or an agent changed since is refused over the wire with how it now
// stands, and one naming no revision (an older editor, the phone) is written as every save always was.
describe("a card saved from the revision the list gave", () => {
    const listedStudio = async (client: ReturnType<typeof withStore>["client"]) => (await client.roles.list()).roles.find((role) => role.id === "studio");

    test("is refused as a typed conflict carrying the card as it now stands, which a save from it then passes", async () => {
        const { client } = withStore();
        const read = await listedStudio(client);
        await client.roles.save({ id: "studio", label: "Studio", capabilities: [], brief: "Writes the studio's posts." });
        const stale = await client.roles.save({ id: "studio", label: "Studio", capabilities: ["reddit"], revision: read?.revision }).catch((error: unknown) => error);
        expect(stale).toMatchObject({ code: "CONFLICT", status: 409, defined: true });
        const { current } = staleRefusal(RoleConflictSchema.required()).parse(stale).data;
        expect(current).toEqual({ id: "studio", label: "Studio", capabilities: [], brief: "Writes the studio's posts.", revision: (await listedStudio(client))?.revision ?? "" });
        expect((await listedStudio(client))?.capabilities).toEqual([]);

        const saved = await client.roles.save({ ...current, capabilities: ["reddit"] });
        expect(saved.revision).toBe((await listedStudio(client))?.revision);
        expect(await listedStudio(client)).toMatchObject({ capabilities: ["reddit"], brief: "Writes the studio's posts." });
    });

});
