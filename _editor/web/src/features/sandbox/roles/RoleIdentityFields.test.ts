// The Speaks as tab: a role's one sentence and the accounts it acts through, each change written into the draft the page
// saves.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { Loaded } from "@intentic/extension-api";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, h, nextTick, reactive, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { BrowserAccount } from "../../extensions/useBrowserAccounts";
import type { RoleDraft } from "./RoleForm.vue";

const accounts = ref<BrowserAccount[]>([]);
const connected = ref<string[]>([]);
const loaded = ref<Loaded<readonly BrowserAccount[]>>();
jest.doMock(`../../extensions/useBrowserAccounts`, () => ({
    useBrowserAccounts: () => ({ accounts, loaded: computed(() => loaded.value), iconsWhile: () => computed(() => new Map()), refresh: async () => undefined }),
}));

// The name and the voice have a suite of their own (speaks/RoleByVoice.test.ts).
jest.doMock(`./speaks/RoleByVoice.vue`, () => ({ default: { render: () => null } }));

const { default: RoleIdentityFields } = await import("./RoleIdentityFields.vue");

const account = (id: string, more: Partial<BrowserAccount> = {}): BrowserAccount => ({
    id,
    platform: `reddit`,
    site: `Reddit`,
    logo: undefined,
    icon: `globe`,
    step: `sign-in`,
    ...more,
});
const many = (count: number): BrowserAccount[] => Array.from({ length: count }, (_, index) => account(`reddit-${index + 1}`));

let app: App | undefined;
const mount = (draft: Partial<RoleDraft>): { readonly el: HTMLElement; readonly draft: RoleDraft } => {
    const held = reactive({ brief: ``, capabilities: [], ...draft }) as RoleDraft;
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(RoleIdentityFields, { draft: held, accounts: accounts.value, connected: connected.value }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:all(.*)*`, component: { render: () => null } }] }));
    app.mount(el);
    return { el, draft: held };
};

const rows = (el: HTMLElement): (string | null)[] => [...el.querySelectorAll(`[data-role-account]`)].map((row) => row.getAttribute(`data-role-account`));
const row = (el: HTMLElement, id: string): HTMLElement => el.querySelector<HTMLElement>(`[data-role-account="${id}"]`)!;
const named = (el: ParentNode, label: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll<HTMLButtonElement>(`button, a`)].find((entry) => (entry.getAttribute(`aria-label`) ?? entry.textContent ?? ``).trim() === label);
const options = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(`[role="option"]`)];
const openPicker = async (el: HTMLElement): Promise<HTMLButtonElement> => {
    const add = named(el, `Add account`)!;
    // The panel closes on an anchor with no size, which is every element jsdom lays out.
    add.getBoundingClientRect = () => new DOMRect(0, 0, 120, 32);
    add.click();
    await waitFor(() => expect(options()).not.toHaveLength(0));
    return add;
};

const ready = (): void => {
    loaded.value = { state: `ready`, data: accounts.value, refreshing: false, refreshError: undefined };
};

beforeEach(() => {
    accounts.value = [account(`reddit-work`), account(`reddit-home`)];
    connected.value = [`reddit-work`];
    ready();
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`keeps the sentence one line, and takes Enter as done with it`, async () => {
    const { el, draft } = mount({ brief: `Answers customers` });
    const field = el.querySelector<HTMLTextAreaElement>(`#role-brief`)!;
    expect(field.value).toBe(`Answers customers`);

    field.value = `Answers customers\n  about refunds`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(draft.brief).toBe(`Answers customers about refunds`);

    field.focus();
    const enter = new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true });
    field.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(field);
});

it(`counts what is left of the sentence only near its end, while it is being written`, async () => {
    const { el } = mount({ brief: `a`.repeat(175) });
    expect(el.textContent).not.toContain(`left`);
    el.querySelector<HTMLTextAreaElement>(`#role-brief`)!.focus();
    await nextTick();
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`25 left`);
});

it(`says an account's state only where it cannot act, with the press that ends it`, () => {
    const { el } = mount({ capabilities: [`reddit-work`, `reddit-home`] });
    expect(row(el, `reddit-work`).textContent).not.toContain(`signed in`);
    expect(named(row(el, `reddit-work`), `Sign in`)).toBeUndefined();
    expect(row(el, `reddit-home`).textContent).toContain(`Not signed in`);
    expect(named(row(el, `reddit-home`), `Sign in`)).toEqual(expect.any(Object));
});

it(`keeps an id no account answers to on the list, and lets it go`, async () => {
    const { el, draft } = mount({ capabilities: [`old-inbox`] });
    expect(row(el, `old-inbox`).textContent).toContain(`Not in this sandbox`);
    named(el, `Stop speaking through old-inbox`)!.click();
    await nextTick();
    expect(draft.capabilities).toEqual([]);
    expect(el.querySelector(`[data-role-speaks-nowhere]`)?.textContent).toContain(`No accounts`);
});

it(`takes several picks in one opening, takes one back by the same press, and hands the keyboard back`, async () => {
    const { el, draft } = mount({ capabilities: [] });
    const add = await openPicker(el);
    const pick = (id: string): void => options().find((option) => option.textContent?.includes(id))!.click();
    pick(`reddit-work`);
    pick(`reddit-home`);
    await nextTick();
    expect(draft.capabilities).toEqual([`reddit-work`, `reddit-home`]);
    expect(options().map((option) => option.getAttribute(`aria-selected`))).toEqual([`true`, `true`]);
    pick(`reddit-work`);
    await nextTick();
    expect(draft.capabilities).toEqual([`reddit-home`]);
    expect(rows(el)).toEqual([`reddit-home`]);

    options()[0]!.focus();
    options()[0]!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
    await waitFor(() => expect(options()).toHaveLength(0));
    expect(document.activeElement).toBe(add);
});

it(`picks by the keyboard alone, and searches once there is a list worth searching`, async () => {
    accounts.value = [...many(8), account(`x-company`, { platform: `x`, site: `X` })];
    connected.value = accounts.value.map(({ id }) => id);
    ready();
    const { el, draft } = mount({ capabilities: [] });
    await openPicker(el);
    const search = await waitFor(() => {
        const found = document.body.querySelector<HTMLInputElement>(`input[aria-label="Find an account"]`);
        expect(found).toEqual(expect.any(Object));
        return found!;
    });
    search.value = `x-comp`;
    search.dispatchEvent(new Event(`input`));
    await waitFor(() => expect(options()).toHaveLength(1));
    const press = (key: string): boolean => search.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true }));
    press(`Enter`);
    await nextTick();
    expect(draft.capabilities).toEqual([`x-company`]);
    // The typed word goes first; the panel is still there for the next account.
    press(`Escape`);
    await waitFor(() => expect(options()).toHaveLength(9));
});

it(`folds a long list, never one that cannot act, until it is asked for all of it`, async () => {
    accounts.value = many(12);
    const ids = accounts.value.map(({ id }) => id);
    connected.value = ids.filter((id) => id !== `reddit-11`);
    ready();
    const { el } = mount({ capabilities: ids });
    expect(rows(el)).toEqual([...ids.slice(0, 8), `reddit-11`]);
    named(el, `Show all 12`)!.click();
    await nextTick();
    expect(rows(el)).toEqual(ids);
});

it(`offers to connect one where the sandbox has no account to pick`, () => {
    accounts.value = [];
    ready();
    const { el } = mount({ capabilities: [] });
    expect(named(el, `Add account`)).toBeUndefined();
    // A link to the connections, not a press that opens an empty list.
    expect(named(el, `Connect an account`)?.tagName).toBe(`A`);
    expect(el.querySelector(`[data-role-speaks-nowhere]`)).toEqual(expect.any(Object));
});

it(`calls nothing missing while the accounts are read, or when they could not be`, async () => {
    accounts.value = [];
    loaded.value = { state: `waiting` } as Loaded<readonly BrowserAccount[]>;
    const retry = jest.fn();
    const { el } = mount({ capabilities: [`reddit-work`, `old-inbox`] });
    expect(el.textContent).not.toContain(`Not in this sandbox`);
    expect(named(el, `Add account`)!.disabled).toBe(true);

    loaded.value = { state: `failed`, error: `the sandbox did not answer`, retry } as unknown as Loaded<readonly BrowserAccount[]>;
    await nextTick();
    expect(rows(el)).toEqual([`reddit-work`, `old-inbox`]);
    expect(el.textContent).not.toContain(`Not in this sandbox`);
    expect(el.textContent).toContain(`the sandbox did not answer`);
    named(el, `Try again`)!.click();
    expect(retry).toHaveBeenCalledTimes(1);
});
