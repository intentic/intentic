// The three subagent ceilings, each writing its own key, and the line that says where spawning itself is decided:
// Guardrails, whose answer for a spawn after outside content is said here in the words its picker uses.
import "@intentic/testing/dom";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { IconStub } from "@intentic/ui/testing";
import { storedValue, storeJson } from "@intentic/ui/storage";

const settings = ref<SandboxSettings>(SandboxSettingsSchema.parse({}));
const patch = jest.fn((fields: Partial<SandboxSettings>) => {
    settings.value = { ...settings.value, ...fields };
});

// What the guardrails answer for a spawn after outside content; undefined while their document is unread.
const afterOutside = ref<`allow` | `ask` | `never` | undefined>(`allow`);
jest.mock(`../../../../models/sandbox/guardrails/useGuardrails`, () => ({
    useGuardrails: () => ({ decide: () => (afterOutside.value === undefined ? undefined : { rule: afterOutside.value, source: `posture` }) }),
}));

jest.mock(`../../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings, patch, dropped: ref(undefined), error: ref(undefined), isLoading: ref(false), save: { mutate: patch } }),
}));

// Every ceiling is Advanced's; the section's choice is read once, as its module loads, so it is set before the import.
storeJson(`intentic:agent-tools-detail`, { subagents: `advanced` });
const { activeSandboxId } = await import("../../../../app/storage/activeSandbox");
const { default: AgentSubagents } = await import("./AgentSubagents.vue");

// The sandbox the reader is in, whose Guardrails the section's link opens.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;

let app: App | undefined;

const mount = (): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AgentSubagents) });
    app.use(PrimeVue);
    app.use(
        createRouter({
            history: createMemoryHistory(),
            routes: [{ path: `/s/:sandbox/settings/:tab?`, meta: { frame: `inside`, page: `sandboxSettings` }, component: { render: () => null } }],
        }),
    );
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    settings.value = SandboxSettingsSchema.parse({});
    afterOutside.value = `allow`;
    patch.mockClear();
});

const numberBox = (host: HTMLElement, label: string): HTMLInputElement => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

test("draws the three ceilings, and sends whether it may spawn at all to Guardrails", () => {
    const host = mount();

    expect(host.querySelector(`[aria-label="Spawn subagents"]`)).toBeNull();
    for (const label of [`Subagents at once`, `Subagents per conversation`, `Nesting depth`, `Wait for a reset`]) {
        expect(numberBox(host, label), label).not.toBeNull();
    }
    expect(host.querySelector(`a[href="${insidePath(BOX, page.sandboxSettings(`guardrails`))}"]`)).not.toBeNull();
});

test("each ceiling opens on the daemon's own default", () => {
    const host = mount();
    const defaults = SandboxSettingsSchema.parse({});

    expect(numberBox(host, `Subagents at once`).value).toBe(String(defaults.subagentsAtOnce));
    expect(numberBox(host, `Subagents per conversation`).value).toBe(String(defaults.subagentsPerTurn));
    expect(numberBox(host, `Nesting depth`).value).toBe(String(defaults.subagentDepth));
    expect(numberBox(host, `Wait for a reset`).value).toBe(String(defaults.childRerunHorizonHours));
});

// Zero is a real answer here (never wait), unlike the ceilings above, whose floor is one.
test("the reset wait takes zero, and no more than a day", async () => {
    const host = mount();
    const box = numberBox(host, `Wait for a reset`);
    box.value = `0`;
    box.dispatchEvent(new Event(`change`));
    box.value = `48`;
    box.dispatchEvent(new Event(`change`));
    await nextTick();

    expect(patch.mock.calls).toEqual([[{ childRerunHorizonHours: 0 }], [{ childRerunHorizonHours: 24 }]]);
});

test("a ceiling writes its own key and nothing else", async () => {
    const host = mount();
    const box = numberBox(host, `Subagents at once`);
    box.value = `5`;
    box.dispatchEvent(new Event(`change`));
    await nextTick();

    expect(patch).toHaveBeenCalledWith({ subagentsAtOnce: 5 });
});

// Read off the guardrails document, never settings.json's `actionRules`, which no longer decides it.
test("says what a spawn after outside content answers, in Guardrails' own word for it", async () => {
    afterOutside.value = `never`;
    settings.value = { ...settings.value, actionRules: { "agents.spawn": `allow` } };
    const host = mount();
    await nextTick();

    expect(host.textContent).toContain(`After outside content: Never`);
});

test("says nothing of it while the guardrails are unread", async () => {
    afterOutside.value = undefined;
    const host = mount();
    await nextTick();

    expect(host.textContent).not.toContain(`After outside content`);
});

// 2026-10-20: ten children went onto one account at once and stopped together. The plan is always on (its switch was
// retired 2026-11-25), and the room it keeps for the owner's own chats is a number of points.
test("the room kept for you opens on its default, writes its own key, and is bounded", async () => {
    const host = mount();
    expect(host.querySelector(`[aria-label="Plan fan-outs by allowance"]`)).toBeNull();
    const reserve = numberBox(host, `Room kept for you`);
    expect(reserve.value).toBe(`10`);
    expect(reserve.disabled).toBe(false);
    reserve.value = `80`;
    reserve.dispatchEvent(new Event(`change`));
    await nextTick();
    expect(patch.mock.calls).toEqual([[{ subagentReservePercent: 50 }]]);
});

// Simple keeps what a person weighs, the room kept for them; every ceiling, the width included, is Advanced's, since a
// spawned child past the width already waits for memory and allowance.
test("Simple keeps the room kept for you, and Advanced adds every ceiling", async () => {
    const host = mount();
    const pick = (label: string): void =>
        [...host.querySelectorAll<HTMLElement>(`button`)].find((button) => button.textContent?.trim() === label)?.click();

    pick(`Simple`);
    await nextTick();
    expect(numberBox(host, `Room kept for you`)).not.toBeNull();
    for (const label of [`Subagents at once`, `Subagents per conversation`, `Nesting depth`, `Wait for a reset`]) {
        expect(numberBox(host, label), label).toBeNull();
    }

    pick(`Advanced`);
    await nextTick();
    expect(numberBox(host, `Subagents at once`)).not.toBeNull();
    expect(numberBox(host, `Nesting depth`)).not.toBeNull();
    expect(storedValue(`intentic:agent-tools-detail`)).toBe(JSON.stringify({ subagents: `advanced` }));
});
