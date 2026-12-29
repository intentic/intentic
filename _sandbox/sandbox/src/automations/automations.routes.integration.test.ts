import { mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { ZoneSchema } from "@intentic/sandbox-contract/time/zone";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { fileDoorTokens } from "../auth/tokens/door-tokens.js";
import type { Services } from "../composition.js";
import { memoryBlocks } from "../blocks/blocks-slice.testing.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import type { OrpcContext } from "../app-env.js";
import { testConfig } from "../env.config.testing.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { readWorkspaceFile } from "../workspace/files/workspace-files.js";
import { createAutomationsRoutes } from "./automations.routes.js";
import { moveOwnListsOntoRungs } from "./automation-save.js";
import { savedAutomation } from "./automation-daemon.testing.js";
import { fileAutomationsStore } from "./automations-store.js";
import { installWatchKinds } from "./watch/watch-kinds.testing.js";
import { personActor, toolActor } from "../auth/actor.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/automations", actor: toolActor("loopback") };

const NIGHTLY: Automation["trigger"] = { kind: "schedule", cron: "0 3 * * *" };
const HOUR = 3_600_000;

// The page's routes over a manifest in a folder of its own, with the npm and GitHub release watches installed, one
// conversation (`rapid-ridge`) on record, one role card, and two guests of whom only Sam runs agents.
const page = async ({ settings = {}, over = {} }: { readonly settings?: Partial<SandboxSettings>; readonly over?: Partial<Services> | ((root: string) => Partial<Services>) } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    await installWatchKinds(join(root, "extensions"));
    const services = unstubbed<Services>("services", {
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        sandboxSettings: memorySettingsStore(settings),
        guardrails: guardrailsAt(),
        config: { ...testConfig, extensionsDir: join(root, "extensions") },
        doorTokens: unstubbed<Services["doorTokens"]>("doorTokens", { ensure: async () => "token", remove: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {} }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [{ id: "marketing", capabilities: [] }] }),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id) => (id === "rapid-ridge" ? ({ id } as ReturnType<Services["agents"]["entry"]>) : undefined),
        }),
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        ownerEmail: async () => "owner@example.com",
        members: unstubbed<Services["members"]>("members", {
            list: async () => [
                { email: "sam@example.com", tier: "guest", agents: "home" },
                { email: "lee@example.com", tier: "guest", agents: "off" },
            ],
        }),
        ...(typeof over === "function" ? over(root) : over),
    });
    const routes = createAutomationsRoutes(services);
    return {
        services,
        // A new agent runs on its job's rung of the model ladder (automation-rung.ts): naming none, it goes on Medium.
        save: (id: string, extra: Partial<Automation> & { readonly revision?: string | undefined } = {}) =>
            call(routes.upsert, { id, trigger: NIGHTLY, prompt: `wake:${id}`, enabled: true, ...extra }, { context }),
        // Straight into the manifest, past every refusal.
        store: (id: string, extra: Partial<Automation> = {}) => services.automations.upsert({ id, trigger: NIGHTLY, prompt: `wake:${id}`, enabled: true, ...extra }),
        stored: (id: string) => savedAutomation(services, id),
        row: async (id: string, as: OrpcContext["actor"] = context.actor) =>
            (await call(routes.list, undefined, { context: { ...context, actor: as } })).automations.find((entry) => entry.id === id),
        switched: (id: string, enabled: boolean) => call(routes.setEnabled, { id, enabled }, { context }),
        run: (id: string) => call(routes.run, { id }, { context }),
        remove: (id: string) => call(routes.remove, { id }, { context }),
        rotate: (id: string) => call(routes.rotateToken, { id }, { context }),
    };
};

const NPM = { kind: "npm", package: "bun", range: ">=1.4.3" };
const BY_ID: Automation["senders"] = { rules: [{ ids: ["u1"] }], others: "ignore" };
const listens = (provider: string, eventType?: string): Automation["trigger"] => ({ kind: "listener", provider, ...(eventType === undefined ? {} : { eventType }) });

// Each would otherwise be stored reading as armed: one that fires on the spot, never fires, runs with nothing, or answers
// somebody in a way they never hear.
test.each([
    ["a moment already past", { trigger: { kind: "once", at: Date.now() - 60_000 } }, /already passed/],
    ["an end date already past", { source: NPM, expiresAt: Date.now() - 1_000 }, /end date has already passed/],
    ["a cron that does not parse", { trigger: { kind: "schedule", cron: "every friday" } }, /invalid cron/],
    ["a cron that parses but never comes round", { trigger: { kind: "schedule", cron: "2020-01-01T00:00:00" } }, /no next run/],
    ["a cron on a day that does not exist", { trigger: { kind: "schedule", cron: "2026-02-30T10:00:00" } }, /invalid cron/],
    ["a source nobody declares", { trigger: listens("rooms") }, /unknown listener provider/],
    ["an event its source lacks", { trigger: listens("s2s", "contact_request") }, /has no event type "contact_request"/],
    ["a wait on messages nobody keeps", { trigger: { kind: "listener", provider: "s2s", maxDelayMinutes: 30 } }, /is lost, so it cannot wait/],
    ["sender rules on a trigger nobody sends", { senders: BY_ID }, /listens for messages/],
    ["sender rules on a source that vouches for nobody", { trigger: listens("ci"), senders: BY_ID }, /does not identify who is writing/],
    ["a role nobody carries", { actsAs: "reddit-writer" }, /no role is called "reddit-writer"/],
    ["two checks at once", { guard: "true", source: NPM }, /not both/],
    ["a change with nothing to compare", { fireOn: "change" }, /needs a check to compare/],
    ["a watch kind nobody serves", { source: { kind: "pypi", package: "x" } }, /no installed extension serves the "pypi" watch kind/],
    ["a watched page that is not a web page", { source: { kind: "url", url: "ftp://x.dev/" } }, /must be an http or https address/],
    ["a conversation that is gone", { target: { kind: "conversation", conversationId: "gone" } }, /no conversation gone/],
    ["a notification where somebody waits for an answer", { trigger: listens("s2s"), target: { kind: "notify" } }, /can only start an agent/],
    ["the assistant of somebody with no access here", { target: { kind: "assistant", member: "stranger@example.com" } }, /no assistant of theirs/],
    ["the assistant of somebody who may run no agents", { target: { kind: "assistant", member: "lee@example.com" } }, /no assistant of theirs/],
    ["a rung the ladder does not have", { setup: "setup-9" }, /no rung of the model ladder called "setup-9"/],
] as [string, Partial<Automation>, RegExp][])("a save is refused, storing nothing, for %s", async (_case, extra, why) => {
    const { save, services } = await page();
    await expect(save("refused", extra)).rejects.toThrow(why);
    expect(await services.automations.list()).toEqual([]);
});

test.each([
    ["a moment still ahead", { trigger: { kind: "once", at: Date.now() + HOUR } }],
    ["a dotted s2s event narrowed to a contact's address", { trigger: { ...listens("s2s", "contact.request"), channelId: "ops.acme.example" }, senders: BY_ID }],
    ["a role card that exists", { actsAs: "marketing" }],
    ["a built-in role", { actsAs: "no-accounts" }],
    ["a conversation that is there", { target: { kind: "conversation", conversationId: "rapid-ridge" } }],
    ["a notification from a source nobody waits on", { trigger: listens("phone"), target: { kind: "notify" } }],
    ["the assistant of somebody who runs agents", { target: { kind: "assistant", member: "sam@example.com" } }],
] as [string, Partial<Automation>][])("a save is taken as sent with %s", async (_case, extra) => {
    const { save, stored } = await page();
    await save("taken", extra);
    expect(await stored("taken")).toMatchObject(extra);
});

test("a wait is taken on mail its source keeps, and refused on everything else that source sends", async () => {
    const { save, stored, services } = await page();
    const dir = join(services.config.extensionsDir, "acme.post");
    await mkdir(dir, { recursive: true });
    const listener = {
        provider: "post",
        events: [{ type: "mail", label: "New mail", catchesUp: true }, { type: "event", label: "Starting soon" }],
        automation: { label: "Post", channel: { label: "Label", placeholder: "every label" }, starterPrompt: "Mail came." },
    };
    await writeFile(
        join(dir, "intentic-extension.json"),
        JSON.stringify({ publisher: "acme", name: "post", version: "1.0.0", icon: "bell", engines: { intentic: "^2.0.0" }, contributes: { listener } }),
    );
    const waiting = (eventType?: string): Automation["trigger"] => ({ kind: "listener", provider: "post", maxDelayMinutes: 30, ...(eventType === undefined ? {} : { eventType }) });
    await save("mail", { trigger: waiting("mail") });
    expect((await stored("mail"))?.trigger).toEqual(waiting("mail"));
    await expect(save("any", { trigger: waiting() })).rejects.toThrow(/only mail from "post" can wait/);
    await expect(save("event", { trigger: waiting("event") })).rejects.toThrow(/only mail from "post" can wait/);
});

test("the switch cannot re-arm a spent one-time wake; its moment has to be moved first", async () => {
    const { store, switched, stored } = await page();
    // As the scheduler leaves one it has fired: switched off, with its moment behind it.
    await store("dentist", { trigger: { kind: "once", at: Date.now() - 60_000 }, enabled: false });
    await expect(switched("dentist", true)).rejects.toThrow(/already passed/);
    expect((await stored("dentist")).enabled).toBe(false);
    await store("standup", { trigger: { kind: "once", at: Date.now() + HOUR }, enabled: false });
    await switched("standup", true);
    expect((await stored("standup")).enabled).toBe(true);
});

// The sandbox's word that it switched an automation off for failing is its own, as who made it is.
test("a save neither claims nor drops the sandbox's switch-off for failing, and the switch back on ends it", async () => {
    const { save, switched, stored, services } = await page();
    const mark = { at: 1, failures: 3 };
    await save("nightly", { enabled: false, quarantined: mark });
    expect((await stored("nightly")).quarantined).toBeUndefined();

    // As quarantineIfSpinning leaves one, then fixed by hand and saved still off.
    await services.automations.setEnabled("nightly", true);
    await services.automations.setEnabled("nightly", false, mark);
    await save("nightly", { prompt: "fixed", enabled: false });
    expect(await stored("nightly")).toMatchObject({ prompt: "fixed", quarantined: mark });
    await switched("nightly", true);
    expect((await stored("nightly")).quarantined).toBeUndefined();
});

test("run now refuses a chat listener, which by hand has no message to handle, and an automation that is not there", async () => {
    const { store, run, stored } = await page();
    await store("chat", { trigger: listens("discord") });
    await expect(run("chat")).rejects.toThrow(/real message/);
    await expect(run("ghost")).rejects.toThrow(/no automation/);
    expect((await stored("chat")).runs).toEqual([]);
});

// "Fires once" has to survive the play button too, or pressing it on a reminder delivers it now AND again at its
// moment. The owner refuses clock-started wakes here, so the fire is recorded without a real agent turn behind it.
test("run now retires a one-time wake exactly as its own moment would have", async () => {
    const { store, run, stored } = await page({
        over: {
            guardrails: guardrailsAt({ items: { "work.starts:schedule": "never" } }),
            blocks: memoryBlocks(),
            turnJournal: unstubbed<Services["turnJournal"]>("turnJournal", { recordFire: async () => {}, clearFire: async () => {} }),
        },
    });
    await store("dentist", { trigger: { kind: "once", at: Date.now() + HOUR } });
    await run("dentist");
    // Retired before the fire is even dispatched, which is what makes a second fire impossible rather than unlikely.
    expect((await stored("dentist")).enabled).toBe(false);
    await waitFor(async () => expect((await stored("dentist")).runs).toMatchObject([{ outcome: "skipped" }]), SETTLES);
});

// THE REPORTED BUG: "20:43" is `43 20 * * *`, and the daemon runs in a UTC container, so evaluated bare a schedule set for
// the evening in Warsaw read as two hours away. Asserted as a wall clock in the zone, since the epoch moves with the date.
test("a schedule fires on the wall clock of its own zone, else the sandbox's, never the container's", async () => {
    const [warsaw, tokyo] = [ZoneSchema.parse("Europe/Warsaw"), ZoneSchema.parse("Asia/Tokyo")];
    const { save, row } = await page({ settings: { timezone: tokyo } });
    await save("own", { trigger: { kind: "schedule", cron: "43 20 * * *", tz: warsaw } });
    await save("sandboxs", { trigger: { kind: "schedule", cron: "43 20 * * *" } });
    const wallClock = async (id: string, timeZone: string): Promise<string> =>
        new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format((await row(id))?.nextRun);
    expect(await wallClock("own", warsaw)).toBe("20:43");
    expect(await wallClock("sandboxs", tokyo)).toBe("20:43");
});

// A door file this build cannot read is refused rather than re-minted (auth/tokens/door-tokens.ts).
test("a door file that cannot be read costs the rows their URLs, not the list, and a save answers CONFLICT", async () => {
    const hook = await page({
        over: (root) => {
            writeFileSync(join(root, "doors.json"), "{ this is not json");
            return { doorTokens: fileDoorTokens(join(root, "doors.json")), auth: undefined };
        },
    });
    await hook.store("deploy", { trigger: { kind: "event" } });
    const listed = await hook.row("deploy");
    expect(listed?.id).toBe("deploy");
    expect(listed?.webhookToken).toBeUndefined();
    await expect(hook.save("deploy", { trigger: { kind: "event" } })).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("doors.json could not be read by this build"),
    });
    await expect(hook.rotate("deploy")).rejects.toMatchObject({ code: "CONFLICT" });
});

// (2026-12-20) A new agent runs on its job's rung of the model ladder, kept with the Jobs page's placements, never in
// the automation's own record (automation-rung.ts).
describe("where a new agent runs", () => {
    const opus: ModelPin = { provider: "claude", model: "claude-opus-5-5", effort: "high" };
    const devin: ModelPin = { provider: "devin", model: "swe-2-flash-medium" };

    test("is Medium until a save names a rung, which is written beside every other job's place, survives an edit and goes with the automation", async () => {
        const { save, row, stored, remove, services } = await page();
        await save("nightly");
        expect((await row("nightly"))?.setup).toBe("medium");
        // A sandbox that never placed its jobs reads Medium anyway, so nothing is written for it.
        expect((await services.sandboxSettings.get()).roleSetups).toBeUndefined();

        await save("nightly", { setup: "high" });
        await save("nightly", { prompt: "sweep twice" });
        expect((await row("nightly"))?.setup).toBe("high");
        expect((await stored("nightly")).setup).toBeUndefined();
        // The sandbox's own jobs are written down where they ran, so placing this one moved nothing else.
        expect((await services.sandboxSettings.get()).roleSetups).toMatchObject({ "automation-nightly": "high", "commit-message": "low" });

        await remove("nightly");
        expect((await services.sandboxSettings.get()).roleSetups).not.toHaveProperty("automation-nightly");
    });

    test("is nowhere for one the Jobs page took off every rung, until a save names one, nor for one that starts no agent", async () => {
        const { store, save, row, services } = await page({ settings: { roleSetups: { "commit-message": "low" } } });
        await store("nightly");
        await save("nightly", { prompt: "sweep twice" });
        expect((await row("nightly"))?.setup).toBeUndefined();
        await save("nightly", { setup: "low" });
        expect((await row("nightly"))?.setup).toBe("low");
        await save("told", { setup: "high", target: { kind: "conversation", conversationId: "rapid-ridge" } });
        expect((await services.sandboxSettings.get()).roleSetups).not.toHaveProperty("automation-told");
    });

    test("is the rung already holding a list of models a save sends, or a new one named for the automation, and the record keeps neither list nor account", async () => {
        const { save, row, stored, services } = await page({ settings: { modelSetups: [{ id: "high", pins: [opus] }], roleSetups: { "commit-message": "low" } } });
        await save("nightly", { models: [opus] });
        expect((await row("nightly"))?.setup).toBe("high");
        await save("x-grow", { models: [devin], account: "devin-2" });
        expect((await row("x-grow"))?.setup).toBe("setup-1");
        expect((await services.sandboxSettings.get()).modelSetups.at(-1)).toEqual({ id: "setup-1", name: "x-grow", pins: [{ ...devin, account: "devin-2" }] });
        const record = await stored("x-grow");
        expect([record.models, record.account]).toEqual([undefined, undefined]);
    });

    test("is, for a list stored before rungs, the rung the daemon's start moves it onto, once", async () => {
        const { store, stored, row, services } = await page({ settings: { modelSetups: [{ id: "high", pins: [opus] }] } });
        await store("nightly", { models: [opus] });
        await store("x-grow", { models: [devin, opus] });
        await store("ping", { target: { kind: "notify" }, models: [devin] });
        await moveOwnListsOntoRungs(services);
        await moveOwnListsOntoRungs(services);
        expect([(await row("nightly"))?.setup, (await row("x-grow"))?.setup]).toEqual(["high", "setup-1"]);
        const settings = await services.sandboxSettings.get();
        expect(settings.modelSetups).toMatchObject([{ id: "high" }, { id: "setup-1", name: "x-grow", pins: [devin, opus] }]);
        // Placing them wrote every other job down where it ran.
        expect(settings.roleSetups?.["commit-message"]).toBe("low");
        expect((await stored("x-grow")).models).toBeUndefined();
        // One that starts no agent spends no models of its own, and is left as it was.
        expect((await stored("ping")).models).toEqual([devin]);
    });

    test("is, while the ladder has no room, the list it already runs on: an edit of something else keeps it, a new list is refused", async () => {
        const full = Array.from({ length: 20 }, (_, index) => ({ id: `setup-${String(index + 1)}`, pins: [{ ...opus, effort: `e${String(index)}` }] }));
        const { store, save, stored, row, services } = await page({ settings: { modelSetups: full, roleSetups: {} } });
        const own = { models: [devin], account: "devin-2" };
        await store("nightly", own);
        await moveOwnListsOntoRungs(services);
        await save("nightly", { ...own, prompt: "sweep twice" });
        expect(await stored("nightly")).toMatchObject({ ...own, prompt: "sweep twice" });
        expect((await row("nightly"))?.setup).toBeUndefined();
        await expect(save("nightly", { models: [devin, opus] })).rejects.toThrow(/already has 20 rungs/);
        // Naming a rung moves it there, and the list goes.
        await save("nightly", { setup: "setup-3" });
        expect((await row("nightly"))?.setup).toBe("setup-3");
        expect((await stored("nightly")).models).toBeUndefined();
        expect((await services.sandboxSettings.get()).modelSetups).toHaveLength(20);
    });
});

// Every setting on an automation's page saves it whole (sandbox-contract schemas/revisions.ts): a save names the revision
// the list gave, and an automation that moved since is refused with how it now stands, nothing written.
test("a save from the revision the list gave is written; one from an older revision answers the automation as it stands", async () => {
    const { save, row, stored, services } = await page();
    await save("nightly");
    const read = await row("nightly");
    const saved = await save("nightly", { prompt: "sweep twice", revision: read?.revision });
    expect(saved.revision).toBe((await row("nightly"))?.revision ?? "");
    // Its runs are no part of it: a run landing moves no revision, so it never refuses a save.
    await services.automations.recordRun("nightly", { at: 2, outcome: "skipped" });
    expect((await row("nightly"))?.revision).toBe(saved.revision);

    // Another window's edit, or the sandbox switching it off for failing.
    const mark = { at: 1, failures: 3 };
    await services.automations.setEnabled("nightly", false, mark);
    await expect(save("nightly", { prompt: "stale", revision: saved.revision })).rejects.toMatchObject({
        status: 409,
        data: { reason: "stale", current: { prompt: "sweep twice", enabled: false, quarantined: mark, revision: (await row("nightly"))?.revision } },
    });
    expect(await stored("nightly")).toMatchObject({ prompt: "sweep twice", enabled: false });
    // Naming none is taken over whatever is stored, as every save before revisions was.
    await save("nightly", { prompt: "whole" });
    expect(await stored("nightly")).toMatchObject({ prompt: "whole", enabled: true });
});

// What a run came to is its conversation's own words; how it ended is the automation's.
test("a run's words go to who may read its conversation, and to no member fenced off it", async () => {
    const { store, row, services } = await page({
        over: {
            agents: unstubbed<Services["agents"]>("agents", { entry: (id) => (id === "a-nightly-1" ? conversationEntry({ id, identity: { origin: { automationId: "nightly", provider: "schedule" } } }) : undefined) }),
        },
    });
    await store("nightly");
    const run = { at: 1, outcome: "completed" as const, conversationId: "a-nightly-1" };
    await services.automations.recordRun("nightly", { ...run, said: "Paid Northwind 4,200 EUR." });
    expect((await row("nightly"))?.runs).toEqual([{ ...run, said: "Paid Northwind 4,200 EUR." }]);
    const fenced = personActor({ email: "sam@example.com", tier: "writer", areas: ["docs"], methods: ["google"] });
    expect((await row("nightly", fenced))?.runs).toEqual([run]);
});
