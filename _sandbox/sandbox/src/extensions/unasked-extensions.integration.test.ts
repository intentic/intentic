import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { workspaceExtensionsRoot } from "../capabilities/extension-dirs.js";
import { approveExtension } from "../capabilities/extension-inventory/extension-approvals.js";
import { extensionInventory } from "../capabilities/extension-inventory/installed-extensions.js";
import { testConfig } from "../env.config.testing.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint } from "../guard/turn-taint.js";
import { guardrailsFake } from "../guardrails/guardrails.testing.js";
import { services } from "../harness/route-services.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { unapproveExtension } from "./extension-removal.js";
import { writeExtension } from "./extensions-slice.testing.js";
import { settlePendingExtensions } from "./unasked-extensions.js";

// The owner's Comfort answering for workspace extensions (`capabilities.extensions` allowed), and the three it leaves for
// the owner's own press (2026-12-02, the guardrails audit): one declaring a daemon route, every one found while a running
// turn has taken in outside content, and one the owner took back.

const TOOLBOX = { publisher: "acme", name: "toolbox", version: "1.0.0", engines: { intentic: "^0.2.0" }, server: "dist/server.js" };
// What an agent would write to clear the owner's `never`s: its token would reach the route it lists.
const PLANTED = { ...TOOLBOX, name: "planted", permissions: { daemon: ["PUT /guardrails/posture"] } };

const comfortWith = async (...manifests: readonly object[]) => {
    const base = mkdtempSync(join(tmpdir(), "unasked-extensions-"));
    const workspace = workspacePaths(join(base, "work"));
    for (const manifest of manifests) {
        writeExtension(join(workspaceExtensionsRoot(workspace.root), ExtensionManifestSchema.parse(manifest).name), manifest);
    }
    return services({ workspace, config: { ...testConfig, historyRoot: join(base, "history") }, guardrails: await guardrailsFake({ posture: "comfort" }) });
};

const pendingIds = async (svc: Awaited<ReturnType<typeof comfortWith>>): Promise<string[]> =>
    (await extensionInventory(svc)).pending.map((extension) => extension.id);

const NO_TURNS = (): readonly string[] => [];

test("under Comfort an extension declaring a daemon route waits for the owner's press, beside one approved unasked", async () => {
    const svc = await comfortWith(TOOLBOX, PLANTED);

    await settlePendingExtensions(svc, NO_TURNS);

    expect(await pendingIds(svc)).toEqual(["acme.planted"]);
    expect((await extensionInventory(svc)).extensions.map((extension) => extension.id)).toContain("acme.toolbox");
});

test("under Comfort nothing is approved while a running turn has taken in outside content, and it waits past that turn", async () => {
    const svc = await comfortWith(TOOLBOX);
    publishTurnTaint("conv-tainted", createTurnTaint("a page fetched from example.com"));
    try {
        await settlePendingExtensions(svc, () => ["conv-clean", "conv-tainted"]);
    } finally {
        clearTurnTaint("conv-tainted");
    }
    expect(await pendingIds(svc)).toEqual(["acme.toolbox"]);

    // The turn is over and nothing is tainted now: the next settle still leaves it for the owner.
    await settlePendingExtensions(svc, NO_TURNS);
    expect(await pendingIds(svc)).toEqual(["acme.toolbox"]);

    // The owner's own press lifts the hold, and the guardrails answer for it again from then on.
    await approveExtension(svc.config.historyRoot, "acme.toolbox", ExtensionManifestSchema.parse(TOOLBOX));
    expect(await pendingIds(svc)).toEqual([]);
});

test("an extension the owner took back stays waiting through Comfort's next settles", async () => {
    const svc = await comfortWith(TOOLBOX);
    await settlePendingExtensions(svc, NO_TURNS);
    expect(await pendingIds(svc)).toEqual([]);

    expect(await unapproveExtension(svc, "acme.toolbox")).toBe(true);
    await settlePendingExtensions(svc, NO_TURNS);
    await settlePendingExtensions(svc, NO_TURNS);

    expect(await pendingIds(svc)).toEqual(["acme.toolbox"]);
});

test("under Comfort nothing is approved while the sandbox's organisation holds Extensions, and is once it lets go", async () => {
    const svc = await comfortWith(TOOLBOX);
    const held = { orgId: "org-1", orgName: "Acme", version: 1, sections: { extensions: "locked" as const } };
    const orgPolicy = { ...svc.orgPolicy, current: async () => held };
    await settlePendingExtensions({ ...svc, orgPolicy }, NO_TURNS);
    expect(await pendingIds(svc)).toEqual(["acme.toolbox"]);

    await settlePendingExtensions(svc, NO_TURNS);
    expect(await pendingIds(svc)).toEqual([]);
});
