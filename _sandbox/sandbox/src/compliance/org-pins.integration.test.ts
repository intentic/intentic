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
import {
    createPinDriftReporter,
    guardrailsPins,
    pinGuardrails,
    pinPrivacy,
    pinSettings,
    privacyPin,
    privacyPinRefusal,
    settingsPin,
    settingsPinRefusal,
} from "./org-pins.js";
import { createOrgPolicyHolder } from "../org/org-policy.js";

/* AN ORGANISATION'S PINNED SETTINGS, held on what the daemon READS: a settings file, a privacy policy or the owner's
 * guardrails edited looser outside the routes changes nothing the daemon acts on and is recorded once (the first two are
 * written back pinned); a save through the routes that would undo a pin is refused; a personal sandbox reads its files
 * as they are. */

const policy = (preset: readonly string[], version = 1): OrgPolicy => ({ orgId: "org-1", orgName: "Urząd Gminy", version, sections: {}, preset: [...preset] });

// A settings file as an agent's shell might leave it: e-mail sends without a hold, transcripts kept forever, reads
// left out of the audit trail.
const LOOSE = SandboxSettingsSchema.parse({
    actionRules: { "imap.message.send": "allow" },
    retention: { transcriptDays: 0 },
});

// Guardrails as a root agent's shell might leave them under the auth root: Comfort, and one provider's subagents
// started after outside content without asking.
const LOOSE_GUARDRAILS = GuardrailsSchema.parse({ items: { "agents.spawnAfterOutside:codex": "allow" } });

// The outward actions an IMAP sandbox's enabled extensions declare: what a pinned `actions` group holds in settings.json.
// Asked for only when a policy pins that group.
const ACTION_KEYS = ["imap.message.send"];
const actionKeys = async (): Promise<readonly string[]> => ACTION_KEYS;

const holder = async (pinned: OrgPolicy | undefined) => {
    const orgPolicy = createOrgPolicyHolder({ authRoot: mkdtempSync(join(tmpdir(), "org-pins-")), logger: createLogger(testConfig) });
    if (pinned !== undefined) {
        await orgPolicy.accept(pinned);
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
        const pinned = pinSettings(LOOSE, policy(["actions", "judge"]), ACTION_KEYS);
        expect(pinned.value.actionRules["imap.message.send"]).toBe("hold");
        // Retention is not pinned here, so forever stays forever; the judge is the guardrails', not a setting.
        expect(pinned.value.retention.transcriptDays).toBe(0);
        expect(pinned.loosened).toEqual(["actionRules.imap.message.send"]);
        expect(pinSettings(pinned.value, policy(["actions", "judge"]), ACTION_KEYS).loosened).toEqual([]);
        // An office that already denies sending keeps its deny.
        const stricter = SandboxSettingsSchema.parse({ actionRules: { "imap.message.send": "deny" } });
        expect(pinSettings(stricter, policy(["actions"]), ACTION_KEYS).value.actionRules["imap.message.send"]).toBe("deny");
    });

    it("hands a personal sandbox, and a policy pinning nothing, exactly what it was given", () => {
        expect(pinSettings(LOOSE, undefined, ACTION_KEYS)).toMatchObject({ value: LOOSE, loosened: [] });
        expect(pinSettings(LOOSE, policy([]), ACTION_KEYS)).toMatchObject({ value: LOOSE, loosened: [] });
        const off = PrivacyShieldPolicySchema.parse({ mode: "off" });
        expect(pinPrivacy(off, undefined, true)).toMatchObject({ value: off, loosened: [] });
        expect(pinGuardrails(LOOSE_GUARDRAILS, undefined)).toMatchObject({ value: LOOSE_GUARDRAILS, loosened: [] });
        expect(pinGuardrails(LOOSE_GUARDRAILS, policy(["retention"]))).toMatchObject({ value: LOOSE_GUARDRAILS, loosened: [] });
    });

    // (2026-12-02) The judge, what strangers start and subagents after outside content are the owner's guardrails now.
    it("holds the pinned use cases of the guardrails and every looser item of them, and keeps what is stricter", () => {
        const pinned = pinGuardrails(LOOSE_GUARDRAILS, policy(["actions", "admission", "judge"]));
        expect(pinned.value).toEqual({
            ...LOOSE_GUARDRAILS,
            useCases: { "agents.spawnAfterOutside": "ask", "outside.strangers": "ask", "sandbox.commands": "ask" },
            items: { "agents.spawnAfterOutside:codex": "ask" },
        });
        expect(pinned.loosened).toEqual(["actionRules.agents.spawn", "admission.strangers", "commandJudge"]);
        expect(pinGuardrails(pinned.value, policy(["actions", "admission", "judge"])).loosened).toEqual([]);
        const refused = GuardrailsSchema.parse({ useCases: { "outside.strangers": "never" }, items: { "agents.spawnAfterOutside:codex": "never" } });
        expect(pinGuardrails(refused, policy(["actions", "admission"])).value).toMatchObject({
            useCases: { "outside.strangers": "never", "agents.spawnAfterOutside": "ask" },
            items: { "agents.spawnAfterOutside:codex": "never" },
        });
        // Secure already asks for each.
        expect(pinGuardrails(GuardrailsSchema.parse({ posture: "secure" }), policy(["actions", "admission", "judge"])).loosened).toEqual([]);
    });

    it("pins the privacy shield on, and finds names by the model only where one is installed", () => {
        const off = PrivacyShieldPolicySchema.parse({ mode: "off", images: "allow" });
        const withoutModel = pinPrivacy(off, policy(["privacy"]), false);
        expect(withoutModel.value).toMatchObject({ mode: "on", images: "mask", names: "dictionary" });
        expect(withoutModel.loosened).toEqual(["privacy.mode", "privacy.images"]);
        expect(pinPrivacy(off, policy(["privacy"]), true).value.names).toBe("model");
    });
});

describe("a settings file edited outside the routes", () => {
    it("reads pinned, is written back pinned, and is recorded once", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "org-pins-")), "settings.json");
        writeFileSync(path, JSON.stringify(LOOSE));
        const orgPolicy = await holder(policy(["actions", "retention", "judge"]));
        const { recorded, report } = drifts();
        const store = fileSandboxSettingsStore(path, settingsPin(orgPolicy, report, actionKeys));
        const read = await store.get();
        expect(read.actionRules["imap.message.send"]).toBe("hold");
        expect(read.retention.transcriptDays).toBe(90);
        // A program that reads the file itself (an extension's CLI) sees the pinned values once the write-back lands.
        const onDisk = await settled(
            () => SandboxSettingsSchema.parse(JSON.parse(readFileSync(path, "utf8"))),
            (file) => file.actionRules["imap.message.send"] === "hold",
        );
        expect(onDisk).toMatchObject({ actionRules: { "imap.message.send": "hold" }, retention: { transcriptDays: 90 } });
        await store.get();
        expect(recorded).toEqual([
            {
                document: "settings",
                items: expect.arrayContaining(["actionRules.imap.message.send", "retention.transcriptDays"]),
                org: "Urząd Gminy",
            },
        ]);
    });

    it("stores a write from anywhere but a person's save pinned, and leaves a personal sandbox's file as written", async () => {
        const dir = mkdtempSync(join(tmpdir(), "org-pins-"));
        const bound = fileSandboxSettingsStore(join(dir, "bound.json"), settingsPin(await holder(policy(["retention"])), drifts().report, actionKeys));
        await bound.set(LOOSE);
        expect(JSON.parse(readFileSync(join(dir, "bound.json"), "utf8"))).toMatchObject({ retention: { transcriptDays: 90 } });
        const personal = fileSandboxSettingsStore(join(dir, "personal.json"), settingsPin(await holder(undefined), drifts().report, actionKeys));
        await personal.set(LOOSE);
        expect(JSON.parse(readFileSync(join(dir, "personal.json"), "utf8"))).toMatchObject({ retention: { transcriptDays: 0 } });
        expect((await personal.get()).retention.transcriptDays).toBe(0);
    });

    it("takes a new pin the moment the policy carrying it arrives", async () => {
        const path = join(mkdtempSync(join(tmpdir(), "org-pins-")), "settings.json");
        writeFileSync(path, JSON.stringify(LOOSE));
        const orgPolicy = await holder(policy([]));
        const store = fileSandboxSettingsStore(path, settingsPin(orgPolicy, drifts().report, actionKeys));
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
        const guardrails = createGuardrailsService({ store, pins: guardrailsPins(orgPolicy, report) });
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
        expect(await settingsPinRefusal(orgPolicy, LOOSE, actionKeys)).toMatchObject({
            reason: "org-pinned",
            items: ["audit.retentionDays", "audit.recordReads"],
            org: "Urząd Gminy",
        });
        // A save that keeps the pinned audit trail goes through; the default alone would not.
        expect(await settingsPinRefusal(orgPolicy, SandboxSettingsSchema.parse({ audit: { retentionDays: 730, recordReads: true } }), actionKeys)).toBeUndefined();
        const off = PrivacyShieldPolicySchema.parse({ mode: "off" });
        expect(await privacyPinRefusal(orgPolicy, off, async () => false)).toMatchObject({ reason: "org-pinned", items: ["privacy.mode"] });
        const guardrails = createGuardrailsService({ store: memoryGuardrails(), pins: guardrailsPins(orgPolicy, drifts().report) });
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
        expect(await settingsPinRefusal(orgPolicy, LOOSE, actionKeys)).toBeUndefined();
        expect(await privacyPinRefusal(orgPolicy, PrivacyShieldPolicySchema.parse({ mode: "off" }), async () => false)).toBeUndefined();
        expect(await guardrailsPins(orgPolicy, drifts().report).refusal(LOOSE_GUARDRAILS)).toBeUndefined();
    });

    it("reports a pinned group this daemon does not know instead of refusing the policy", async () => {
        const orgPolicy = await holder(policy(["judge", "biometrics"]));
        expect(await orgPolicy.state()).toMatchObject({ bound: true, unenforced: ["biometrics"] });
        expect(pinGuardrails(GUARDRAILS_DEFAULT, await orgPolicy.current()).value.useCases).toEqual({ "sandbox.commands": "ask" });
    });
});
