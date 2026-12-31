// Who sees the row, what it says of the named computer, that a pick names it through the sandbox and the cross takes it back
// through the platform, and how a sandbox taken over says where it came from.
import "@intentic/testing/dom";
import type { SandboxSummary } from "@intentic/api-contract";
import { DEVICE_FEATURE_SECOND_COMPUTER } from "@intentic/sandbox-contract/schemas/hosts";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { board, box, computer, facts } from "../../../../testing/machines";
import { sandboxSummary } from "../../../../testing/sandboxSummary";
import { forgetOperations } from "../../../../workbench/operations/operations";
import type { MoveTo } from "../../placement/useMoveTo";

const named = { host: `omen`, heardAt: new Date().toISOString(), here: true, backupAt: new Date(Date.now() - 7 * 3_600_000).toISOString() };
const active = ref<SandboxSummary>(sandboxSummary({ id: `shop`, secondHost: null }));
const refresh = jest.fn(async () => []);
jest.doMock(`../../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ active, refresh }) }));
let supported = true;
jest.doMock(`../../../../client/sandbox/useDaemonRoutes`, () => ({ supportsRoute: () => supported }));
const answer = { ok: true, host: `omen`, machine: `m-2`, namedAt: 1, place: `/srv/backups`, backupAt: Date.now() - 7 * 3_600_000 } as const;
const name = jest.fn(async (_input: { to: string; place?: string }): Promise<Record<string, unknown>> => answer);
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: { secondHost: { name } } }));
const dropSecond = jest.fn(async (_input: { sandboxId: string }) => ({ ok: true }));
jest.doMock(`../../../../lib/useApi`, () => ({ apiClient: { sandbox: { dropSecond } } }));

const { default: SandboxSecondRow } = await import("./SandboxSecondRow.vue");

const able = { facts: facts({ features: [...facts().features!, DEVICE_FEATURE_SECOND_COMPUTER] }) };
const computers = [computer(`rog`, { sandboxes: [box(`shop`)], ...able }), computer(`omen`, able), computer(`inwin`)];

let app: App | undefined;
const mount = async (devices = computers): Promise<HTMLElement> => {
    const el = document.createElement(`dl`);
    document.body.append(el);
    // SAFETY: the row reads the placement alone.
    const moveTo = { placement: ref(board(devices, `shop`)) } as unknown as MoveTo;
    app = createApp({ render: () => h(SandboxSecondRow, { moveTo, slug: `shop` }) });
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(el);
    await nextTick();
    return el;
};
const row = (el: HTMLElement): HTMLElement | null => el.querySelector(`[data-setting="overview-second"]`);
const entries = (): HTMLButtonElement[] => [...document.body.querySelectorAll<HTMLButtonElement>(`[role="menuitem"]`)];
const pick = async (el: HTMLElement, label: string): Promise<void> => {
    row(el)?.querySelector<HTMLButtonElement>(`button[aria-haspopup]`)?.click();
    await waitFor(() => expect(entries().length).toBeGreaterThan(0));
    entries()
        .find((entry) => entry.textContent?.includes(label))
        ?.click();
    await nextTick();
};

// The picker hangs off what was pressed, and closes over one with no size.
beforeEach(() => jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 320, 32)));
afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
    forgetOperations();
    active.value = sandboxSummary({ id: `shop`, secondHost: null });
    supported = true;
    jest.clearAllMocks();
});

test(`is the owner's, on a computer of theirs, with another one to name`, async () => {
    expect(row(await mount())?.textContent).toContain(`Choose a computer`);
    app?.unmount();
    expect(row(await mount([computers[0]!]))).toBeNull();
    app?.unmount();
    active.value = sandboxSummary({ id: `shop`, secondHost: null, tier: `maintainer` });
    expect(row(await mount())).toBeNull();
    app?.unmount();
    active.value = sandboxSummary({ id: `shop` });
    expect(row(await mount())).toBeNull();
    app?.unmount();
    active.value = sandboxSummary({ id: `shop`, secondHost: null });
    supported = false;
    expect(row(await mount())).toBeNull();
});

test(`a pick names that computer, and one whose app is too old cannot be picked`, async () => {
    const el = await mount();
    await pick(el, `inwin`);
    expect(name).not.toHaveBeenCalled();
    await pick(el, `omen`);
    expect(name).toHaveBeenCalledWith({ to: `omen` });
    await waitFor(() => expect(row(el)?.textContent).toContain(`omen`));
    expect(row(el)?.textContent).toContain(`backup 7h ago`);
});

test(`a computer that cannot read the backups says so, and takes their folder as it sees it`, async () => {
    name.mockImplementationOnce(async () => ({ ...answer, backupAt: undefined, problem: `There is no folder /srv/backups here.` }));
    const el = await mount();
    await pick(el, `omen`);
    await waitFor(() => expect(row(el)?.textContent).toContain(`There is no folder /srv/backups here.`));
    const field = el.querySelector<HTMLInputElement>(`form input`)!;
    field.value = `/mnt/nas`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
    field.form?.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await nextTick();
    expect(name).toHaveBeenLastCalledWith({ to: `omen`, place: `/mnt/nas` });
});

test(`the cross takes it back`, async () => {
    active.value = sandboxSummary({ id: `shop`, secondHost: named });
    const el = await mount();
    expect(row(el)?.textContent).toContain(`omen`);
    row(el)?.querySelector<HTMLButtonElement>(`button[aria-label^="Stop"]`)?.click();
    await nextTick();
    expect(dropSecond).toHaveBeenCalledWith({ sandboxId: `shop` });
});

test(`says when the named computer was not heard from, or cannot`, async () => {
    active.value = sandboxSummary({ id: `shop`, secondHost: { ...named, here: false } });
    const el = await mount();
    expect(row(el)?.textContent).toContain(`Not heard from`);
    active.value = sandboxSummary({ id: `shop`, secondHost: { ...named, problem: `The disk is not plugged in.` } });
    await nextTick();
    expect(row(el)?.textContent).toContain(`The disk is not plugged in.`);
});

test(`a sandbox taken over says from where, from which backup, and both ways back`, async () => {
    active.value = sandboxSummary({
        id: `shop`,
        secondHost: null,
        takenOver: { from: `rog`, host: `omen`, at: `2026-12-31T10:00:00.000Z`, backupAt: `2026-12-31T03:00:00.000Z` },
    });
    const told = (await mount()).querySelector(`[data-taken-over]`)?.textContent ?? ``;
    expect(told).toContain(`omen took over from rog on`);
    expect(told).toContain(`It started from the backup made`);
    expect(told).toContain(`move it to rog`);
    expect(told).toContain(`ic sandbox claim`);
});
