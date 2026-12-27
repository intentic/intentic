import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { Trigger } from "@intentic/sandbox-contract/schemas/automations";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { automationCatalog, offeredCatalog, triggerSourceEvents } from "./catalog.js";
import { wakeSourceFor } from "./fire/wake-source.js";

// The one catalogue the composer's source list and `upsert`'s trigger validation both read, off the installed extensions'
// manifests. Each test installs its packs in a folder of its own.

const packed = (contributes: object, extra: object = {}): object => ({ version: "1.0.0", icon: "bell", engines: { intentic: "^2.0.0" }, contributes, ...extra });

const installed = async (packs: Record<string, object>): Promise<{ host: Services; switchOff: (...ids: string[]) => Promise<void> }> => {
    const root = mkdtempSync(join(tmpdir(), "catalog-work-"));
    const extensionsDir = mkdtempSync(join(tmpdir(), "catalog-baked-"));
    for (const [name, manifest] of Object.entries(packs)) {
        const dir = join(extensionsDir, `acme.${name}`);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "intentic-extension.json"), JSON.stringify({ publisher: "acme", name, ...manifest }));
    }
    return {
        host: unstubbed<Services>("services", {
            workspace: unstubbed<Services["workspace"]>("workspace", { root }),
            files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
            capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
            config: { ...testConfig, extensionsDir },
        }),
        switchOff: async (...ids) => {
            const config = join(root, STATE_DIR, "config");
            await mkdir(config, { recursive: true });
            await writeFile(join(config, "extension-enablement.json"), JSON.stringify(Object.fromEntries(ids.map((id) => [id, false]))));
        },
    };
};

const listener = (provider: string, extra: object = {}): object => ({
    provider,
    events: [{ type: "message", label: "Messages" }],
    automation: { label: "Rooms", channel: { label: "Room (optional)", placeholder: "every room" }, starterPrompt: "Someone posted in a room." },
    ...extra,
});

const NIGHTLY = { kind: "schedule", cron: "0 3 * * *" };
const template = (id: string, extra: object = {}): object => ({ id, title: id, trigger: NIGHTLY, prompt: "Sweep.", ...extra });

test("an event its pack says catches up is offered as one that may wait, except on a machine that sleeps whatever listens", async () => {
    const events = [
        { type: "mail", label: "New mail", catchesUp: true },
        { type: "event", label: "Starting soon" },
    ];
    const { host } = await installed({ post: packed({ listener: listener("post", { events }) }) });
    const waits = (catalog: Awaited<ReturnType<typeof offeredCatalog>>) =>
        catalog.sources.find((source) => source.provider === "post")?.events.map((event) => [event.value, event.catchesUp]);
    expect(waits(await offeredCatalog(host, false))).toEqual([["mail", true], ["event", undefined]]);
    expect(waits(await offeredCatalog(host, true))).toEqual([["mail", undefined], ["event", undefined]]);
});

test("the daemon's own sources stand with no extension installed, and none can be shadowed by one", async () => {
    const { host } = await installed({ ci: packed({ listener: listener("ci") }), s2s: packed({ listener: listener("s2s") }) });
    const { sources, templates } = await automationCatalog(host);
    // Nobody is waiting on what the pipelines and the phone say, so an automation on one may wake a conversation or a phone
    // instead of an agent; only other sandboxes' messages come from strangers.
    expect(sources.map((source) => [source.provider, source.unanswered, source.strangers])).toEqual([
        ["ci", true, undefined],
        ["s2s", undefined, "contact"],
        ["phone", true, undefined],
    ]);
    expect(sources.map((source) => source.label)).not.toContain("Rooms");
    // Every template is an extension's (2026-11-26).
    expect(templates).toEqual([]);
});

test("a pack's source and templates join the catalogue while it is on; switched off it keeps the source, which takes no new trigger", async () => {
    const { host, switchOff } = await installed({ rooms: packed({ listener: listener("rooms"), automationTemplates: [template("room-mention", { chore: true })] }) });
    const on = await automationCatalog(host);
    expect(on.sources.find((source) => source.provider === "rooms")).toMatchObject({ label: "Rooms", icon: "bell", enabled: true });
    expect(on.templates.map((entry) => entry.id)).toEqual(["room-mention"]);
    expect(triggerSourceEvents(on).get("rooms")).toEqual(new Set(["message"]));

    await switchOff("acme.rooms");
    const off = await automationCatalog(host);
    expect(off.sources.find((source) => source.provider === "rooms")).toMatchObject({ enabled: false });
    expect(off.templates).toEqual([]);
    expect(triggerSourceEvents(off).has("rooms")).toBe(false);
});

const RELEASES = {
    id: "github-release",
    label: "GitHub release",
    description: "The newest release of a repository.",
    sentence: "GitHub releases of {repo}",
    fields: [{ key: "repo", label: "Repository", required: true, pattern: "^[\\w.-]+/[\\w.-]+$", patternHint: "owner/name" }],
};
const watching = (id: string, source: object, extra: object = {}): object => template(id, { source, fireOn: "change", ...extra });

test("only a template that could be saved is offered: a trigger the schema takes, a watch an enabled extension checks, a handler of its own", async () => {
    const { host, switchOff } = await installed({
        forge: packed(
            {
                watchKinds: [RELEASES],
                automationTemplates: [
                    template("own-handler", { target: { kind: "extension", extension: "acme.forge", handler: "sweep" } }),
                    template("foreign-handler", { target: { kind: "extension", extension: "acme.other", handler: "sweep" } }),
                ],
            },
            { server: "dist/server.js", permissions: { fires: ["sweep"] } },
        ),
        chores: packed({
            automationTemplates: [
                // `workspace` events come from a fixed vocabulary; "whenever" is not one of them.
                template("no-such-event", { trigger: { kind: "workspace", event: "whenever" } }),
                watching("releases", { kind: "github-release", repo: "a/b" }),
                watching("misnamed", { kind: "github-release", repository: "a/b" }),
                watching("nobody-checks", { kind: "pypi", package: "x" }),
            ],
        }),
    });
    const on = await automationCatalog(host);
    expect(on.templates.map((entry) => entry.id).toSorted()).toEqual(["own-handler", "releases"]);
    expect(on.templates.find((entry) => entry.id === "releases")).toMatchObject({ source: { kind: "github-release", repo: "a/b" }, fireOn: "change" });

    await switchOff("acme.forge");
    const off = await automationCatalog(host);
    expect(off.templates).toEqual([]);
    // The kind stays listed, switched off, so a stored watch naming it still reads as what it was.
    expect(off.watchKinds?.map((kind) => [kind.id, kind.extension, kind.enabled])).toEqual([["github-release", "acme.forge", false]]);
});

// (2026-11-26) A source anyone on the internet reaches says so, and its wakes are held to the owner's floor for strangers
// by that declaration alone (wake-source.ts), never by a table of provider names.
test("a wake answers to the floor its source declares; a source nobody declares, or whose extension is off, to a team chat's", async () => {
    const { host } = await installed({
        crashes: packed({ listener: listener("crashes", { strangers: "report" }) }),
        chat: packed({ listener: listener("webchat", { strangers: "visitor" }) }),
        rooms: packed({ listener: listener("rooms") }),
    });
    const floorOf = (provider: string, eventType?: string) =>
        wakeSourceFor(host, { kind: "listener", provider, ...(eventType === undefined ? {} : { eventType }) } satisfies Trigger);
    expect((await automationCatalog(host)).sources.find((source) => source.provider === "crashes")?.strangers).toBe("report");
    expect(await floorOf("crashes")).toBe("issues");
    expect(await floorOf("webchat")).toBe("webchat");
    expect(await floorOf("rooms")).toBe("listener");
    expect(await floorOf("nobody")).toBe("listener");
    // (2026-11-27) A stranger's contact request answers to the contact floor, what only an accepted contact sends to a chat's.
    expect([await floorOf("s2s"), await floorOf("s2s", "contact.request"), await floorOf("s2s", "message")]).toEqual(["contact", "contact", "listener"]);

    const off = await installed({ crashes: packed({ listener: listener("crashes", { strangers: "report" }) }) });
    await off.switchOff("acme.crashes");
    expect(await wakeSourceFor(off.host, { kind: "listener", provider: "crashes" })).toBe("listener");
});
