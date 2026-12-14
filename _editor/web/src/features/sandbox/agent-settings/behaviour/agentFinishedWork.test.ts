// The back-up switch (2026-11-04): it pushes what a land's version committed, so it stands only beside Save a version,
// and switching that off takes it along in the same save. jsdom: mounts the group over the real settings composable.
import "@intentic/testing/dom";
import { type Rule, type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { stubGlobal, waitFor } from "@intentic/testing/bun";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import type { SandboxRpc } from "../../../../client/sandbox/sandboxRpc";

stubGlobal(`localStorage`, { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const get = jest.fn<SandboxRpc[`settings`][`get`]>();
const set = jest.fn<SandboxRpc[`settings`][`set`]>();
jest.mock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ settings: { get, set } }) }));
jest.mock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable: ref(true) }) }));
jest.mock(`../../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canShip: ref(true) }) }));
// A switch of mode reads the words again; nothing here reads them.
jest.mock(`../../../../client/sandbox/audienceSync`, () => ({ refreshSandboxWords: async () => undefined }));

const { queryClient } = await import(`../../../../lib/queryPersistence`);
const { activeSandboxId } = await import(`../../../../app/storage/activeSandbox`);
const { default: AgentFinishedWork } = await import(`./AgentFinishedWork.vue`);
const { autoPushRule, autoVersionRule } = await import(`../../../../models/sandbox/environment/rules`);

const DEFAULTS: SandboxSettings = SandboxSettingsSchema.parse({});

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(AgentFinishedWork);
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    // The archive row names Retention in a sentence (an <i18n-t>) with a link to it.
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
    installI18n(app);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

beforeEach(() => {
    queryClient.clear();
    jest.resetAllMocks();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

// The switch on the row titled `title` (by its title alone: another row's note may name it).
const switchBeside = (el: HTMLElement, title: string): HTMLInputElement => {
    const row = [...el.querySelectorAll<HTMLElement>(`[data-row]`)].find((node) => node.querySelector(`[data-row-title]`)?.textContent?.trim() === title);
    return row!.querySelector<HTMLInputElement>(`input[role="switch"]`)!;
};

// Kept as the daemon keeps it: read through the schema, answered on the next read.
const daemonHolding = (rules: Rule[], mode: SandboxSettings[`mode`] = `hands-on`): void => {
    let stored: SandboxSettings = { ...DEFAULTS, rules, mode };
    get.mockImplementation(async () => stored);
    set.mockImplementation(async (written) => {
        stored = SandboxSettingsSchema.parse(written);
        return { ok: true };
    });
};

// Nothing here chooses words, so the rows read in git's (a developer's): commit and push.
const BACK_UP = `Push each commit`;
const SAVE = `Commit landed work`;
// The rules the n-th save wrote, in order.
const written = (call: number) => set.mock.calls[call]?.[0]?.rules ?? [];
const ruleIds = (call: number): string[] => written(call).map((rule) => rule.id);

test(`without Save a version the back-up switch is off and cannot be turned on`, async () => {
    daemonHolding([]);
    const el = mount();
    await waitFor(() => expect(switchBeside(el, SAVE).disabled).toBe(false));
    expect(switchBeside(el, BACK_UP).disabled).toBe(true);
    expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`false`);
    // The held switch says which one frees it, in place of what it does.
    expect(el.querySelector(`[data-back-up]`)?.textContent).toContain(`Turn on “Commit landed work” first`);
});

test(`with Save a version on, the back-up switch writes its rule`, async () => {
    daemonHolding([autoVersionRule()]);
    const el = mount();
    await waitFor(() => expect(switchBeside(el, BACK_UP).disabled).toBe(false));

    switchBeside(el, BACK_UP).click();

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(ruleIds(0)).toEqual([`auto-version`, `auto-push`]);
    expect(written(0).find((rule) => rule.id === `auto-push`)?.action).toEqual({ kind: `builtin`, name: `push-landed` });
    await waitFor(() => expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`true`));
});

test(`switching Save a version off takes the back-up with it, in one save`, async () => {
    daemonHolding([autoVersionRule(), autoPushRule()]);
    const el = mount();
    await waitFor(() => expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`true`));

    switchBeside(el, SAVE).click();

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(ruleIds(0)).toEqual([]);
    await waitFor(() => expect(switchBeside(el, BACK_UP).disabled).toBe(true));
    expect(switchBeside(el, BACK_UP).getAttribute(`aria-checked`)).toBe(`false`);
});

// The destination's description is what the picked one does, so choosing the other visibly changes the row.
test(`picking a pull request changes what the destination row says`, async () => {
    daemonHolding([autoVersionRule(), autoPushRule()]);
    const el = mount();
    const note = (): string => el.querySelector(`[data-destination-note]`)?.textContent ?? ``;
    // Settings loaded (the switch frees), so the press is not dropped for want of a base to patch.
    await waitFor(() => expect(switchBeside(el, BACK_UP).disabled).toBe(false));
    expect(note()).toContain(`straight onto the branch`);

    [...el.querySelectorAll<HTMLButtonElement>(`[data-backup-destination] button`)].find((button) => button.textContent?.includes(`Pull request`))?.click();

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0]?.[0]?.backupDestination).toBe(`pull-request`);
    await waitFor(() => expect(note()).toContain(`with a pull request into the tracked branch`));
});

// Hands-off (settings `mode`): the sandbox keeps landing, saving and backing up on, so the three rows say so instead of
// offering switches that would snap back, and the one press there is the switch to hands-on, which changes no rule.
test(`a hands-off sandbox's rows say what it does, and taking them over is the switch to hands-on`, async () => {
    const managed = [`auto-land`, `auto-version`, `auto-push`] as const;
    daemonHolding([autoVersionRule(), autoPushRule()], `hands-off`);
    const el = mount();
    await waitFor(() => expect(el.querySelector(`[data-finished-work-hands-off]`)).not.toBeNull());
    expect(el.textContent).toContain(`By itself`);
    // Following the remote is kept on too, so no switch is left to snap back.
    expect([...el.querySelectorAll(`input[role="switch"]`)].length).toBe(0);
    // Where backups go is a choice, not a kept rule, so it stays one.
    expect(el.querySelector(`[data-backup-destination]`)).not.toBeNull();

    [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(`Set these myself`))?.click();

    await waitFor(() => expect(set).toHaveBeenCalledTimes(1));
    expect(set.mock.calls[0]?.[0]?.mode).toBe(`hands-on`);
    expect(ruleIds(0)).toEqual(managed.filter((id) => id !== `auto-land`));
});

// Archiving puts a card away and frees its checkout; what a reader fears is losing the work, so the row says it stays and
// names the page that does delete, with the way there. It was a line of its own between two groups until 2026-12-09.
test(`the archive row says history stays, and links to Retention, which deletes it`, async () => {
    activeSandboxId.value = `sbx-1`;
    daemonHolding([]);
    const el = mount();
    await waitFor(() => expect(el.querySelector(`[data-retention-link]`)).not.toBeNull());
    const link = el.querySelector<HTMLAnchorElement>(`[data-retention-link]`)!;
    expect(link.getAttribute(`href`)).toBe(`/s/sbx-1/settings/retention`);
    expect(link.closest(`[data-row]`)?.textContent).toContain(`Archive finished agents`);
    expect(link.parentElement?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`Frees their checkouts; history stays until Retention deletes it.`);
});
