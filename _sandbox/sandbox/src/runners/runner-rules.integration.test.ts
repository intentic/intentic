import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import { RUNNER_CAPABILITIES, type RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { FRESH_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { implement, ORPCError } from "@orpc/server";
import pino from "pino";
import type { Services } from "../composition.js";
import { adoptDefinitionSettings } from "../definition/apply-definition.js";
import { parseDefinitionToml } from "../definition/definition.js";
import { guardrailsFake } from "../guardrails/guardrails.testing.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { type OrpcLink, orpcLink } from "../peers/orpc-link.testing.js";
import { createPeerHub } from "../peers/peer-hub.js";
import { filePrivacyPolicy } from "../privacy/privacy-policy.js";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { RUNNER_PEER, type RunnerAnnounced, type RunnerClient } from "./runner-peer.js";
import { adoptRules, sendRunnerRules, shareRunnerRules } from "./runner-rules.js";

/* A sandbox's rules on its runner: the real hub, contract and socket between two sandboxes whose stores are in memory. */

const links: OrpcLink<RunnerClient>[] = [];
afterEach(async () => {
    await Promise.all(links.splice(0).map((link) => link.close()));
});

interface Rules {
    readonly privacy?: Partial<PrivacyShieldPolicy>;
    readonly guardrails?: Partial<Guardrails>;
    readonly settings?: Readonly<Record<string, unknown>>;
    readonly capabilities?: readonly Capability[];
}

// The rules a sandbox runs by; one nobody has set up unless said.
const sandbox = async ({ privacy = FRESH_PRIVACY_SHIELD, guardrails, settings, capabilities = [] }: Rules = {}) => ({
    privacyShield: privacySliceFake({ policy: privacy, capabilities: async () => capabilities }).privacyShield,
    guardrails: await guardrailsFake(guardrails),
    sandboxSettings: memorySettingsStore(settings),
});

const CURRENT: readonly string[] = RUNNER_CAPABILITIES;
const OLDER = CURRENT.filter((capability) => capability !== "parent-rules");

// A sandbox with one runner, "omen", dialled in on a build that names `capabilities`; `refuses` is why it takes no rules.
const paired = async (rules: Rules, { capabilities = CURRENT, refuses }: { readonly capabilities?: readonly string[]; readonly refuses?: string } = {}) => {
    const runner = await sandbox();
    const os = implement(runnerContract);
    const link = await orpcLink<RunnerClient>({
        ...(capabilities.includes("parent-rules")
            ? {
                  followRules: os.followRules.handler(async ({ input }) => {
                      if (refuses !== undefined) {
                          throw new ORPCError("BAD_REQUEST", { message: refuses });
                      }
                      await adoptRules(runner, input);
                      return { ok: true };
                  }),
              }
            : {}),
        applyDefinition: os.applyDefinition.handler(async ({ input }) => ({ settings: await adoptDefinitionSettings(runner, parseDefinitionToml(input.toml)) })),
        editorPresence: os.editorPresence.handler(() => ({ ok: true })),
        ping: os.ping.handler(() => ({ ok: true })),
    });
    links.push(link);
    const runnerHub = createPeerHub<RunnerClient, RunnerAnnounced, RunnerFacts, never>(RUNNER_PEER.hub, { warn: () => undefined });
    runnerHub.attach("omen", { client: link.client, close: () => undefined, announced: { version: "test", image: "dev", capabilities: [...capabilities] } });
    const parent = { ...(await sandbox(rules)), runnerHub, logger: pino({ level: "silent" }) };
    return { parent, runner };
};

const devinHere = (at: Pick<Services, "privacyShield">) => at.privacyShield.refusal({ provider: "devin", route: "runtime", conversationId: "desert-qfcc" });

// 2026-12-28 (desert-qfcc): the owner's shield was off and trusted Devin; omen's runner refused it on a new sandbox's.
test("a runner runs by its parent's shield, guardrails and settings, not a new sandbox's", async () => {
    const { parent, runner } = await paired({ privacy: { mode: "off", trusted: ["devin"] }, guardrails: { posture: "secure" }, settings: { chatPages: false } });
    expect(await devinHere(runner)).toMatchObject({ route: "runtime" });

    expect(await sendRunnerRules(parent, "omen")).toBeUndefined();

    expect(await devinHere(runner)).toBeUndefined();
    expect(await runner.privacyShield.policy()).toEqual(await parent.privacyShield.policy());
    expect((await runner.guardrails.read()).guardrails).toEqual((await parent.guardrails.read()).guardrails);
    expect(await runner.sandboxSettings.get()).toEqual(await parent.sandboxSettings.get());
});

test("a rule saved here reaches a connected runner by itself, the last save winning", async () => {
    const { parent, runner } = await paired({ privacy: { mode: "off" } });
    const stop = shareRunnerRules(parent, parent.sandboxSettings.onSet);
    try {
        await parent.privacyShield.setPolicy({ ...FRESH_PRIVACY_SHIELD, mode: "off" });
        await parent.privacyShield.setPolicy({ ...FRESH_PRIVACY_SHIELD, mode: "watch" });
        await waitFor(async () => expect((await runner.privacyShield.policy()).mode).toBe("watch"));
        await parent.guardrails.update((current) => ({ ...current, posture: "secure" }));
        await waitFor(async () => expect((await runner.guardrails.read()).guardrails.posture).toBe("secure"));
        await parent.sandboxSettings.patch(() => ({ chatPages: false }));
        await waitFor(async () => expect((await runner.sandboxSettings.get()).chatPages).toBe(false));
    } finally {
        stop();
    }
});

test("rules already held are not written again, since every turn sends them", async () => {
    const { parent, runner } = await paired({ privacy: { mode: "off" }, guardrails: { posture: "secure" }, settings: { chatPages: false } });
    await sendRunnerRules(parent, "omen");
    let writes = 0;
    const wrote = (): void => void (writes += 1);
    runner.privacyShield.onPolicySet(wrote);
    runner.guardrails.onSet(wrote);
    runner.sandboxSettings.onSet(wrote);
    await sendRunnerRules(parent, "omen");
    expect(writes).toBe(0);
});

test("a model the parent serves itself is let through on the runner too, which has no connection to know it by", async () => {
    const local = unstubbed<Capability>("capability", { id: "ollama", kind: "endpoint", config: { baseUrl: "http://127.0.0.1:11434" } as never });
    const { parent, runner } = await paired({ privacy: { mode: "on" }, capabilities: [local] });
    const provider = (await parent.privacyShield.status()).providers.find((entry) => entry.local);
    const verdictOn = async (at: Pick<Services, "privacyShield">) => (await at.privacyShield.decide({ provider: provider?.id ?? "", route: "gateway" })).verdict.kind;
    expect(await verdictOn(parent)).toBe("pass");
    expect(await verdictOn(runner)).toBe("mask");
    await sendRunnerRules(parent, "omen");
    expect(await verdictOn(runner)).toBe("pass");
});

test("a runner that does not take the rules answers why; an older build takes its settings and is not held to the rest", async () => {
    const refusing = await paired({ privacy: { mode: "off" } }, { refuses: "the disk is read-only" });
    expect(await sendRunnerRules(refusing.parent, "omen")).toBe("the disk is read-only");

    const older = await paired({ privacy: { mode: "off" }, settings: { chatPages: false } }, { capabilities: OLDER });
    expect(await sendRunnerRules(older.parent, "omen")).toBeUndefined();
    expect(await older.runner.sandboxSettings.get()).toEqual(SandboxSettingsSchema.parse({ chatPages: false }));
    expect((await older.runner.privacyShield.policy()).mode).toBe("on");
    // Its hello said none of it, and its drift is measured against what it runs now.
    expect(older.parent.runnerHub.state("omen").announced?.definitionToml).toContain("chatPages = false");
});

test("the policy's file says each save to whoever follows it, until they stop", async () => {
    const store = filePrivacyPolicy(join(mkdtempSync(join(tmpdir(), "runner-rules-")), "privacy-shield.json"));
    const heard: string[] = [];
    const stop = store.onSet(() => void heard.push("saved"));
    await store.set({ ...FRESH_PRIVACY_SHIELD, mode: "off" });
    stop();
    await store.set(FRESH_PRIVACY_SHIELD);
    expect(heard).toEqual(["saved"]);
});
