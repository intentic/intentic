import { inflateRawSync } from "node:zlib";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import type { Measure } from "@intentic/sandbox-contract/schemas/compliance";
import type { CliConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { type Guardrails, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { renderDocument } from "./drafts.js";
import { markdownToDocx } from "./docx.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import { type ComplianceFacts, type ConnectorFact, declaredPaths } from "./facts.js";
import { applyPreset, type PresetState, presetPreview } from "./preset.js";
import { flowsOf, measuresOf, reportOf } from "./report.js";

// Pins the data protection page's mapping: what a default sandbox and a preset-applied one report, that the preset
// proposes and applies only what is named and never loosens anything, and that the documents carry the office's blanks.

const defaults = (): SandboxSettings => SandboxSettingsSchema.parse({});

// A card of an in-repo extension, filled in as `config`, with the paths its manifest declares (`processors`) as the
// daemon reads them: where data goes is the extension's declaration, never a table here.
const connectorOf = (extension: string, id: string, config: CliConfig, hosts: readonly string[] = []): ConnectorFact => {
    const manifest = ExtensionManifestSchema.parse(JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_extensions", extension, "intentic-extension.json"), "utf8")));
    const card = (manifest.contributes?.capabilities ?? []).find((entry) => entry.id === config.provider);
    return { id, provider: config.provider, hosts, guarded: false, paths: declaredPaths(card?.processors, config, hosts) };
};

// What the daemon serves a sandbox with its Discord and IMAP extensions on (capabilities/broker/outward-actions.ts): the
// preset holds one item per key, and the guardrails' subagent item after them.
const ACTION_KEYS = ["discord.message.send", "discord.reaction.add", "imap.message.send"];

// A representative self-hosted sandbox: Claude connected, a local model, a Discord bot an automation listens on, an
// IMAP mailbox, a GitHub connector, one web chat, reached through Intentic's tunnel.
const factsWith = (settings: SandboxSettings, privacy: PrivacyShieldPolicy = DEFAULT_PRIVACY_SHIELD, guardrails: Guardrails = GUARDRAILS_DEFAULT): ComplianceFacts => ({
    settings,
    guardrails,
    actionKeys: ACTION_KEYS,
    privacy,
    readers: { ocr: true, model: false },
    providers: [
        { id: "claude", label: "Claude Code", shieldable: true, local: false, connected: true },
        { id: "codex", label: "Codex", shieldable: true, local: false, connected: false },
        { id: "endpoint/llama", label: "llama", shieldable: true, local: true, connected: true },
    ],
    endpoints: [{ id: "llama", kind: "localmodel", baseUrl: undefined, model: "bielik" }],
    connectors: [
        connectorOf("discord", "discord", { provider: "discord", botToken: "t" }, ["discord.com"]),
        connectorOf("imap", "mail", { provider: "imap", host: "imap.urzad.gov.pl", smtpHost: "" }, ["imap.urzad.gov.pl", "login.microsoftonline.com"]),
        { id: "github", provider: "github", hosts: ["api.github.com"], guarded: true },
    ],
    webchats: [{ id: "chat", enabled: true, aiDisclosure: true, turnstile: false, googleSignIn: false }],
    browsers: 0,
    speechCloud: undefined,
    speechConnections: [],
    platform: { url: "https://api.intentic.dev", state: "registered" },
    ingress: { by: "tunnel", ingressUrl: "https://ingress.sbx.intentic.dev", publicUrl: "https://abc.sbx.intentic.dev" },
    updateChecks: true,
    pushChannels: 0,
    members: { total: 3, guests: 0, fenced: 0, emailSignIn: 0 },
    areas: 0,
    agentDomain: "root",
    credentialGates: 0,
    hostGuards: 1,
    atRestKey: false,
    version: "1.2.3",
});

const state = (
    settings: SandboxSettings = defaults(),
    privacy: PrivacyShieldPolicy = DEFAULT_PRIVACY_SHIELD,
    nameModel = false,
    guardrails: Guardrails = GUARDRAILS_DEFAULT,
): PresetState => ({
    settings,
    privacy,
    guardrails,
    nameModel,
    actionKeys: ACTION_KEYS,
});
const PRESET_ITEM_IDS = presetPreview(state()).map((item) => item.id);

const statusOf = (measures: readonly Measure[], id: Measure["id"]): Measure["status"] | undefined => measures.find((measure) => measure.id === id)?.status;

describe("flows", () => {
    // (2026-11-27) Discord's second path, to Intentic, exists only for a connection whose owner turned wake-on-mention on.
    it("names Intentic as a path of a Discord bot only while its wake-on-mention switch is on", () => {
        const withSwitch = (wakeOnMention: string) => ({
            ...factsWith(defaults()),
            connectors: [connectorOf("discord", "discord", { provider: "discord", botToken: "t", wakeOnMention }, ["discord.com"])],
        });
        const chats = (wakeOnMention: string) => flowsOf(withSwitch(wakeOnMention)).filter((flow) => flow.kind === "team-chat");
        expect(chats("off").map((flow) => flow.id)).toEqual(["team-chat:discord"]);
        expect(chats("on").map((flow) => [flow.id, flow.operator, flow.hosts])).toEqual([
            ["team-chat:discord", "Discord Inc.", ["discord.com", "gateway.discord.gg", "cdn.discordapp.com"]],
            ["team-chat:discord:2", "Intentic", ["app.intentic.dev", "discord.com"]],
        ]);
    });

    it("lists a default sandbox's paths with the shield off", () => {
        const flows = flowsOf(factsWith(defaults()));
        const claude = flows.find((flow) => flow.id === "model-provider:claude");
        expect(claude).toMatchObject({ hosts: ["api.anthropic.com"], personalData: "yes", shield: "none", thirdCountry: true, active: true });
        // Not connected, so not a path.
        expect(flows.some((flow) => flow.id === "model-provider:codex")).toBe(false);
        expect(flows.find((flow) => flow.id === "local-model:llama")).toMatchObject({ shield: "local", thirdCountry: false });
        expect(flows.find((flow) => flow.kind === "team-chat")).toEqual({
            id: "team-chat:discord",
            group: "messaging",
            kind: "team-chat",
            name: "discord",
            hosts: ["discord.com", "gateway.discord.gg", "cdn.discordapp.com"],
            operator: "Discord Inc.",
            region: "US",
            thirdCountry: true,
            active: true,
            personalData: "yes",
            shield: "none",
            switch: "actionRules",
        });
        // The server the card names, not every host its credential may reach (the sign-in hosts of an OAuth2 card).
        expect(flows.find((flow) => flow.kind === "email-imap")).toMatchObject({ id: "email-imap:mail", name: "mail", hosts: ["imap.urzad.gov.pl"], question: "mail-operator" });
        // No SMTP host on the card: it reads mail and sends none.
        expect(flows.find((flow) => flow.kind === "email-smtp")).toBeUndefined();
        expect(flows.find((flow) => flow.kind === "connector")).toMatchObject({ name: "github", hosts: ["api.github.com"] });
        expect(flows.find((flow) => flow.id === "product-analytics")).toMatchObject({ active: true, switch: "productAnalytics" });
        expect(flows.find((flow) => flow.id === "ingress")).toMatchObject({ active: true, operator: "Intentic (Fly.io)", question: "ingress-region" });
        expect(flows.find((flow) => flow.id === "update-check")).toMatchObject({ active: true, personalData: "no", hosts: expect.arrayContaining(["ghcr.io", "api.github.com"]) });
    });

    it("masks untrusted providers, passes trusted ones and refuses unreadable runtimes once the shield is on", () => {
        const privacy = { ...DEFAULT_PRIVACY_SHIELD, mode: "on" as const, trusted: ["claude"] };
        const facts = factsWith(defaults(), privacy);
        expect(flowsOf(facts).find((flow) => flow.id === "model-provider:claude")?.shield).toBe("trusted");
        const unreadable = { ...facts, providers: [{ id: "pi", label: "Pi", shieldable: false, local: false, connected: true }] };
        expect(flowsOf(unreadable).find((flow) => flow.id === "model-provider:pi")?.shield).toBe("blocked");
        expect(flowsOf({ ...facts, privacy: { ...privacy, trusted: [] } }).find((flow) => flow.id === "model-provider:claude")?.shield).toBe("masked");
    });

    it("asks how the sandbox is reached when there is neither a tunnel nor an address of the office's own", () => {
        const facts = factsWith(defaults());
        const local = flowsOf({ ...facts, ingress: { by: "loopback", ingressUrl: "", publicUrl: "" } }).find((flow) => flow.id === "ingress");
        expect(local).toMatchObject({ active: false, question: "ingress-proxy" });
        const proxied = flowsOf({ ...facts, ingress: { by: "loopback", ingressUrl: "", publicUrl: "https://ai.urzad.gov.pl" } }).find((flow) => flow.id === "ingress");
        expect(proxied).toMatchObject({ active: true, hosts: ["ai.urzad.gov.pl"], question: undefined });
    });
});

describe("measures", () => {
    it("reads a default sandbox as mostly available but off", () => {
        const measures = measuresOf(factsWith(defaults()));
        expect(statusOf(measures, "privacy-shield")).toBe("off");
        expect(statusOf(measures, "retention")).toBe("partial");
        expect(statusOf(measures, "audit-reads")).toBe("off");
        expect(statusOf(measures, "product-analytics")).toBe("off");
        expect(statusOf(measures, "ai-notice")).toBe("off");
        expect(statusOf(measures, "action-rules")).toBe("off");
        expect(statusOf(measures, "command-judge")).toBe("off");
        expect(statusOf(measures, "local-models")).toBe("on");
        expect(statusOf(measures, "host-guards")).toBe("on");
        expect(statusOf(measures, "encryption-at-rest")).toBe("off");
        expect(statusOf(measures, "encryption-in-transit")).toBe("on");
        expect(statusOf(measures, "webchat-ai-disclosure")).toBe("on");
        expect(statusOf(measures, "backups")).toBe("unknown");
    });

    it("reads the preset-applied sandbox as in place", () => {
        const applied = applyPreset(state(), PRESET_ITEM_IDS);
        const facts = factsWith(applied.settings, applied.privacy, applied.guardrails);
        const measures = measuresOf(facts);
        for (const id of ["privacy-shield", "privacy-images", "retention", "audit-reads", "product-analytics", "ai-notice", "action-rules", "admission", "command-judge"] as const) {
            expect([id, statusOf(measures, id)]).toEqual([id, "on"]);
        }
        // The name model is not installed, so names stay found by the dictionary alone.
        expect(statusOf(measures, "privacy-names")).toBe("partial");
        const flows = flowsOf(facts);
        expect(flows.find((flow) => flow.id === "model-provider:claude")?.shield).toBe("masked");
        expect(flows.find((flow) => flow.id === "product-analytics")?.active).toBe(false);
    });
});

describe("preset", () => {
    it("proposes each stricter value beside the current one, every item selectable", () => {
        const items = presetPreview(state());
        expect(items.find((item) => item.id === "privacy.mode")).toMatchObject({ current: "off", proposed: "on", changes: true, owner: true });
        // Already the default.
        expect(items.find((item) => item.id === "privacy.images")).toMatchObject({ current: "mask", proposed: "mask", changes: false });
        expect(items.find((item) => item.id === "privacy.names")).toMatchObject({ available: false });
        expect(items.find((item) => item.id === "retention.transcriptDays")).toMatchObject({ current: 0, proposed: 90 });
        expect(items.find((item) => item.id === "audit.retentionDays")).toMatchObject({ current: 365, proposed: 730 });
        expect(items.find((item) => item.id === "productAnalytics")).toMatchObject({ current: true, proposed: false });
        expect(items.find((item) => item.id === "actionRules.discord.message.send")).toMatchObject({ current: "allow", proposed: "hold" });
        expect(items.find((item) => item.id === "commandJudge")).toMatchObject({ current: "off", proposed: "on" });
        expect(items.filter((item) => item.id.startsWith("admission.")).map((item) => [item.id, item.current, item.proposed])).toEqual([
            ["admission.event", "allow", "hold"],
            ["admission.listener", "allow", "hold"],
            ["admission.strangers", "allow", "hold"],
        ]);
        expect(items.filter((item) => item.id.startsWith("actionRules.")).map((item) => item.id)).toEqual([
            "actionRules.discord.message.send",
            "actionRules.discord.reaction.add",
            "actionRules.imap.message.send",
            "actionRules.agents.spawn",
        ]);
        expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    });

    it("applies only the items named", () => {
        const before = state();
        const outcome = applyPreset(before, ["retention.transcriptDays", "actionRules.agents.spawn"]);
        expect(outcome.applied).toEqual(["retention.transcriptDays", "actionRules.agents.spawn"]);
        expect(outcome.settings).toEqual({ ...before.settings, retention: { ...before.settings.retention, transcriptDays: 90 } });
        // Starting a subagent after outside content is the guardrails' now, held as a card.
        expect(outcome.guardrails).toEqual({ ...before.guardrails, useCases: { "agents.spawnAfterOutside": "ask" } });
        expect(outcome.privacy).toBe(before.privacy);
        // (2026-12-24) So is what waits for a person: in settings.json, one edit by an agent undid it.
        const held = applyPreset(before, ["actionRules.discord.message.send", "admission.event"]);
        expect([...held.changed]).toEqual(["guardrails"]);
        expect(held.guardrails.items).toEqual({ "outward.actions:discord.message.send": "queue", "work.starts:event": "ask" });
        expect([...outcome.changed]).toEqual(["settings", "guardrails"]);
    });

    it("skips what it cannot or need not apply, and says why", () => {
        const outcome = applyPreset(state(), ["privacy.names", "privacy.images", "nonsense"]);
        expect(outcome.applied).toEqual([]);
        expect(outcome.skipped).toEqual([
            { id: "privacy.names", reason: "unavailable" },
            { id: "privacy.images", reason: "unchanged" },
            { id: "nonsense", reason: "unknown" },
        ]);
        expect(applyPreset(state(undefined, undefined, true), ["privacy.names"]).privacy.names).toBe("model");
    });

    it("never loosens what is already stricter", () => {
        const strict = SandboxSettingsSchema.parse({
            retention: { transcriptDays: 7 },
            audit: { retentionDays: 1000 },
        });
        const guardrails = GuardrailsSchema.parse({
            useCases: { "agents.spawnAfterOutside": "never", "outside.strangers": "never", "sandbox.commands": "ask" },
            items: { "outward.actions:discord.*": "never" },
        });
        const items = presetPreview(state(strict, undefined, false, guardrails));
        expect(items.find((item) => item.id === "retention.transcriptDays")).toMatchObject({ current: 7, proposed: 7, changes: false });
        expect(items.find((item) => item.id === "audit.retentionDays")).toMatchObject({ proposed: 1000, changes: false });
        expect(items.find((item) => item.id === "actionRules.discord.message.send")).toMatchObject({ current: "deny", proposed: "deny", changes: false });
        expect(items.find((item) => item.id === "actionRules.agents.spawn")).toMatchObject({ changes: false });
        expect(items.find((item) => item.id === "admission.strangers")).toMatchObject({ proposed: "deny", changes: false });
        expect(items.find((item) => item.id === "commandJudge")).toMatchObject({ current: "on", changes: false });
        // Secure asks everywhere, so nothing the guardrails hold has anything to raise.
        const secure = presetPreview(state(undefined, undefined, false, GuardrailsSchema.parse({ posture: "secure" })));
        expect(secure.filter((item) => item.changes && ["actionRules.agents.spawn", "admission.strangers", "commandJudge"].includes(item.id))).toEqual([]);
    });

    // An item override is the owner's answer for one provider: a use case held as a whole holds that provider too.
    it("reads a guardrail item at its loosest and raises every looser item override with it", () => {
        const guardrails = GuardrailsSchema.parse({
            useCases: { "agents.spawnAfterOutside": "ask" },
            items: { "agents.spawnAfterOutside:codex": "allow", "agents.spawnAfterOutside:claude": "never", "secrets.newHost:TOKEN": "allow" },
        });
        expect(presetPreview(state(undefined, undefined, false, guardrails)).find((item) => item.id === "actionRules.agents.spawn")).toMatchObject({
            current: "allow",
            proposed: "hold",
            changes: true,
        });
        const outcome = applyPreset(state(undefined, undefined, false, guardrails), ["actionRules.agents.spawn"]);
        expect(outcome.guardrails.useCases).toEqual({ "agents.spawnAfterOutside": "ask" });
        expect(outcome.guardrails.items).toEqual({ "agents.spawnAfterOutside:codex": "ask", "agents.spawnAfterOutside:claude": "never", "secrets.newHost:TOKEN": "allow" });
    });

    it("leaves nothing to change once every item is applied", () => {
        const first = applyPreset(state(undefined, undefined, true), PRESET_ITEM_IDS);
        const again = presetPreview(state(first.settings, first.privacy, true, first.guardrails));
        expect(again.filter((item) => item.changes)).toEqual([]);
        expect(applyPreset(state(first.settings, first.privacy, true, first.guardrails), PRESET_ITEM_IDS).applied).toEqual([]);
    });
});

describe("documents", () => {
    const report = reportOf(factsWith(defaults()), new Date("2026-10-13T09:00:00Z"));
    const facts = factsWith(defaults());

    it("drafts each document in both languages with the office's blanks", () => {
        for (const kind of ["ropa", "dpia", "toms"] as const) {
            expect(renderDocument(facts, report, kind, "pl")).toContain("**[✎ DO UZUPEŁNIENIA: ");
            expect(renderDocument(facts, report, kind, "en")).toContain("**[✎ TO BE COMPLETED: ");
        }
    });

    it("says what the configuration knows: who receives the data, how long it is kept, and what guards it", () => {
        const record = renderDocument(facts, report, "ropa", "pl");
        expect(record).toContain("2026-10-13");
        expect(record).toContain("Anthropic PBC (api.anthropic.com)");
        // A local model is no recipient.
        expect(record).not.toContain("Model AI uruchomiony lokalnie:");
        expect(record).toContain("bez limitu (przechowywane bezterminowo)");
        expect(renderDocument(facts, report, "dpia", "pl")).toContain("Osłona prywatności (dostępne, niewłączone)");
    });

    // Walks the local headers to word/document.xml and inflates it.
    const bodyOf = (bytes: Buffer): string => {
        for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50; ) {
            const size = bytes.readUInt32LE(offset + 18);
            const start = offset + 30 + bytes.readUInt16LE(offset + 26);
            if (bytes.subarray(offset + 30, start).toString("utf8") === "word/document.xml") {
                return inflateRawSync(bytes.subarray(start, start + size)).toString("utf8");
            }
            offset = start + size;
        }
        throw new Error("no word/document.xml in the archive");
    };

    it("packs a Word document whose body holds the text", () => {
        const xml = bodyOf(markdownToDocx(renderDocument(facts, report, "ropa", "pl")));
        expect(xml).toContain("Rejestr czynności przetwarzania");
        expect(xml).toContain(`<w:highlight w:val="yellow"/>`);
        expect(xml).toContain("<w:tbl>");
    });

    // (2026-12-25) A name with a `|` in it split its table row into one cell too many.
    it("keeps a cell whose text holds a pipe as one cell", () => {
        const xml = bodyOf(markdownToDocx("| Name | Host |\n| --- | --- |\n| a \\| b | c \\| |"));
        expect(xml.match(/<w:tc>/gu)).toHaveLength(4);
        expect(xml).toContain(">a | b<");
        expect(xml).toContain(">c |<");
    });
});

describe("a mailbox that can also send", () => {
    it("adds the SMTP server as a way out of its own, gated by the action rules", () => {
        const facts = factsWith(defaults());
        const connectors = facts.connectors.map((connector) =>
            connector.provider === "imap" ? connectorOf("imap", "mail", { provider: "imap", host: "imap.urzad.gov.pl", smtpHost: "smtp.urzad.gov.pl" }) : connector,
        );
        const smtp = flowsOf({ ...facts, connectors }).find((flow) => flow.kind === "email-smtp");
        expect(smtp).toMatchObject({ id: "email-smtp:mail", hosts: ["smtp.urzad.gov.pl"], switch: "actionRules", personalData: "yes", question: "mail-operator" });
    });

    it("holds one item per outward action it is handed, whichever extension declared it", () => {
        const items = presetPreview({ ...state(), actionKeys: ["ticketing.ticket.close"] }).filter((item) => item.group === "actions");
        expect(items.map((item) => [item.id, item.proposed])).toEqual([
            ["actionRules.ticketing.ticket.close", "hold"],
            ["actionRules.agents.spawn", "hold"],
        ]);
    });
});
