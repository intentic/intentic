import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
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
import { automationRevision, fileAutomationsStore } from "./automations-store.js";
import { installWatchKinds } from "./watch/watch-kinds.testing.js";

// Run now's REFUSALS, which are the half a by-hand fire can get wrong without anyone noticing: the fire it
// does perform is the e2e suite's (it wants a real daemon behind it). Only the manifest is touched on these
// paths, so the fake stops there.
const fakeServices = (root: string): Services =>
    unstubbed<Services>("services", {
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
    });

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/automations" };

// A new agent runs on its job's rung of the model ladder (automation-rung.ts): a fixture names none, so it goes on Medium.
const automation = (id: string, trigger: Automation["trigger"]): Automation => ({
    id,
    trigger,
    prompt: `wake:${id}`,
    enabled: true,
});

// A schedule's promise is a wall clock, not an epoch: the epoch moves with the date, "20:43 in Warsaw" does not.
const wallClockIn = (tz: string, at: number): string =>
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(at);

test("run now refuses a chat listener: by hand there is no message, which is the whole thing it handles", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "routes-")));
    await services.automations.upsert(automation("chat", { kind: "listener", provider: "discord" }));
    const routes = createAutomationsRoutes(services);
    /* Firing this by hand could only wake an agent told to handle the events riding with it and handed none. */
    await expect(call(routes.run, { id: "chat" }, { context })).rejects.toThrow(/real message/);
    expect((await services.automations.get("chat"))?.runs).toEqual([]);
});

test("run now still refuses an automation that isn't there at all", async () => {
    const services = fakeServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    await expect(call(routes.run, { id: "ghost" }, { context })).rejects.toThrow(/no automation/);
});

// Sender rules need a source that vouches for `author.id`; the catalogue says which do. Of the daemon's own sources only
// s2s declares one (a contact's verified address, 2026-11-27), so with an empty extensions dir every other listener
// refuses them.
const catalogServices = (root: string, overrides: Partial<Services> = {}): Services =>
    unstubbed<Services>("services", {
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async (): Promise<Capability[]> => [] }),
        // Read by the cron half of upsert: "has a next run" is only answerable against a clock, so the route resolves
        // the zone the schedule would fire in before judging it.
        // Kept, since a save places its automation's job there (`roleSetups`).
        sandboxSettings: memorySettingsStore(),
        guardrails: guardrailsAt(),
        config: { ...testConfig, extensionsDir: join(root, "extensions") },
        // Reached only once a write gets PAST the refusals: a stored automation has its door reconciled, and the
        // listener reconcile that follows it logs rather than throws.
        doorTokens: unstubbed<Services["doorTokens"]>("doorTokens", { ensure: async () => "token", remove: async () => {} }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
        ...overrides,
    });

// The one fake that lets a fire actually START and then stop on its own: the owner refuses clock-started wakes, so
// `runFire` records a skipped run and returns before anything reaches a provider.
const deniedServices = (root: string): Services =>
    unstubbed<Services>("services", {
        automations: fileAutomationsStore(join(root, "automations.json"), join(root, "automation-runs.json")),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse({}),
        }),
        guardrails: guardrailsAt({ items: { "work.starts:schedule": "never" } }),
        blocks: memoryBlocks(),
        turnJournal: unstubbed<Services["turnJournal"]>("turnJournal", { recordFire: async () => {}, clearFire: async () => {} }),
    });

const senders: Automation["senders"] = { rules: [{ ids: ["u1"] }], others: "ignore" };

test("upsert refuses sender rules on a trigger nobody sends: a schedule", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    const nightly = { ...automation("nightly", { kind: "schedule", cron: "0 3 * * *" }), senders };
    await expect(call(routes.upsert, nightly, { context })).rejects.toThrow(/listens for messages/);
    expect(await services.automations.get("nightly")).toBeUndefined();
});

// A name nobody carries would run every fire with no tools and no accounts, silently: refused while it can still be
// changed. A built-in is always there, and a card that exists is taken.
test("upsert refuses a role nobody carries, and takes a built-in or a card that exists", async () => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    const services = unstubbed<Services>("services", {
        ...catalogServices(root),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [{ id: "marketing", capabilities: [] }] }),
    });
    const routes = createAutomationsRoutes(services);
    const nightly = automation("nightly", { kind: "schedule", cron: "0 3 * * *" });
    await expect(call(routes.upsert, { ...nightly, actsAs: "reddit-writer" }, { context })).rejects.toThrow(/no role is called "reddit-writer"/);
    expect(await services.automations.get("nightly")).toBeUndefined();
    for (const actsAs of ["full-access", "no-accounts", "marketing"]) {
        await call(routes.upsert, { ...nightly, actsAs }, { context });
        expect((await services.automations.get("nightly"))?.actsAs).toBe(actsAs);
    }
});

// A moment already gone is not a schedule. The tick fires an overdue one-time wake rather than dropping it, so an
// automation arming one would go off on the spot, which is nobody's idea of "at 3pm".
test("upsert refuses a one-time wake whose moment has passed, and takes a future one", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    const gone = automation("dentist", { kind: "once", at: Date.now() - 60_000 });
    await expect(call(routes.upsert, gone, { context })).rejects.toThrow(/already passed/);
    expect(await services.automations.get("dentist")).toBeUndefined();

    const soon = automation("dentist", { kind: "once", at: Date.now() + 3_600_000 });
    await call(routes.upsert, soon, { context });
    expect((await services.automations.get("dentist"))?.trigger).toEqual(soon.trigger);
});

test("the switch cannot re-arm a spent one-time wake; its moment has to be moved first", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    // As the scheduler leaves one it has fired: switched off, with its moment behind it.
    await services.automations.upsert({ ...automation("dentist", { kind: "once", at: Date.now() - 60_000 }), enabled: false });
    await expect(call(routes.setEnabled, { id: "dentist", enabled: false }, { context })).resolves.toEqual({ ok: true });
    await expect(call(routes.setEnabled, { id: "dentist", enabled: true }, { context })).rejects.toThrow(/already passed/);
    expect((await services.automations.get("dentist"))?.enabled).toBe(false);

    // A moment still ahead arms without complaint, which is what says the refusal reads the clock the right way round.
    await services.automations.upsert({ ...automation("standup", { kind: "once", at: Date.now() + 3_600_000 }), enabled: false });
    await expect(call(routes.setEnabled, { id: "standup", enabled: true }, { context })).resolves.toEqual({ ok: true });
    expect((await services.automations.get("standup"))?.enabled).toBe(true);
});

// The sandbox's word that it switched an automation off for failing is its own, as who made it is: a save cannot claim
// it, an edit that leaves the automation off keeps it, and the switch turning it back on ends it.
test("a save neither claims nor drops the sandbox's switch-off for failing, and the switch back on ends it", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    const nightly = automation("nightly", { kind: "schedule", cron: "0 3 * * *" });
    const mark = { at: 1, failures: 3 };
    await call(routes.upsert, { ...nightly, enabled: false, quarantined: mark }, { context });
    expect(Object.keys((await services.automations.get("nightly")) ?? {})).not.toContain("quarantined");

    // As quarantineIfSpinning leaves one, then fixed by hand and saved still off.
    await services.automations.setEnabled("nightly", true);
    await services.automations.setEnabled("nightly", false, mark);
    await call(routes.upsert, { ...nightly, prompt: "fixed", enabled: false }, { context });
    const edited = await services.automations.get("nightly");
    expect(edited?.prompt).toBe("fixed");
    expect(edited?.quarantined).toEqual(mark);

    await expect(call(routes.setEnabled, { id: "nightly", enabled: true }, { context })).resolves.toEqual({ ok: true });
    expect(Object.keys((await services.automations.get("nightly")) ?? {})).not.toContain("quarantined");
});

// "Fires once" has to survive the play button too, or pressing it on a reminder delivers it now AND again at its
// moment. The fire it starts is admitted and then refused by the workspace's own admission floor, which is how this
// test watches the retirement without a real agent turn behind it.
test("run now retires a one-time wake exactly as its own moment would have", async () => {
    const services = deniedServices(mkdtempSync(join(tmpdir(), "routes-")));
    await services.automations.upsert(automation("dentist", { kind: "once", at: Date.now() + 3_600_000 }));
    const routes = createAutomationsRoutes(services);
    await call(routes.run, { id: "dentist" }, { context });
    // Retired before the fire is even dispatched, which is what makes a second fire impossible rather than unlikely.
    expect((await services.automations.get("dentist"))?.enabled).toBe(false);
    // The fire itself is detached and outlives the request; the floor is what stopped it, and that reaches the record.
    await waitFor(async () => expect((await services.automations.get("dentist"))?.runs).toHaveLength(1), SETTLES);
    expect((await services.automations.get("dentist"))?.runs[0]?.outcome).toBe("skipped");
});

// THE REPORTED BUG, pinned at the seam it crossed. The dialog turns "20:43" into `43 20 * * *` and sends it; the
// daemon runs in a UTC container. Evaluated bare, that cron means 20:43 UTC — 22:43 in Warsaw — so a schedule set for
// the evening read as two hours away, and every screen showed a plausible number for the wrong moment.
test("a schedule fires on the wall clock of its own zone, not the container's", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    // Through the schema rather than cast: a zone this repo cannot resolve should fail the fixture, not the assertion.
    const tz = ZoneSchema.parse("Europe/Warsaw");
    await call(routes.upsert, automation("evening", { kind: "schedule", cron: "43 20 * * *", tz }), { context });

    const { automations } = await call(routes.list, {}, { context });
    const nextRun = automations.find((a) => a.id === "evening")?.nextRun;
    expect(nextRun).toEqual(expect.any(Number));
    // Asserted as a wall clock IN THAT ZONE rather than as an epoch, since the epoch is what changes with the date and
    // the wall clock is the promise: 20:43 in Warsaw, whatever the container thinks the hour is.
    expect(wallClockIn(tz, nextRun as number)).toBe("20:43");
    // And it is NOT 20:43 UTC, which is the answer the bug gave and the one an unzoned croner still would.
    expect(wallClockIn("UTC", nextRun as number)).not.toBe("20:43");
});

// The sandbox setting is the default behind an automation that names no zone of its own; without it a bare cron falls
// back to the container's UTC, which is the same bug with one fewer place to look.
test("an automation with no zone of its own follows the sandbox's setting", async () => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    // An override rather than a spread: spreading the unstubbed fake drops every service it would have answered for.
    const services = catalogServices(root, {
        sandboxSettings: memorySettingsStore({ timezone: "Asia/Tokyo" }),
    });
    const routes = createAutomationsRoutes(services);
    await call(routes.upsert, automation("morning", { kind: "schedule", cron: "15 9 * * *" }), { context });

    const { automations } = await call(routes.list, {}, { context });
    const nextRun = automations.find((a) => a.id === "morning")?.nextRun;
    expect(nextRun).toEqual(expect.any(Number));
    expect(wallClockIn("Asia/Tokyo", nextRun as number)).toBe("09:15");
});

test("upsert refuses a cron that parses but can never come round", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    // A real date croner accepts as a pattern, and one that is simply not a date: both parse, neither ever fires, and
    // both used to store as an automation that reads armed and never runs.
    await expect(call(routes.upsert, automation("past", { kind: "schedule", cron: "2020-01-01T00:00:00" }), { context })).rejects.toThrow(
        /no next run/,
    );
    await expect(call(routes.upsert, automation("nonsense", { kind: "schedule", cron: "2026-02-30T10:00:00" }), { context })).rejects.toThrow(
        /no next run/,
    );
    await expect(call(routes.upsert, automation("garbage", { kind: "schedule", cron: "every friday" }), { context })).rejects.toThrow(/invalid cron/);
    expect(await services.automations.get("past")).toBeUndefined();
});

test("upsert refuses sender rules on a source that does not identify who is writing: the daemon's own CI", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    const guest = { ...automation("guest", { kind: "listener", provider: "ci" }), senders };
    await expect(call(routes.upsert, guest, { context })).rejects.toThrow(/does not identify who is writing/);
    expect(await services.automations.get("guest")).toBeUndefined();
});

// (2026-11-27) The s2s source's event types carry a dot, as the messages wire names them, and its sender is the
// contact's address, which the daemon verified: both pass upsert, and an event type it does not carry is refused.
test("upsert takes an s2s trigger narrowed to a dotted event type and to a contact's address, and refuses an event s2s lacks", async () => {
    const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    const trigger: Automation["trigger"] = { kind: "listener", provider: "s2s", channelId: "ops.acme.example", eventType: "contact.request" };
    const fromOps: Automation["senders"] = { rules: [{ ids: ["ops.acme.example"] }], others: "ignore" };

    await call(routes.upsert, { ...automation("requests", trigger), senders: fromOps }, { context });
    await expect(
        call(routes.upsert, automation("underscored", { kind: "listener", provider: "s2s", eventType: "contact_request" }), { context }),
    ).rejects.toThrow('provider "s2s" has no event type "contact_request"');

    expect((await services.automations.list()).map((saved) => [saved.id, saved.trigger, saved.senders])).toEqual([["requests", trigger, fromOps]]);
});

// A door file this build cannot read is refused rather than re-minted (auth/tokens/door-tokens.ts). An operator's list
// still loads, each row without its URL as a viewer sees it, and a save that would mint one answers CONFLICT naming the
// file, the answer these routes give every file they cannot read.
test("a door file that cannot be read costs the rows their URLs, not the list, and a save answers CONFLICT", async () => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    const doorsPath = join(root, "doors.json");
    writeFileSync(doorsPath, "{ this is not json");
    const services = unstubbed<Services>("services", {
        ...catalogServices(root),
        doorTokens: fileDoorTokens(doorsPath),
        auth: undefined,
    });
    const routes = createAutomationsRoutes(services);
    await services.automations.upsert(automation("deploy", { kind: "event" }));

    const listed = await call(routes.list, undefined, { context });
    expect(listed.automations.map((row) => [row.id, row.webhookToken])).toEqual([["deploy", undefined]]);

    await expect(call(routes.upsert, automation("deploy", { kind: "event" }), { context })).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining("doors.json could not be read by this build"),
    });
    await expect(call(routes.rotateToken, { id: "deploy" }, { context })).rejects.toMatchObject({ code: "CONFLICT" });
});

// Watches: the rules across fields the schema cannot state one field at a time, refused before anything is written.
const watchServices = (root: string, conversations: readonly string[] = []): Services =>
    unstubbed<Services>("services", {
        ...catalogServices(root),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: (id) => (conversations.includes(id) ? ({ id } as ReturnType<Services["agents"]["entry"]>) : undefined),
        }),
    });

const watching = (id: string, extra: Partial<Automation>): Automation => ({
    ...automation(id, { kind: "schedule", cron: "17 */6 * * *" }),
    ...extra,
});

test("a watch is refused two checks at once, a change with nothing to compare, and a source that could never be read", async () => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    await installWatchKinds(join(root, "extensions"));
    const services = watchServices(root);
    const routes = createAutomationsRoutes(services);
    const npm = { kind: "npm", package: "bun", range: ">=1.4.3" };
    await expect(call(routes.upsert, watching("both", { guard: "true", source: npm }), { context })).rejects.toThrow(/not both/);
    await expect(call(routes.upsert, watching("nothing", { fireOn: "change" }), { context })).rejects.toThrow(/needs a check to compare/);
    // The kind's declared fields are what a source is held to: one it requires missing. npm and github-release keep the
    // shape they were released with on the wire (watch-sources.ts), which drops a parameter it does not name, as it always did.
    await call(routes.upsert, watching("vague", { source: { kind: "npm", package: "bun", version: "soon" } }), { context });
    expect((await services.automations.get("vague"))?.source).toEqual({ kind: "npm", package: "bun" });
    // Refused by the released shape itself, before the declaration is read.
    await expect(call(routes.upsert, watching("nameless", { source: { kind: "github-release" } }), { context })).rejects.toThrow("Input validation failed");
    await expect(call(routes.upsert, watching("pypi", { source: { kind: "pypi", package: "x" } }), { context })).rejects.toThrow(
        'no installed extension serves the "pypi" watch kind',
    );
    await expect(call(routes.upsert, watching("page", { source: { kind: "url", url: "ftp://x.dev/" } }), { context })).rejects.toThrow(
        "a watched page must be an http or https address",
    );
    await expect(call(routes.upsert, watching("late", { source: npm, expiresAt: Date.now() - 1_000 }), { context })).rejects.toThrow(
        /end date has already passed/,
    );
    // Only the npm watch whose stray parameter was dropped was saved; every refusal above stored nothing.
    expect((await services.automations.list()).map((stored) => stored.id)).toEqual(["vague"]);
});

test("a conversation target needs its conversation, and neither it nor a notification is placed on a rung", async () => {
    const root = mkdtempSync(join(tmpdir(), "routes-"));
    await installWatchKinds(join(root, "extensions"));
    const services = watchServices(root, ["rapid-ridge"]);
    const routes = createAutomationsRoutes(services);
    const bun = watching("bun", { source: { kind: "npm", package: "bun", range: ">=1.4.3" }, until: "first-fire" });
    await expect(call(routes.upsert, { ...bun, target: { kind: "conversation", conversationId: "gone" } }, { context })).rejects.toThrow(
        /no conversation gone/,
    );
    await call(routes.upsert, { ...bun, target: { kind: "conversation", conversationId: "rapid-ridge" }, setup: "high" }, { context });
    await call(routes.upsert, { ...bun, id: "bun-notify", target: { kind: "notify" } }, { context });
    expect((await services.automations.list()).map((saved) => saved.id).toSorted()).toEqual(["bun", "bun-notify"]);
    expect((await services.automations.get("bun"))?.setup).toBeUndefined();
    expect((await services.sandboxSettings.get()).roleSetups).toBeUndefined();
});

// (2026-12-20) A new agent runs on its job's rung of the model ladder, kept with the Jobs page's placements, never in
// the automation's own record (automation-rung.ts).
describe("where a new agent runs", () => {
    const nightly = automation("nightly", { kind: "schedule", cron: "0 3 * * *" });
    const listedSetup = async (routes: ReturnType<typeof createAutomationsRoutes>, id = "nightly") =>
        (await call(routes.list, undefined, { context })).automations.find((entry) => entry.id === id)?.setup;

    test("is Medium for a new one naming no rung, without writing a placement a sandbox that never placed its jobs reads anyway", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, nightly, { context });
        expect(await listedSetup(routes)).toBe("medium");
        expect((await services.sandboxSettings.get()).roleSetups).toBeUndefined();
    });

    test("is the rung a save names, written beside every other job's place, and the list reads it back", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, { ...nightly, setup: "high" }, { context });
        expect(await listedSetup(routes)).toBe("high");
        const { roleSetups } = await services.sandboxSettings.get();
        expect(roleSetups?.["automation-nightly"]).toBe("high");
        // The sandbox's own jobs are written down where they ran, so placing this one moved nothing else.
        expect(roleSetups?.["commit-message"]).toBe("low");
        expect((await services.automations.get("nightly"))?.setup).toBeUndefined();
        // An edit naming none leaves it where the Jobs page has it.
        await call(routes.upsert, { ...nightly, prompt: "sweep twice" }, { context });
        expect(await listedSetup(routes)).toBe("high");
    });

    test("refuses a rung that is not there", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await expect(call(routes.upsert, { ...nightly, setup: "setup-9" }, { context })).rejects.toThrow(/no rung of the model ladder called "setup-9"/);
        expect(await services.automations.get("nightly")).toBeUndefined();
    });

    test("stays on none for one the Jobs page took off every rung, until a save names one", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")), { sandboxSettings: memorySettingsStore({ roleSetups: { "commit-message": "low" } }) });
        const routes = createAutomationsRoutes(services);
        await services.automations.upsert(nightly);
        await call(routes.upsert, { ...nightly, prompt: "sweep twice" }, { context });
        expect(await listedSetup(routes)).toBeUndefined();
        await call(routes.upsert, { ...nightly, setup: "low" }, { context });
        expect(await listedSetup(routes)).toBe("low");
    });

    test("is the rung already holding a list of models a save sends, or a new one named for the automation, and the record keeps neither list nor account", async () => {
        const opus = { provider: "claude" as const, model: "claude-opus-5-5", effort: "high" };
        const devin = { provider: "devin" as const, model: "swe-2-flash-medium" };
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")), {
            sandboxSettings: memorySettingsStore({ modelSetups: [{ id: "high", pins: [opus] }], roleSetups: { "commit-message": "low" } }),
        });
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, { ...nightly, models: [opus] }, { context });
        expect(await listedSetup(routes)).toBe("high");
        await call(routes.upsert, { ...automation("x-grow", { kind: "schedule", cron: "0 9 * * *" }), models: [devin], account: "devin-2" }, { context });
        expect(await listedSetup(routes, "x-grow")).toBe("setup-1");
        expect((await services.sandboxSettings.get()).modelSetups.at(-1)).toEqual({ id: "setup-1", name: "x-grow", pins: [{ ...devin, account: "devin-2" }] });
        const stored = await services.automations.get("x-grow");
        expect(stored?.models).toBeUndefined();
        expect(stored?.account).toBeUndefined();
    });

    test("is, for a list stored before rungs, the rung the daemon's start moves it onto, once", async () => {
        const opus = { provider: "claude" as const, model: "claude-opus-5-5", effort: "high" };
        const devin = { provider: "devin" as const, model: "swe-2-flash-medium" };
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")), {
            sandboxSettings: memorySettingsStore({ modelSetups: [{ id: "high", pins: [opus] }] }),
            logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {} }),
        });
        await services.automations.upsert({ ...nightly, models: [opus] });
        await services.automations.upsert({ ...automation("x-grow", { kind: "schedule", cron: "0 9 * * *" }), models: [devin, opus] });
        await services.automations.upsert({ ...automation("ping", { kind: "schedule", cron: "0 9 * * *" }), target: { kind: "notify" }, models: [devin] });
        await moveOwnListsOntoRungs(services);
        const routes = createAutomationsRoutes(services);
        expect(await listedSetup(routes)).toBe("high");
        expect(await listedSetup(routes, "x-grow")).toBe("setup-1");
        const settings = await services.sandboxSettings.get();
        expect(settings.modelSetups.at(-1)).toEqual({ id: "setup-1", name: "x-grow", pins: [devin, opus] });
        // Placing them wrote every other job down where it ran.
        expect(settings.roleSetups?.["commit-message"]).toBe("low");
        expect((await services.automations.get("x-grow"))?.models).toBeUndefined();
        // One that starts no agent spends no models of its own, and is left as it was.
        expect((await services.automations.get("ping"))?.models).toEqual([devin]);
        await moveOwnListsOntoRungs(services);
        expect((await services.sandboxSettings.get()).modelSetups).toHaveLength(2);
    });

    test("is, while the ladder has no room, the list it already runs on: an edit of something else keeps it, a new list is refused", async () => {
        const opus = { provider: "claude" as const, model: "claude-opus-5-5", effort: "high" };
        const devin = { provider: "devin" as const, model: "swe-2-flash-medium" };
        const full = Array.from({ length: 20 }, (_, index) => ({ id: `setup-${String(index + 1)}`, pins: [{ ...opus, effort: `e${String(index)}` }] }));
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")), {
            sandboxSettings: memorySettingsStore({ modelSetups: full, roleSetups: {} }),
            logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {} }),
        });
        await services.automations.upsert({ ...nightly, models: [devin], account: "devin-2" });
        await moveOwnListsOntoRungs(services);
        expect((await services.automations.get("nightly"))?.models).toEqual([devin]);
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, { ...nightly, prompt: "sweep twice", models: [devin], account: "devin-2" }, { context });
        const kept = await services.automations.get("nightly");
        expect([kept?.prompt, kept?.models, kept?.account]).toEqual(["sweep twice", [devin], "devin-2"]);
        expect(await listedSetup(routes)).toBeUndefined();
        await expect(call(routes.upsert, { ...nightly, models: [devin, opus] }, { context })).rejects.toThrow(/already has 20 rungs/);
        // Naming a rung moves it there, and the list goes.
        await call(routes.upsert, { ...nightly, setup: "setup-3" }, { context });
        expect(await listedSetup(routes)).toBe("setup-3");
        expect((await services.automations.get("nightly"))?.models).toBeUndefined();
        expect((await services.sandboxSettings.get()).modelSetups).toHaveLength(20);
    });

    test("is forgotten with the automation", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")), { sandboxSettings: memorySettingsStore({ roleSetups: {} }) });
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, { ...nightly, setup: "high" }, { context });
        expect((await services.sandboxSettings.get()).roleSetups).toEqual({ "automation-nightly": "high" });
        await call(routes.remove, { id: "nightly" }, { context });
        expect((await services.sandboxSettings.get()).roleSetups).toEqual({});
    });
});

test("an automation that listens for messages only ever starts an agent, and one nobody is waiting on may tell anybody", async () => {
    const services = watchServices(mkdtempSync(join(tmpdir(), "routes-")));
    const routes = createAutomationsRoutes(services);
    await expect(
        call(routes.upsert, { ...automation("chat", { kind: "listener", provider: "s2s" }), target: { kind: "notify" } }, { context }),
    ).rejects.toThrow(/can only start an agent/);
    for (const provider of ["ci", "phone"]) {
        await call(routes.upsert, { ...automation("told", { kind: "listener", provider }), target: { kind: "notify" } }, { context });
        expect((await services.automations.get("told"))?.target).toEqual({ kind: "notify" });
    }
});

test("a person's assistant is told only while they have access here that runs agents", async () => {
    const services = unstubbed<Services>("services", {
        ...watchServices(mkdtempSync(join(tmpdir(), "routes-"))),
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
        ownerEmail: async () => "owner@example.com",
        members: unstubbed<Services["members"]>("members", {
            list: async () => [
                { email: "sam@example.com", tier: "guest", agents: "home" },
                { email: "lee@example.com", tier: "guest", agents: "off" },
            ],
        }),
    });
    const routes = createAutomationsRoutes(services);
    const told = (member: string) => ({ ...automation("told", { kind: "listener", provider: "phone" }), target: { kind: "assistant" as const, member } });
    for (const member of ["stranger@example.com", "lee@example.com"]) {
        await expect(call(routes.upsert, told(member), { context })).rejects.toThrow(/no assistant of theirs/);
    }
    await call(routes.upsert, told("sam@example.com"), { context });
    expect((await services.automations.get("told"))?.target).toEqual({ kind: "assistant", member: "sam@example.com" });
});

// Every setting on an automation's page saves it whole (sandbox-contract schemas/revisions.ts): a save names the revision
// the list gave, and an automation that moved since (another window's edit, the sandbox switching it off for failing) is
// refused with how it now stands, nothing written. A save naming none is taken as every save before revisions was.
describe("a save made from the revision the list gave", () => {
    const nightly = automation("nightly", { kind: "schedule", cron: "0 3 * * *" });
    const listed = async (routes: ReturnType<typeof createAutomationsRoutes>) =>
        (await call(routes.list, undefined, { context })).automations.find((entry) => entry.id === "nightly");

    test("is written, and answers the revision the list then reads", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, nightly, { context });
        const read = await listed(routes);
        const saved = await call(routes.upsert, { ...nightly, prompt: "sweep twice", revision: read?.revision }, { context });
        expect(saved).toEqual({ ok: true, revision: (await listed(routes))?.revision });
        expect(saved.revision).not.toBe(read?.revision);
        expect((await services.automations.get("nightly"))?.prompt).toBe("sweep twice");
    });

    test("is refused with the automation as it stands once the sandbox switched it off, and keeps it off", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, nightly, { context });
        const read = await listed(routes);
        const mark = { at: 1, failures: 3 };
        await services.automations.setEnabled("nightly", false, mark);
        const stale = await call(routes.upsert, { ...nightly, prompt: "sweep twice", revision: read?.revision }, { context }).catch((error: unknown) => error);
        expect(stale).toMatchObject({
            status: 409,
            data: { reason: "stale", current: { ...nightly, enabled: false, quarantined: mark, revision: (await listed(routes))?.revision } },
        });
        const kept = await services.automations.get("nightly");
        expect(kept).toMatchObject({ prompt: nightly.prompt, enabled: false, quarantined: mark });
        // Its runs are no part of it: a run landing moves no revision, so it never refuses a save.
        await services.automations.recordRun("nightly", { at: 2, outcome: "skipped" });
        expect((await listed(routes))?.revision).toBe(automationRevision(kept ?? nightly));
    });

    test("naming none writes it whole over whatever it holds, as a save always did", async () => {
        const services = catalogServices(mkdtempSync(join(tmpdir(), "routes-")));
        const routes = createAutomationsRoutes(services);
        await call(routes.upsert, nightly, { context });
        await services.automations.setEnabled("nightly", false);
        await call(routes.upsert, { ...nightly, prompt: "sweep twice" }, { context });
        expect(await services.automations.get("nightly")).toMatchObject({ prompt: "sweep twice", enabled: true });
    });
});
