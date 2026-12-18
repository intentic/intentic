import { CapabilitiesListSchema } from "./capabilities.js";
import { SandboxSettingsSchema } from "./settings.js";
import { SmbNetdiskConfigSchema } from "./netdisk.js";
import { IpsecVpnConfigSchema } from "./vpn.js";
import { ProviderCapacitySchema } from "./providers/capacity.js";
import { type AccountUsage, TranslatorAccountSchema } from "./providers/plan-limits.js";
import { OauthAccountSchema } from "./providers/provider-oauth.js";
import { AccountUsageChangedSchema } from "../events/system-events.js";
import { type AgentEvent, AgentEventSchema } from "../events/agent-events.js";

// Settings cross a version seam: the browser can be newer than the daemon. An absent key must parse as that field's
// default, never a failure.

test("a payload from a build that predates a toggle parses, with the new toggle at its default", () => {
    // What a pre-output-cleaner-switch daemon sent: every key it knew, nothing for the one added after.
    const older = {
        stableSystemPrompt: false,
        skills: [],
        hashlineEdits: false,
        workspaceMap: true,
        outputCleaners: "-cap",
        outputHoldout: 0.1,
    };
    // Defaults come from the schema itself, not copied here, so a new setting doesn't fail this test.
    expect(SandboxSettingsSchema.parse(older)).toEqual({ ...SandboxSettingsSchema.parse({}), ...older });
});

test("no field is required: a workspace that has never written settings parses", () => {
    const defaults = SandboxSettingsSchema.parse({});
    // An absent role map selects the suggested setups, while a saved empty map disables every job's setup.
    expect(Object.keys(defaults).toSorted()).toEqual(Object.keys(SandboxSettingsSchema.shape).filter((key) => key !== "roleSetups").toSorted());
    expect(defaults.roleSetups).toBeUndefined();
    expect(SandboxSettingsSchema.parse({ roleSetups: {} }).roleSetups).toEqual({});
});

test("a key of the wrong type is still a parse failure: tolerance is for absence, not for garbage", () => {
    expect(SandboxSettingsSchema.safeParse({ workspaceMap: "yes" }).success).toBe(false);
    expect(SandboxSettingsSchema.safeParse({ outputHoldout: 4 }).success).toBe(false);
    expect(SandboxSettingsSchema.safeParse({ systemPrompt: "x".repeat(20001) }).success).toBe(false);
});

// The capability list crosses the same seam; a required key an older daemon omits can take down the whole Capabilities
// page, not just one switch.

test("a capability list from a daemon that predates recommendations parses, with none recommended", () => {
    const older = { capabilities: [{ id: "github", kind: "cli", status: { state: "active" }, config: { provider: "github" } }] };
    expect(CapabilitiesListSchema.parse(older).recommendations).toEqual([]);
});

// routedNetworks decides split vs full tunnel; an unchecked bad value makes charon reject the whole config, not just
// this field. Default must stay 0.0.0.0/0.
const ipsec = { provider: "ipsec", server: "gw.example.com", presharedKey: "group-secret" };

test("an ipsec tunnel is a full tunnel unless it says otherwise", () => {
    expect(IpsecVpnConfigSchema.parse(ipsec).routedNetworks).toBe("0.0.0.0/0");
});

test("routed networks take a CIDR list and reject what charon could not load", () => {
    expect(IpsecVpnConfigSchema.parse({ ...ipsec, routedNetworks: "10.0.0.0/8, 192.168.0.0/16" }).routedNetworks).toBe("10.0.0.0/8, 192.168.0.0/16");
    expect(IpsecVpnConfigSchema.parse({ ...ipsec, routedNetworks: "fd00::/8" }).routedNetworks).toBe("fd00::/8");
    // A bare host address (no prefix) is the common mistake strongSwan rejects.
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, routedNetworks: "192.168.0.168" }).success).toBe(false);
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, routedNetworks: "10.0.0.0/8,nonsense" }).success).toBe(false);
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, routedNetworks: "" }).success).toBe(false);
});

// The tunnel MTU arrives as a form's text; absent means no cap at all, never a default one.
test("an ipsec tunnel MTU is optional, read from text, and bounded to a real packet size", () => {
    expect(IpsecVpnConfigSchema.parse(ipsec).mtu).toBeUndefined();
    expect(IpsecVpnConfigSchema.parse({ ...ipsec, mtu: "1190" }).mtu).toBe(1190);
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, mtu: "500" }).success).toBe(false);
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, mtu: "9000" }).success).toBe(false);
    expect(IpsecVpnConfigSchema.safeParse({ ...ipsec, mtu: "1300.5" }).success).toBe(false);
});

const smb = { provider: "smb", server: "nas.local", share: "archive", username: "agent" };

test("a network disk is read-only, auto-negotiated and mounted on start unless it says otherwise", () => {
    const parsed = SmbNetdiskConfigSchema.parse(smb);
    expect(parsed.access).toBe("read");
    expect(parsed.version).toBe("auto");
    expect(parsed.autoMount).toBe("on");
    expect(parsed.password).toBeUndefined();
});

test("server and share are single names, and the folder inside stays inside", () => {
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, server: "//nas.local/x" }).success).toBe(false);
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, share: "archive/2026" }).success).toBe(false);
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, path: "2026/q3" }).success).toBe(true);
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, path: "/2026" }).success).toBe(false);
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, path: "../etc" }).success).toBe(false);
});

test("a network disk is reached by the sandbox itself unless it names a computer to reach it through", () => {
    expect(SmbNetdiskConfigSchema.parse(smb).via).toBeUndefined();
    expect(SmbNetdiskConfigSchema.parse({ ...smb, via: "rog" }).via).toBe("rog");
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, via: "my pc" }).success).toBe(false);
    expect(SmbNetdiskConfigSchema.safeParse({ ...smb, via: "" }).success).toBe(false);
});

// 2026-12-17: readings moved from flat pools (`windows`) to `groups`; an older daemon still sends flat pools in
// account rows and capacity snapshots, so each crosses the wire through AccountUsageWireSchema into groups.
test("an older daemon's flat account usage parses into allowance groups across account and capacity schemas", () => {
    const measuredAt = 1_760_000_000_000;
    const flatClaude = {
        measuredAt,
        windows: [
            { kind: "five_hour", utilization: 12, resetsAt: 1_760_018_000, gates: "all", rounded: true },
            { kind: "seven_day", utilization: 30, resetsAt: 1_760_600_000, gates: "all" },
            { kind: "model:Opus", label: "Opus", utilization: 100, gates: { models: ["Opus"] } },
        ],
    };
    const expectedClaude: AccountUsage = {
        measuredAt,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [
                    { id: "plan:7d", utilization: 30, resetsAt: 1_760_600_000, periodSeconds: 604_800, gates: "all" },
                    { id: "plan:7d:opus", label: "Opus", utilization: 100, periodSeconds: 604_800, gates: { models: ["Opus"] }, within: "plan:7d" },
                    { id: "plan:5h", utilization: 12, resetsAt: 1_760_018_000, periodSeconds: 18_000, gates: "all", rounded: true, within: "plan:7d" },
                ],
            },
        ],
    };
    const oauth = OauthAccountSchema.parse({ id: "acct-1", label: "Work", connectedAt: 1, usage: flatClaude });
    expect(oauth.usage).toEqual(expectedClaude);

    const flatGoogle = {
        measuredAt,
        windows: [
            { kind: "google:3p-weekly", label: "Claude and GPT models", utilization: 25, gates: { models: ["claude", "gpt"] } },
            { kind: "google:models:gemini", label: "Gemini models", utilization: 10, gates: { models: ["gemini"] } },
        ],
    };
    const translator = TranslatorAccountSchema.parse({ name: "g-1.json", label: "g@example.com", usage: flatGoogle });
    expect(translator.usage).toEqual({
        measuredAt,
        groups: [
            {
                id: "3p",
                label: "Claude and GPT models",
                gates: { models: ["claude", "gpt"] },
                windows: [{ id: "3p:7d", label: "Claude and GPT models", utilization: 25, periodSeconds: 604_800, gates: { models: ["claude", "gpt"] } }],
            },
            {
                id: "gemini",
                label: "Gemini models",
                gates: { models: ["gemini"] },
                windows: [{ id: "gemini", label: "Gemini models", utilization: 10, gates: { models: ["gemini"] } }],
            },
        ],
    });

    const capacity = ProviderCapacitySchema.parse({
        provider: "claude",
        seq: 1,
        judgedAt: measuredAt,
        accounts: [{ account: "acct-1", usage: flatClaude, state: { kind: "ready", room: 70 } }],
        refusals: [],
    });
    expect(capacity.accounts[0]?.usage).toEqual(expectedClaude);

    const event = AccountUsageChangedSchema.parse({ kind: "accountUsage", provider: "claude", account: "acct-1", usage: flatClaude });
    expect(event.usage).toEqual(expectedClaude);
    expect(OauthAccountSchema.parse({ id: "acct-1", label: "Work", connectedAt: 1, usage: expectedClaude }).usage).toEqual(expectedClaude);
});

test("both a current runner's allowance_usage frame and an older runner's account_usage frame parse on AgentEventSchema", () => {
    const legacyFrame: AgentEvent = { kind: "account_usage", account: "acct-1", windows: [{ kind: "five_hour", utilization: 12, gates: "all" }] };
    expect(AgentEventSchema.parse(legacyFrame)).toEqual(legacyFrame);
    const currentFrame: AgentEvent = {
        kind: "allowance_usage",
        account: "acct-1",
        groups: [{ id: "plan", gates: "all", windows: [{ id: "plan:5h", periodSeconds: 18_000, utilization: 12, gates: "all" }] }],
    };
    expect(AgentEventSchema.parse(currentFrame)).toEqual(currentFrame);
});
