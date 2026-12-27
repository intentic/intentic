import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { CopyItemKindSchema } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { WorkflowSchema } from "@intentic/sandbox-contract/schemas/workflows";
import { customPath } from "../../environment/overlay.js";
import { writeExtension } from "../../extensions/extensions-slice.testing.js";
import { writeRolePrompt } from "../../roles/role-kit.js";
import type { ListedItem, Placed } from "../kind.js";
import { imageSandboxAt } from "./image-sandbox.testing.js";
import { carry, LISTING, removeSandboxes, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";
import { setupKinds } from "./setup-kinds.js";

afterEach(removeSandboxes);

const flow = (id: string) =>
    WorkflowSchema.parse({
        id,
        name: `Flow ${id}`,
        maxParallel: 1,
        steps: [
            {
                id: "write",
                title: "Write",
                goal: "Write it",
                needs: [],
                handoff: "fresh",
                output: { kind: "none" },
                checks: [],
                context: "fresh",
                maxIterations: 1,
                agent: "claude",
            },
        ],
    });

const files = async (at: TestSandbox, texts: Readonly<Record<string, string>>): Promise<void> => {
    for (const [path, text] of Object.entries(texts)) {
        await mkdir(join(at.work, path, ".."), { recursive: true });
        await writeFile(join(at.work, path), text);
    }
};

/** A sandbox with one of everything. */
const filled = async (): Promise<TestSandbox> => {
    const at = await imageSandboxAt();
    const { services } = at;
    await services.sandboxSecrets.set("SHOP_KEY", "value");
    await services.secretHostGuards.set({ subject: "SHOP_KEY", kind: "secret", guard: true, hosts: ["api.shop.test"] });
    await services.capabilities.upsert({ id: "fly", kind: "cli", config: { provider: "fly", token: "token", org: "shop" } });
    await services.roles.upsert({ id: "writer", label: "Writer", capabilities: ["fly"] });
    await writeRolePrompt(at.work, "writer", "Writer", "Write plainly.");
    await services.workflows.save(flow("ship"), true);
    const automation: Automation = {
        id: "mail",
        trigger: { kind: "schedule", cron: "0 9 * * *" },
        prompt: "Send it",
        enabled: true,
        actsAs: "writer",
    };
    await services.automations.upsert(automation);
    writeExtension(join(at.work, ".intentic/config/workspace-extensions/demo"), { publisher: "acme", name: "demo", version: "1.0.0" });
    await files(at, {
        ".agents/skills/notes/SKILL.md": "---\nname: notes\ndescription: Notes\n---\n\nKeep notes.\n",
        "AGENTS.md": "Write tests.\n",
        ".intentic/config/safety.md": "Ask before paying.\n",
    });
    await services.sandboxSettings.patch(() => ({ documentSearch: false }));
    await services.files.write(customPath(services), "# ---- jq ----\nRUN apt-get install -y jq\n");
    return at;
};

const listed = async (at: TestSandbox): Promise<Map<string, ListedItem>> => {
    const lists = await Promise.all(setupKinds(at.services).map(async (kind) => await kind.list(LISTING)));
    return new Map(lists.flat().map((item) => [item.id, item]));
};

test("everything a sandbox was set up with goes to an empty one in order, is the same there, and comes out again", async () => {
    const [from, to] = [await filled(), await imageSandboxAt()];
    const before = [...(await listed(to)).keys()];
    const theirs = await listed(from);
    const [sources, targets] = [setupKinds(from.services), setupKinds(to.services)];
    expect(new Set(sources.map((kind) => kind.kind)).size).toBe(sources.length);
    const placed: { readonly kind: number; readonly id: string; readonly placed: Placed }[] = [];
    for (const [index, kind] of sources.entries()) {
        CopyItemKindSchema.parse(kind.kind);
        const items = (await kind.list(LISTING)).filter((item) => item.blocked === undefined);
        for (const { id } of items) {
            expect(id.startsWith(`${kind.kind}:`)).toBe(true);
            placed.push({ kind: index, id, placed: (await carry(kind, { kind: targets[index]!, at: to }, id)).placed });
        }
    }
    const ours = await listed(to);
    // The automation is switched off here, which is meant to differ and is no difference.
    expect(
        [...theirs.values()].filter((item) => item.blocked === undefined && stateOf(item, ours.get(item.id)) !== "same").map((item) => item.id),
    ).toEqual([]);
    expect((await to.services.automations.get("mail"))?.enabled).toBe(false);

    for (const { kind, id, placed: done } of placed.filter((item) => item.placed.undo !== undefined).toReversed()) {
        await takeBack(targets[kind]!, id, done);
    }
    expect([...(await listed(to)).keys()]).toEqual(before);
});
