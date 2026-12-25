import "@intentic/testing/dom";
import { type Receipt, resetSandboxScope } from "@intentic/extension-api";
import { InlineRename } from "@intentic/ui";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick } from "vue";

// The app's one rename control lives in @intentic/ui, which has no test runner; its contract is pinned here.
// What these assert is the thing the three call sites used to each answer differently: what the press opens, what
// commits, what a refusal does with the name you typed, and that no element joins or leaves the row when the mode
// changes — the whole reason the field and the text share one box.
// jsdom: the component swaps real DOM nodes; there is no layout here, so "nothing moves" is asserted as the shape
// that guarantees it (same children, an invisible twin per measurable string, a floating error).

let app: App | undefined;

// The component's own props, minus the one every case here shares: a literal `Record<string, unknown>` would let a
// renamed or dropped prop keep type-checking.
type RenameProps = InstanceType<typeof InlineRename>[`$props`];

const mount = (props: Omit<RenameProps, `label`> & { label?: string }): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(InlineRename, { ...props, label: props.label ?? `Sandbox name` }) });
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};
const name = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>(`button`)!;
const field = (host: HTMLElement): HTMLInputElement => host.querySelector<HTMLInputElement>(`input`)!;

const type = async (host: HTMLElement, text: string): Promise<void> => {
    const input = field(host);
    input.value = text;
    input.dispatchEvent(new Event(`input`));
    await nextTick();
};
const press = async (host: HTMLElement, key: string): Promise<void> => {
    field(host).dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
    await nextTick();
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`commits the trimmed name on Enter and closes`, async () => {
    const write = jest.fn<(next: string) => Promise<void>>().mockResolvedValue(undefined);
    const host = mount({ value: `radarsu-intentic`, write });
    name(host).click();
    await nextTick();
    await type(host, `  workbench  `);
    await press(host, `Enter`);

    await waitFor(() => expect(write).toHaveBeenCalledWith(`workbench`));
    expect(write).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(host.querySelector(`input`)).toBeNull());
});

it(`writes nothing on Escape, and nothing for a name that did not change`, async () => {
    const write = jest.fn<(next: string) => Promise<void>>().mockResolvedValue(undefined);
    const host = mount({ value: `radarsu-intentic`, write });

    name(host).click();
    await nextTick();
    await type(host, `workbench`);
    await press(host, `Escape`);
    expect(write).toHaveBeenCalledTimes(0);
    expect(name(host).textContent).toBe(`radarsu-intentic, Rename`);

    name(host).click();
    await nextTick();
    await press(host, `Enter`);
    expect(write).toHaveBeenCalledTimes(0);
    expect(host.querySelector(`input`)).toBeNull();
});

it(`writes nothing for an emptied name, rather than saving a nameless thing`, async () => {
    const write = jest.fn<(next: string) => Promise<void>>().mockResolvedValue(undefined);
    const host = mount({ value: `radarsu-intentic`, write });
    name(host).click();
    await nextTick();
    await type(host, `   `);
    await press(host, `Enter`);

    expect(write).toHaveBeenCalledTimes(0);
    expect(host.querySelector(`input`)).toBeNull();
});

// The failure the three hand-rolled sites all got wrong: they closed the field and threw the typed name away.
it(`keeps the field open with the typed name when the write refuses, and floats the reason`, async () => {
    const write = jest.fn<(next: string) => Promise<void>>().mockRejectedValue(new Error(`The sandbox is offline.`));
    const host = mount({ value: `radarsu-intentic`, write, failure: `Couldn't save the sandbox's name.` });
    name(host).click();
    await nextTick();
    await type(host, `workbench`);
    await press(host, `Enter`);

    // Teleported to the document, fixed against the field's own window: this control is dropped into row groups
    // and cards that clip their overflow, and a refusal drawn inside one is cut off on the last row of a list.
    const alert = await waitFor(() => document.body.querySelector<HTMLElement>(`[role="alert"]`)!);
    expect(alert.parentElement).toBe(document.body);
    expect(alert.textContent).toBe(`The sandbox is offline.`);
    expect(alert.className).toContain(`fixed`);
    expect(field(host).value).toBe(`workbench`);
    expect(field(host).className).toContain(`ui-field-error-box`);
    expect(document.activeElement).toBe(field(host));
});

it(`ignores Escape while a write is in flight so a subsequent refusal is still shown`, async () => {
    const pending = Promise.withResolvers<void>();
    const write = jest.fn<(next: string) => Promise<void>>().mockReturnValue(pending.promise);
    const host = mount({ value: `radarsu-intentic`, write, failure: `Couldn't save.` });
    name(host).click();
    await nextTick();
    await type(host, `workbench`);
    await press(host, `Enter`);
    expect(field(host).readOnly).toBe(true);

    // Pressing Escape mid-flight must not unmount the field or drop the coming refusal.
    await press(host, `Escape`);
    expect(host.querySelector(`input`)).not.toBeNull();

    pending.reject(new Error(`The sandbox is offline.`));
    await waitFor(() => expect(document.body.querySelector<HTMLElement>(`[role="alert"]`)?.textContent).toBe(`The sandbox is offline.`));
    expect(field(host).value).toBe(`workbench`);
});

// HELD: A FIELD THAT GOES BEFORE ITS WRITE ANSWERS (a refetch moved the row, the view changed) leaves the write, the typed
// name and any refusal with the kit, under the key it was given, rather than in its own state, which goes with it.
describe(`with a draft key`, () => {
    beforeEach(() => resetSandboxScope());

    // The field going, as a refetch or a view change takes it.
    const unmountField = (): void => {
        app?.unmount();
        app = undefined;
    };

    const mountHeld = (write: (next: string) => Promise<void>, receipts: Receipt[]): HTMLElement =>
        mount({
            value: `radarsu-intentic`,
            write,
            failure: `Couldn't save the sandbox's name.`,
            draftKey: `sandbox/name`,
            receipt: (said) => receipts.push(said),
        });

    it(`commits what the field holds when it goes before Enter`, async () => {
        const write = jest.fn<(next: string) => Promise<void>>().mockResolvedValue(undefined);
        const host = mountHeld(write, []);
        name(host).click();
        await nextTick();
        await type(host, `workbench`);
        unmountField();

        expect(write).toHaveBeenCalledWith(`workbench`);
        expect(write).toHaveBeenCalledTimes(1);
    });

    it(`says a refusal that lands after the field went as a receipt, and the next field opens on the typed name with it`, async () => {
        const answer = Promise.withResolvers<void>();
        const write = jest.fn<(next: string) => Promise<void>>().mockReturnValue(answer.promise);
        const receipts: Receipt[] = [];
        const host = mountHeld(write, receipts);
        name(host).click();
        await nextTick();
        await type(host, `workbench`);
        await press(host, `Enter`);
        unmountField();
        document.body.innerHTML = ``;

        answer.reject(new Error(`The sandbox is offline.`));
        await waitFor(() =>
            expect(receipts).toEqual([{ tone: `problem`, title: `Couldn't save the sandbox's name.`, detail: `The sandbox is offline.` }]),
        );
        expect(write).toHaveBeenCalledTimes(1);

        const again = mountHeld(write, receipts);
        await waitFor(() => expect(document.body.querySelector(`[role="alert"]`)?.textContent).toBe(`The sandbox is offline.`));
        expect(field(again).value).toBe(`workbench`);
        // Said once: the open field says it now, so no second receipt.
        expect(receipts).toHaveLength(1);

        // Escape gives it up, and the field after that opens on the name as it stands.
        await press(again, `Escape`);
        expect(again.querySelector(`input`)).toBeNull();
        unmountField();
        const later = mountHeld(write, receipts);
        expect(later.querySelector(`input`)).toBeNull();
    });

    it(`holds a second field on the same name while the first one's write is on its way`, async () => {
        const answer = Promise.withResolvers<void>();
        const write = jest.fn<(next: string) => Promise<void>>().mockReturnValue(answer.promise);
        const host = mountHeld(write, []);
        name(host).click();
        await nextTick();
        await type(host, `workbench`);
        await press(host, `Enter`);
        unmountField();

        // Opened while the write runs: the name being written, read-only, and no second write.
        const again = mountHeld(write, []);
        expect(field(again).value).toBe(`workbench`);
        expect(field(again).readOnly).toBe(true);
        await press(again, `Enter`);
        expect(write).toHaveBeenCalledTimes(1);

        answer.resolve();
        await waitFor(() => expect(again.querySelector(`input`)).toBeNull());
    });
});
