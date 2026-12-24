import { createGuardrailsService } from "./guardrails-service.js";
import { guardrailsFake, memoryGuardrails } from "./guardrails.testing.js";

// What a gate is told, from a snapshot it never waits on: the stricter reading until the owner's document has been read,
// that document once it has, every write the moment it lands, and a fresh read once the snapshot is a minute old.

test("answers Secure until the first read lands, and the owner's document after it", async () => {
    const service = createGuardrailsService({ store: memoryGuardrails({ useCases: { "devices.commands": "allow" } }) });
    expect(service.rule("sandbox.commands")).toEqual({ rule: "ask", source: "posture" });
    expect(await service.resolve("sandbox.commands")).toEqual({ rule: "allow", source: "posture" });
    expect(service.rule("devices.commands")).toEqual({ rule: "allow", source: "useCase" });
});

test("passes the gate's query through to the resolver", async () => {
    const service = await guardrailsFake({ items: { "secrets.newHost:GITHUB_TOKEN": "never" } });
    expect(service.rule("secrets.newHost", { item: "GITHUB_TOKEN" })).toEqual({ rule: "never", source: "item" });
    expect(service.rule("outward.actions", { tainted: true, risky: true })).toEqual({ rule: "queue", source: "outside" });
    expect(service.rule("secrets.newHost", { item: "OTHER", exact: true })).toEqual({ rule: "allow", source: "item" });
    expect(service.rule("payments", { amountUsd: "25" })).toEqual({ rule: "queue", source: "cap" });
});

test("holds a write from the moment it lands, and tells its listeners after", async () => {
    const service = await guardrailsFake();
    const heard: string[] = [];
    service.onSet(() => heard.push(service.rule("devices.commands").rule));
    expect(await service.update((current) => ({ ...current, posture: "secure" }))).toEqual({
        guardrails: { posture: "secure", useCases: {}, items: {}, paymentCapUsd: "10" },
        unreadable: false,
    });
    expect(service.rule("devices.commands")).toEqual({ rule: "ask", source: "posture" });
    expect(heard).toEqual(["ask"]);
});

test("reads again once the snapshot is a minute old, and holds what it has over a file changed behind its back", async () => {
    let now = 0;
    const store = memoryGuardrails({ posture: "secure" });
    let reads = 0;
    const found: string[] = [];
    const service = createGuardrailsService({
        store: {
            ...store,
            get: async () => {
                reads += 1;
                return await store.get();
            },
        },
        clock: () => now,
        onDrift: (state) => found.push(state.guardrails.posture),
    });
    await service.read();
    // Written behind the service's back.
    await store.update((current) => ({ ...current, posture: "comfort" }));
    service.rule("devices.commands");
    expect(reads).toBe(1);
    now = 60_001;
    service.rule("devices.commands");
    await service.read();
    expect(reads).toBe(2);
    expect(found).toEqual(["comfort"]);
    expect(service.rule("devices.commands").rule).toBe("ask");
    expect((await store.get()).guardrails.posture).toBe("secure");
});

test("never lets a read begun before a write replace the snapshot the write left, or answer a read asked after it", async () => {
    const store = memoryGuardrails({ posture: "secure" });
    // Each read lands only when its gate is opened, in the order they were asked.
    const gates: (() => void)[] = [];
    const held = createGuardrailsService({
        store: {
            ...store,
            get: async () => {
                const state = await store.get();
                await new Promise<void>((resolve) => {
                    gates.push(resolve);
                });
                return state;
            },
        },
    });
    // Joins the read the service began as it was built.
    const early = held.read();
    await held.update((current) => ({ ...current, posture: "comfort" }));
    const late = held.read();
    gates[0]?.();
    expect((await early).guardrails.posture).toBe("secure");
    expect(held.rule("devices.commands")).toEqual({ rule: "allow", source: "posture" });
    expect(gates).toHaveLength(2);
    gates[1]?.();
    expect((await late).guardrails.posture).toBe("comfort");
});

test("answers the stricter reading while the stored file cannot be read, and says so", async () => {
    const store = memoryGuardrails({ posture: "comfort" });
    store.unreadable(true);
    const service = createGuardrailsService({ store });
    expect(await service.read()).toMatchObject({ unreadable: true, guardrails: { posture: "secure" } });
    expect(service.rule("devices.commands")).toEqual({ rule: "ask", source: "posture" });
});

// The auth root is reachable to an agent running as root: a file edited, emptied or deleted behind the service's back
// must not loosen what a gate is told.
test("holds the owner's document over a file changed behind its back, writes it back, and says so", async () => {
    const store = memoryGuardrails({ posture: "secure", items: { "secrets.newHost:GITHUB_TOKEN": "never" } });
    const found: string[] = [];
    const service = createGuardrailsService({ store, onDrift: (state) => found.push(state.unreadable ? "unreadable" : state.guardrails.posture) });
    await service.read();
    // An agent's edit: Comfort, the item's never gone.
    await store.update(() => ({ posture: "comfort", useCases: {}, items: {}, paymentCapUsd: "1000" }));
    expect((await service.read()).guardrails).toEqual({ posture: "secure", useCases: {}, items: { "secrets.newHost:GITHUB_TOKEN": "never" }, paymentCapUsd: "10" });
    expect(service.rule("secrets.newHost", { item: "GITHUB_TOKEN" })).toEqual({ rule: "never", source: "item" });
    expect((await store.get()).guardrails.posture).toBe("secure");
    // A file that cannot be read any more is held over the same way.
    store.unreadable(true);
    expect((await service.read()).guardrails.posture).toBe("secure");
    expect(await store.get()).toMatchObject({ unreadable: false, guardrails: { posture: "secure" } });
    expect(found).toEqual(["comfort", "unreadable"]);
    // The owner's own write through the routes is taken, and is what is held from then on.
    await service.update((current) => ({ ...current, posture: "comfort" }));
    expect((await service.read()).guardrails.posture).toBe("comfort");
    expect(found).toHaveLength(2);
});
