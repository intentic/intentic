// The back-up switch (2026-11-04): it pushes what a land's version committed, so it stands only beside Save a version,
// and switching that off takes it along in the same save. jsdom: mounts the group over the real settings composable.
import "@intentic/testing/dom";
import { type Rule, type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { ref } from "vue";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const get = jest.fn<SandboxRpc[`settings`][`get`]>();
const set = jest.fn<SandboxRpc[`settings`][`set`]>();
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ settings: { get, set } }) }));
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable: ref(true) }) }));
jest.doMock(`../../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: ref(true) }) }));

const { queryClient } = await import(`../../../../lib/queryPersistence`);
const { default: AgentFinishedWork } = await import(`./AgentFinishedWork.vue`);
const { autoPushRule, autoVersionRule } = await import(`../../../../models/sandbox/environment/rules`);

const DEFAULTS: ServedSettings = ServedSettingsSchema.parse({});

const mount = (): HTMLElement => {
    return draw(AgentFinishedWork, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(VueQueryPlugin, { queryClient }), installI18n] });
};

beforeEach(() => {
    queryClient.clear();
    jest.resetAllMocks();
});

// The switch on the row titled `title` (by its title alone: another row's note may name it).
const switchBeside = (el: HTMLElement, title: string): HTMLInputElement => {
    const row = [...el.querySelectorAll<HTMLElement>(`[data-row]`)].find((node) => node.querySelector(`[data-row-title]`)?.textContent?.trim() === title);
    return row!.querySelector<HTMLInputElement>(`input[role="switch"]`)!;
};

// Kept as the daemon keeps it: read through the schema, answered on the next read.
const daemonHolding = (rules: Rule[]): void => {
    let stored: ServedSettings = { ...DEFAULTS, rules };
    get.mockImplementation(async () => stored);
    set.mockImplementation(async (written) => {
        stored = ServedSettingsSchema.parse(written);
        return { ok: true };
    });
};

// Nothing here chooses words, so the rows read in git's (a developer's): commit and push.
const BACK_UP = `Push each commit`;
const SAVE = `Commit applied work`;
test(`without Save a version the back-up switch is off and cannot be turned on`, async () => {
    daemonHolding([]);
    const el = mount();
    await waitFor(() => expect(switchBeside(el, SAVE).disabled).toBe(false));
    expect(switchBeside(el, BACK_UP).disabled).toBe(true);
    expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`false`);
    // The held switch says which one frees it, in place of what it does.
    expect(el.querySelector(`[data-back-up]`)?.textContent).toContain(`Turn on “Commit applied work” first`);
});

test(`switching Save a version off takes the back-up with it, in one save`, async () => {
    daemonHolding([autoVersionRule(), autoPushRule()]);
    const el = mount();
    await waitFor(() => expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`true`));

    switchBeside(el, SAVE).click();

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0]?.[0]?.rules).toEqual([]);
    await waitFor(() => expect(switchBeside(el, BACK_UP).disabled).toBe(true));
    expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`false`);
});
