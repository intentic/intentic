import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { automationKind } from "./automation-kind.js";
import { carry, itemOf, LISTING, removeSandboxes, sandboxAt, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";

afterEach(removeSandboxes);

const MODEL = { provider: "claude", model: "claude-haiku-4-5" } as const;
const MAIL: Automation = {
    id: "mail",
    trigger: { kind: "schedule", cron: "0 9 * * *" },
    prompt: "Send the morning mail",
    enabled: true,
    createdBy: "ann@example.com",
};
const HOOK: Automation = { id: "hook", trigger: { kind: "event" }, prompt: "Look at the order", enabled: true };

const holding = async (...automations: readonly Automation[]): Promise<TestSandbox> => {
    const sandbox = await sandboxAt();
    for (const automation of automations) {
        await sandbox.services.automations.upsert(automation);
    }
    return sandbox;
};

test("an automation arrives switched off on the models it ran on, and undoing takes it and its place out", async () => {
    const [from, to] = [await holding(MAIL), await holding()];
    await from.services.sandboxSettings.patch(() => ({
        modelSetups: [{ id: "setup-1", name: "Quick", pins: [{ ...MODEL, account: "there" }] }],
        roleSetups: { "automation-mail": "setup-1" },
    }));
    const [source, target] = [automationKind(from.services), automationKind(to.services)];
    const { packed, placed, again } = await carry(source, { kind: target, at: to }, "automation:mail");
    expect(await again()).toEqual(placed);
    expect(placed.next).toEqual({ kind: "turn-on" });
    expect(JSON.stringify(packed.document)).not.toContain('"there"');
    const arrived = await to.services.automations.get("mail");
    expect(arrived?.enabled).toBe(false);
    expect(arrived?.createdBy).toBe(undefined);
    const settings = await to.services.sandboxSettings.get();
    expect(settings.modelSetups.find((setup) => setup.id === settings.roleSetups?.["automation-mail"])?.pins).toEqual([MODEL]);
    expect(stateOf((await itemOf(source, "automation:mail"))!, await itemOf(target, "automation:mail"))).toBe("same");

    await takeBack(target, "automation:mail", placed);
    expect(await target.list(LISTING)).toEqual([]);
    expect((await to.services.sandboxSettings.get()).roleSetups?.["automation-mail"]).toBe(undefined);
});

test("one replaced here comes back running, on its own rung, made by who made it", async () => {
    const [from, to] = [await holding(MAIL), await holding({ ...MAIL, prompt: "Ours", createdBy: "bob@example.com" })];
    await to.services.sandboxSettings.patch(() => ({ roleSetups: { "automation-mail": "high" } }));
    const [source, target] = [automationKind(from.services), automationKind(to.services)];
    const { placed } = await carry(source, { kind: target, at: to }, "automation:mail");
    expect(await to.services.automations.get("mail")).toMatchObject({ prompt: MAIL.prompt, enabled: false });
    expect((await to.services.sandboxSettings.get()).roleSetups?.["automation-mail"]).toBe("medium");
    await takeBack(target, "automation:mail", placed);
    expect(await to.services.automations.get("mail")).toMatchObject({ prompt: "Ours", enabled: true, createdBy: "bob@example.com" });
    expect((await to.services.sandboxSettings.get()).roleSetups?.["automation-mail"]).toBe("high");
});

test("one that names something not here arrives all the same and says what", async () => {
    const [from, to] = [await holding({ ...MAIL, actsAs: "writer" }), await holding()];
    const { placed } = await carry(automationKind(from.services), { kind: automationKind(to.services), at: to }, "automation:mail");
    expect(placed.next?.kind).toBe("turn-on");
    expect(placed.next?.note).toContain('no role is called "writer"');
    expect((await to.services.automations.get("mail"))?.actsAs).toBe("writer");
});

test("a webhook gets an address of this sandbox's own, the same one however often it is placed", async () => {
    const [from, to] = [await holding(HOOK), await holding()];
    const there = await from.services.doorTokens.ensure("automation", "hook");
    const { packed, placed, again } = await carry(automationKind(from.services), { kind: automationKind(to.services), at: to }, "automation:hook");
    const here = await to.services.doorTokens.peek("automation", "hook");
    await again();
    expect(here).toBeString();
    expect(await to.services.doorTokens.peek("automation", "hook")).toBe(here);
    expect(here).not.toBe(there);
    expect(JSON.stringify(packed.document)).not.toContain(there);
    expect(placed.next?.note).toContain("new address");
});

test("without credentials a chat widget's secret key stays behind", async () => {
    const chat = (key: string): Automation => ({
        id: "chat",
        trigger: { kind: "listener", provider: "webchat" },
        prompt: "Answer visitors",
        enabled: false,
        webchat: { access: "public", antiBot: "turnstile", turnstileSiteKey: "site", turnstileSecret: key } as unknown as NonNullable<
            Automation["webchat"]
        >,
    });
    const [from, to, ours] = [await holding(chat("their-key")), await holding(), await holding(chat("our-key"))];
    const source = automationKind(from.services);
    expect(await itemOf(source, "automation:chat")).toMatchObject({ credentials: true });
    const { packed, placed } = await carry(source, { kind: automationKind(to.services), at: to }, "automation:chat", { credentials: false });
    expect(JSON.stringify(packed.document)).not.toContain("their-key");
    expect(placed.next?.note).toContain("enter it again");
    await carry(source, { kind: automationKind(ours.services), at: ours }, "automation:chat", { credentials: false });
    expect((await ours.services.automations.get("chat"))?.webchat?.turnstileSecret).toBe("our-key");
});
