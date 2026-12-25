import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { PrivacyShieldPolicySchema } from "@intentic/sandbox-contract/schemas/privacy";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { createApp } from "../app.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { createLogger } from "../logger.js";
import { filePrivacyPolicy } from "../privacy/privacy-policy.js";
import { fileSandboxSettingsStore } from "../settings/settings-store.js";
import { testConfig } from "../env.config.testing.js";
import { createGuardrailsService } from "../guardrails/guardrails-service.js";
import { memoryGuardrails } from "../guardrails/guardrails.testing.js";
import { createPinDriftReporter, guardrailsPins, pinned, privacyPin, privacyPinRefusal, settingsPin, settingsPinRefusal } from "./org-pins.js";
import { createOrgPolicyHolder } from "../org/org-policy.js";

/* AN ORGANISATION'S PINNED SETTINGS, held on what the daemon READS: a settings file, a privacy policy or the owner's
 * guardrails edited looser outside the routes changes nothing the daemon acts on and is recorded once (the first two are
 * written back pinned); a save through the routes that would undo a pin is refused; a personal sandbox reads its files
 * as they are. */

const policy = (preset: readonly string[], version = 1): OrgPolicy => ({ orgId: "org-1", orgName: "Urząd Gminy", version, sections: {}, preset: [...preset] });

// A settings file as an agent's shell might leave it: transcripts kept forever, reads left out of the audit trail.
const LOOSE = SandboxSettingsSchema.parse({ retention: { transcriptDays: 0 } });

// Guardrails as a root agent's shell might leave them under the auth root: Comfort, e-mail sent without a hold, and one
// provider's subagents started after outside content without asking.
const LOOSE_GUARDRAILS = GuardrailsSchema.parse({ items: { "outward.actions:imap.message.send": "allow", "agents.spawnAfterOutside:codex": "allow" } });

// The outward actions an IMAP sandbox's enabled extensions declare: what a pinned `actions` group holds. Asked for only
// when a policy pins that group.
const ACTION_KEYS = ["imap.message.send"];
const actionKeys = async (): Promise<readonly string[]> => ACTION_KEYS;

const holder = async (accepted: OrgPolicy | undefined) => {
    const orgPolicy = createOrgPolicyHolder({ authRoot: mkdtempSync(join(tmpdir(), "org-pins-")), logger: createLogger(testConfig) });
    if (accepted !== undefined) {
        await orgPolicy.accept(accepted);
    }
    return orgPolicy;
};

// What the drift reporter recorded, and the reporter.
const drifts = () => {
    const recorded: { readonly document: string; readonly items: readonly string[]; readonly org: string }[] = [];
    return { recorded, report: createPinDriftReporter({ logger: createLogger(testConfig), record: (event) => void recorded.push(event) }) };
};

// The file's own content, re-read until `done` says so or a hang bound passes: the write-back is not awaited by the read.
const settled = async <T>(read: () => T, done: (value: T) => boolean): Promise<T> => {
    for (let attempt = 0; attempt < 200; attempt++) {
        const value = read();
        if (done(value)) {
            return value;
        }
        // polling a file another promise writes, with a hang bound
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return read();
};

describe("pinning the preset", () => {
    it("applies only the groups the policy names, never loosens a stricter value, and pins once however often", () => {
        const outcome = pinned("settings", LOOSE, policy(["audit", "actions", "judge"]));
        expect(outcome.value.audit).toMatchObject({ retentionDays: 730, recordReads: true });
        // Retention is not pinned here, so forever stays forever; actions and the judge are the guardrails', not settings.
        expect(outcome.value.retention.transcriptDays).toBe(0);
        expect(outcome.loosened).toEqual(["audit.retentionDays", "audit.recordReads"]);
        expect(pinned("settings", outcome.value, policy(["audit", "actions", "judge"])).loosened).toEqual([]);
        // An office that already keeps its trail longer keeps its own.
        const stricter = SandboxSettingsSchema.parse({ audit: { retentionDays: 1000 } });
        expect(pinned("settings", stricter, policy(["audit"])).value.audit.retentionDays).toBe(1000);
    });

    it("hands a personal sandbox, and a policy pinning nothing, exactly what it was given", () => {
        expect(pinned("settings", LOOSE, undefined)).toMatchObject({ value: LOOSE, loosened: [] });
        expect(pinned("settings", LOOSE, policy([]))).toMatchObject({ value: LOOSE, loosened: [] });
        const off = PrivacyShieldPolicySchema.parse({ mode: "off" });
        expect(pinned("privacy", off, undefined, { nameModel: true })).toMatchObject({ value: off, loosened: [] });
        expect(pinned("guardrails", LOOSE_GUARDRAILS, undefined, { actionKeys: ACTION_KEYS })).toMatchObject({ value: LOOSE_GUARDRAILS, loosened: [] });
        expect(pinned("guardrails", LOOSE_GUARDRAILS, policy(["retention"]), { actionKeys: ACTION_KEYS })).toMatchObject({ value: LOOSE_GUARDRAILS, loosened: [] });
    });

    // (2026-12-24) Every hold is the guardrails' now: outward actions, what starts work, subagents after outside content and
    // the judge. In settings.json, which an agent writes, the first two were undone by one edit.
    it("holds the pinned use cases of the guardrails and every looser item of them, and keeps what is stricter", () => {
        const outcome = pinned("guardrails", LOOSE_GUARDRAILS, policy(["actions", "admission", "judge"]), { actionKeys: ACTION_KEYS });
        expect(outcome.value).toEqual({
            ...LOOSE_GUARDRAILS,
            useCases: { "agents.spawnAfterOutside": "ask", "outside.strangers": "ask", "sandbox.commands": "ask" },
            items: {
                "outward.actions:imap.message.send": "queue",
                "agents.spawnAfterOutside:codex": "ask",
                "work.starts:event": "ask",
                "work.starts:listener": "ask",
            },
        });
        expect(outcome.loosened).toEqual([
            "actionRules.imap.message.send",
            "actionRules.agents.spawn",
            "admission.event",
            "admission.listener",
            "admission.strangers",
            "commandJudge",
        ]);
        expect(pinned("guardrails", outcome.value, policy(["actions", "admission", "judge"]), { actionKeys: ACTION_KEYS }).loosened).toEqual([]);
        const refused = GuardrailsSchema.parse({
            useCases: { "outside.strangers": "never" },
            items: { "agents.spawnAfterOutside:codex": "never", "outward.actions:imap.*": "never" },
        });
        expect(pinned("guardrails", refused, policy(["actions", "admission"]), { actionKeys: ACTION_KEYS }).value).toMatchObject({
            useCases: { "outside.strangers": "never", "agents.spawnAfterOutside": "ask" },
            items: { "agents.spawnAfterOutside:codex": "never", "outward.actions:imap.*": "never" },
        });
        // Secure already holds each, save what the owner's own setup starts, which neither posture does.
        const secure = pinned("guardrails", GuardrailsSchema.parse({ posture: "secure" }), policy(["actions", "admission", "judge"]), { actionKeys: ACTION_KEYS });
        expect(secure.loosened).toEqual(["admission.event", "admission.listener"]);
    });

    it("pins the privacy shield on, and finds names by the model only where one is installed", () => {
        const off = PrivacyShieldPolicySchema.parse({ mode: "off", images: "allow" });
        const withoutModel = pinned("privacy", off, policy(["privacy"]));
        expect(withoutModel.value).toMatchObject({ mode: "on", images: "mask", names: "dictionary" });
        expect(withoutModel.loosened).toEqual(["privacy.mode", "privacy.images"]);
        expect(pinned("privacy", off, policy(["privacy"]), { nameModel: true }).value.names).toBe("model");
    });
});

describe("a settings file edited outside the routes", () => {
    it("reads pinned, is written back pinned, and is recorded once", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "org-pins-")), "settings.json");
        writeFileSync(path, JSON.stringify(LOOSE));
        const orgPolicy = await holder(policy(["actions", "retention", "judge"]));
        const { recorded, report } = drifts();
        const store = fileSandboxSettingsStore(path, settingsPin(orgPolicy, report));
        expect((await store.get()).retention.transcriptDays).toBe(90);
        // A program that reads the file itself (an extension's CLI) sees the pinned values once the write-back lands.
        const onDisk = await settled(
            () => SandboxSettingsSchema.parse(JSON.parse(readFileSync(path, "utf8"))),
            (file) => file.retention.transcriptDays === 90,
        );
        expect(onDisk).toMatchObject({ retention: { transcriptDays: 90 } });
        await store.get();
        expect(recorded).toEqual([
            {
                document: "settings",
                items: expect.arrayContaining(["retention.transcriptDays"]),
                org: "Urząd Gminy",
            },
        ]);
    });

    it("stores a write from anywhere but a person's save pinned, and leaves a personal sandbox's file as written", async () => {
        const dir = mkdtempSync(join(tmpdir(), "org-pins-"));
        const bound = fileSandboxSettingsStore(join(dir, "bound.json"), settingsPin(await holder(policy(["retention"])), drifts().report));
        await bound.set(LOOSE);
        expect(JSON.parse(readFileSync(join(dir, "bound.json"), "utf8"))).toMatchObject({ retention: { transcriptDays: 90 } });
        const personal = fileSandboxSettingsStore(join(dir, "personal.json"), settingsPin(await holder(undefined), drifts().report));
        await personal.set(LOOSE);
        expect((await personal.get()).retention.transcriptDays).toBe(0);
    });

    it("takes a new pin the moment the policy carrying it arrives", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "org-pins-")), "settings.json");
        writeFileSync(path, JSON.stringify(LOOSE));
        const orgPolicy = await holder(policy([]));
        const store = fileSandboxSettingsStore(path, settingsPin(orgPolicy, drifts().report));
        expect((await store.get()).retention.transcriptDays).toBe(0);
        await orgPolicy.accept(policy(["retention"], 2));
        expect((await store.get()).retention.transcriptDays).toBe(90);
    });
});

describe("the owner's guardrails edited outside the routes", () => {
    it("answer every gate pinned, are recorded once, and take a new pin at the next read", async () => {
        const orgPolicy = await holder(policy(["judge"]));
        const { recorded, report } = drifts();
        const store = memoryGuardrails(LOOSE_GUARDRAILS);
        const guardrails = createGuardrailsService({ store, pins: guardrailsPins(orgPolicy, report, actionKeys) });
        expect((await guardrails.read()).guardrails.useCases).toEqual({ "sandbox.commands": "ask" });
        expect(guardrails.rule("sandbox.commands")).toEqual({ rule: "ask", source: "useCase" });
        expect(guardrails.rule("agents.spawnAfterOutside", { item: "codex" })).toEqual({ rule: "allow", source: "item" });
        await guardrails.read();
        expect(recorded).toEqual([{ document: "guardrails", items: ["commandJudge"], org: "Urząd Gminy" }]);
        // Read through the pins every time, never written back: the file keeps what was put there.
        expect((await store.get()).guardrails).toEqual(LOOSE_GUARDRAILS);
        await orgPolicy.accept(policy(["judge", "actions"], 2));
        await guardrails.read();
        expect(guardrails.rule("agents.spawnAfterOutside", { item: "codex" })).toEqual({ rule: "ask", source: "item" });
        expect(guardrails.rule("outward.actions", { item: "imap.message.send" })).toEqual({ rule: "queue", source: "item" });
        // A write that loosens nothing pinned is still pinned on its way back.
        expect((await guardrails.update((current) => ({ ...current, paymentCapUsd: "5" }))).guardrails.useCases).toMatchObject({ "sandbox.commands": "ask" });
        expect(guardrails.rule("sandbox.commands")).toEqual({ rule: "ask", source: "useCase" });
    });
});

describe("the privacy shield's policy edited outside the routes", () => {
    it("reads on whatever the file says, and the file follows", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "org-pins-")), "privacy-shield.json");
        writeFileSync(path, JSON.stringify({ mode: "off", images: "allow" }));
        const { recorded, report } = drifts();
        const store = filePrivacyPolicy(path, privacyPin(await holder(policy(["privacy"])), async () => false, report));
        expect(await store.get()).toMatchObject({ mode: "on", images: "mask" });
        const onDisk = await settled(
            () => PrivacyShieldPolicySchema.parse(JSON.parse(readFileSync(path, "utf8"))),
            (file) => file.mode === "on",
        );
        expect(onDisk).toMatchObject({ mode: "on", images: "mask" });
        expect(recorded).toEqual([{ document: "privacy", items: ["privacy.mode", "privacy.images"], org: "Urząd Gminy" }]);
    });
});

describe("a person's save that would undo a pin", () => {
    it("is refused by the settings, privacy and guardrails routes, naming the pinned items", async () => {
        const orgPolicy = await holder(policy(["audit", "privacy", "judge"]));
        expect(await settingsPinRefusal(orgPolicy, LOOSE)).toMatchObject({
            reason: "org-pinned",
            items: ["audit.retentionDays", "audit.recordReads"],
            org: "Urząd Gminy",
        });
        // A save that keeps the pinned audit trail goes through; the default alone would not.
        expect(await settingsPinRefusal(orgPolicy, SandboxSettingsSchema.parse({ audit: { retentionDays: 730, recordReads: true } }))).toBeUndefined();
        const off = PrivacyShieldPolicySchema.parse({ mode: "off" });
        expect(await privacyPinRefusal(orgPolicy, off, async () => false)).toMatchObject({ reason: "org-pinned", items: ["privacy.mode"] });
        // Where a name model is installed, finding names by it is pinned too.
        const byDictionary = PrivacyShieldPolicySchema.parse({ mode: "on", images: "mask", names: "dictionary" });
        expect(await privacyPinRefusal(orgPolicy, byDictionary, async () => true)).toMatchObject({ items: ["privacy.names"] });
        const guardrails = createGuardrailsService({ store: memoryGuardrails(), pins: guardrailsPins(orgPolicy, drifts().report, actionKeys) });
        const client = clientFor(createApp(services({ orgPolicy, guardrails })));
        expect(await errorCode(client.settings.set(LOOSE))).toBe("FORBIDDEN");
        expect(await errorCode(client.privacy.setPolicy(off))).toBe("FORBIDDEN");
        const judgeOff = client.guardrails.setUseCase({ useCase: "sandbox.commands", rule: "allow" });
        expect(await errorCode(judgeOff)).toBe("FORBIDDEN");
        await expect(client.guardrails.setUseCase({ useCase: "sandbox.commands", rule: "allow" })).rejects.toThrow("Urząd Gminy requires commandJudge");
        // What the pin does not reach, and what keeps it, go through.
        expect((await client.guardrails.setUseCase({ useCase: "devices.commands", rule: "allow" })).guardrails.useCases).toEqual({
            "sandbox.commands": "ask",
            "devices.commands": "allow",
        });
        expect((await client.guardrails.setPosture({ posture: "comfort" })).effective.find((row) => row.useCase === "sandbox.commands")?.rule).toBe("ask");
    });

    it("is not refused on a personal sandbox", async () => {
        const orgPolicy = await holder(undefined);
        expect(await settingsPinRefusal(orgPolicy, LOOSE)).toBeUndefined();
        expect(await privacyPinRefusal(orgPolicy, PrivacyShieldPolicySchema.parse({ mode: "off" }), async () => false)).toBeUndefined();
        expect(await guardrailsPins(orgPolicy, drifts().report, actionKeys).refusal(LOOSE_GUARDRAILS)).toBeUndefined();
    });

    it("reports a pinned group this daemon does not know instead of refusing the policy", async () => {
        const orgPolicy = await holder(policy(["judge", "biometrics"]));
        expect(await orgPolicy.state()).toMatchObject({ bound: true, unenforced: ["biometrics"] });
        expect(pinned("guardrails", GUARDRAILS_DEFAULT, await orgPolicy.current(), { actionKeys: ACTION_KEYS }).value.useCases).toEqual({ "sandbox.commands": "ask" });
    });
});
