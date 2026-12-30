import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { createApp } from "../app.js";
import { guardrailsFake } from "../guardrails/guardrails.testing.js";
import { clientFor } from "../harness/route-client.testing.js";
import { inertAudit, services } from "../harness/route-services.testing.js";
import { memoryRolesStore, memorySettingsStore } from "../harness/route-stores.testing.js";
import { fileGpuPause } from "../hosts/gpu/gpu-pause.js";

const REASON = "rog reported a GPU reset at 2026-11-02T19:30:49Z (LiveKernelEvent 141).";

const sandbox = async (pausedFor?: string) => {
    const gpuPause = fileGpuPause(mkdtempSync(join(tmpdir(), "settings-routes-")));
    await gpuPause.set(pausedFor);
    const sandboxSettings = memorySettingsStore({ chatPages: false });
    const audit = inertAudit();
    const guardrails = await guardrailsFake();
    const client = clientFor(createApp(services({ gpuPause, sandboxSettings, audit, guardrails })));
    return { client, guardrails, gpuPause, sandboxSettings, changed: () => audit.recorded.map((event) => event.details?.["changed"]) };
};

test("a change is sent as its fields: the others stay, and the audit trail names what changed", async () => {
    const { client, sandboxSettings, changed } = await sandbox();
    await client.settings.patch({ agentRetentionDays: 7 });
    expect(await sandboxSettings.get()).toEqual(SandboxSettingsSchema.parse({ chatPages: false, agentRetentionDays: 7 }));
    expect(changed()).toEqual([[{ key: "agentRetentionDays", from: SandboxSettingsSchema.parse({}).agentRetentionDays, to: 7 }]]);
});

// (2026-12-21) The pause is no setting any more, and every editor and phone still reads and clears it as one.
test("a GPU pause is read with the settings, stands through a save that says it or says nothing of the GPU, and ends with one that leaves it out", async () => {
    const { client, gpuPause, sandboxSettings } = await sandbox(REASON);
    const read = await client.settings.get();
    expect(read.gpu).toEqual({ shells: "on-request", pausedFor: REASON });

    await client.settings.set({ ...read, chatPages: true });
    await client.settings.patch({ agentRetentionDays: 7 });
    await client.settings.patch({ gpu: { shells: "all", pausedFor: REASON } });
    expect(await gpuPause.reason()).toBe(REASON);
    expect((await sandboxSettings.get()).gpu).toEqual({ shells: "all" });

    await client.settings.patch({ gpu: { shells: "all" } });
    expect(await gpuPause.reason()).toBeUndefined();
    expect((await client.settings.get()).gpu).toEqual({ shells: "all" });
});

// (2026-12-22) A phone's app and a tab already open still read `nightHours` for the board's moon, and write it back.
test("a copy from before whenAway reads it as night hours, and what it moves there moves whenAway", async () => {
    const { client, sandboxSettings, changed } = await sandbox();
    await client.settings.patch({ whenAway: { carryOn: true, afterMinutes: 60, questions: "decide" } });
    const read = await client.settings.get();
    expect(read.nightHours).toMatchObject({ daily: true, questions: "decide" });
    expect(read.nightHours?.asleepSince).toBeUndefined();

    // "I'm leaving", from a phone: the wait the owner chose stays.
    const leftAt = 1_780_000_000_000;
    await client.settings.set({ ...read, nightHours: { ...read.nightHours!, asleepSince: leftAt } });
    expect((await sandboxSettings.get()).whenAway).toEqual({ carryOn: true, afterMinutes: 60, leftAt });
    const left = await client.settings.get();
    expect(left.nightHours?.asleepSince).toBe(leftAt);
    // An editor from before compares what it sent with this as text, in the order the setting was stored in.
    expect(Object.keys(left.whenAway)).toEqual(["carryOn", "afterMinutes", "questions", "leftAt"]);

    // A save about something else writes the night back as it was read, and moves nothing.
    await client.settings.set({ ...left, chatPages: true });
    expect((await sandboxSettings.get()).whenAway.leftAt).toBe(leftAt);

    const { asleepSince: _back, ...awake } = left.nightHours!;
    await client.settings.patch({ nightHours: awake });
    expect((await sandboxSettings.get()).whenAway).toEqual({ carryOn: true, afterMinutes: 60 });
    // Never stored under its old name, nor named in the trail by it.
    expect(await sandboxSettings.get()).not.toHaveProperty("nightHours");
    expect(changed().flat()).not.toContainEqual(expect.objectContaining({ key: expect.stringContaining("nightHours") }));
});

// What a question gets then is the guardrails' to say (2026-12-24): served with the setting, for every reader that draws
// it there, and never kept from a save.
test("what a question gets while the owner is away is read off the guardrails, and a save cannot say otherwise", async () => {
    const { client, guardrails, sandboxSettings } = await sandbox();
    expect((await client.settings.get()).whenAway.questions).toBe("decide");
    await guardrails.update((current) => ({ ...current, useCases: { "agents.nightQuestions": "queue" } }));
    const read = await client.settings.get();
    expect(read.whenAway.questions).toBe("defer");
    expect(read.nightHours?.questions).toBe("defer");

    await client.settings.patch({ whenAway: { ...read.whenAway, questions: "decide", afterMinutes: 45 } });
    expect((await sandboxSettings.get()).whenAway).toEqual({ carryOn: true, afterMinutes: 45 });
    expect((await client.settings.get()).whenAway.questions).toBe("defer");
});

// (2026-12-30) One name for the whole sandbox until then: a phone's app and a tab already open still listen for it.
test("the name to call is the first a role has, served with the voice settings and never stored in them", async () => {
    const sandboxSettings = memorySettingsStore();
    const roles = memoryRolesStore([
        { id: "quiet", capabilities: [] },
        { id: "max", capabilities: [], wakeWord: "Max" },
        { id: "teni", capabilities: [], wakeWord: "Teni" },
    ]);
    const client = clientFor(createApp(services({ sandboxSettings, roles, audit: inertAudit(), guardrails: await guardrailsFake() })));
    const { voice } = await client.settings.get();
    expect(voice.wake).toEqual({ word: "Max" });

    await client.settings.patch({ voice: { ...voice, wake: { word: "Leon" }, voices: { en: "kokoro/am_michael" } } });
    expect((await sandboxSettings.get()).voice).toMatchObject({ voices: { en: "kokoro/am_michael" } });
    expect((await sandboxSettings.get()).voice).not.toHaveProperty("wake");
    expect((await client.settings.get()).voice.wake).toEqual({ word: "Max" });
});
