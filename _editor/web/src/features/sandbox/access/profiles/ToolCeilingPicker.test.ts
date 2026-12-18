// jsdom: a profile's tool ceiling narrows extensions the way it narrows every other shelf. No limit stores nothing (every
// enabled extension); Only these starts from none ticked; a tick sends the list; a name the profile holds that is no
// enabled extension here stays drawn, so it can be taken back.
import "@intentic/testing/dom";
import type { ExtensionManifest } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";

const made = (name: string, contributes: ExtensionManifest[`contributes`]): ExtensionManifest => ({
    publisher: `shopkit`,
    name,
    version: `1.0.0`,
    engines: { intentic: `^2.0.0` },
    contributes,
});
const installed: ExtensionSummary[] = [
    { id: `storefront`, manifest: made(`storefront`, { agent: { path: `plugin` } }), commit: `2c7e91b`, source: `installed`, enabled: true },
    { id: `intentic.product-health`, manifest: made(`product-health`, { tools: {} }), commit: `demo`, source: `builtin`, enabled: true },
    // Gives agents nothing of its own, so a ceiling has nothing to decide about it.
    { id: `intentic.preview`, manifest: made(`preview`, {}), commit: `demo`, source: `builtin`, enabled: true },
];

const { default: ToolCeilingPicker } = await import("./ToolCeilingPicker.vue");

const sent: ToolCeiling[] = [];
const tools = ref<ToolCeiling | undefined>(undefined);
let app: App | undefined;
const mount = async (): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        render: () =>
            h(ToolCeilingPicker, {
                tools: tools.value,
                installed,
                onChange: (next: ToolCeiling) => {
                    sent.push(next);
                    tools.value = next;
                },
            }),
    });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    await settle();
};
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 5; tick += 1) {
        await nextTick();
        await Promise.resolve();
    }
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    tools.value = undefined;
    sent.length = 0;
    document.body.innerHTML = ``;
});

const extensionsPicker = (): HTMLButtonElement => {
    const trigger = document.body.querySelector<HTMLButtonElement>(`button[aria-haspopup="listbox"][aria-label="Extensions"]`);
    if (trigger === null) {
        throw new Error(`no Extensions picker`);
    }
    return trigger;
};
// The picker's panel points at its trigger, and closes on one with no size, which is every element jsdom lays out.
const choose = async (label: string): Promise<void> => {
    const trigger = extensionsPicker();
    trigger.getBoundingClientRect = () => new DOMRect(0, 0, 160, 28);
    trigger.click();
    await settle();
    [...document.body.querySelectorAll<HTMLElement>(`[role="option"]`)].find((row) => row.textContent?.trim() === label)?.click();
    await settle();
};
const rowEls = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(`label.ui-row-select`)];
const titleOf = (row: HTMLElement): string => row.querySelector(`[data-select-title]`)?.textContent?.trim() ?? ``;
// Each row's name, then its detail (a publisher) and its note ("Not enabled"), the mark's monogram left out.
const rows = (): string[] =>
    rowEls().map((row) => {
        const title = row.querySelector(`[data-select-title]`);
        const detail = title?.nextElementSibling?.textContent?.trim();
        const note = title?.parentElement?.nextElementSibling?.textContent?.trim();
        return [titleOf(row), detail, note].filter((part) => part !== undefined && part !== ``).join(` `);
    });
const tick = async (name: string): Promise<void> => {
    rowEls()
        .find((row) => titleOf(row) === name)
        ?.querySelector<HTMLInputElement>(`input[type="checkbox"]`)
        ?.click();
    await settle();
};

it(`reads No limit and lists nothing while the profile names no extensions`, async () => {
    tools.value = { shell: false };
    await mount();
    expect(extensionsPicker().textContent).toContain(`No limit`);
    expect(rows()).toEqual([]);
});

it(`narrows from none ticked, keeping the other shelves, and offers only extensions giving agents something`, async () => {
    tools.value = { shell: false };
    await mount();
    await choose(`Only these`);
    expect(sent.at(-1)).toEqual({ shell: false, extensions: [] });
    expect(extensionsPicker().textContent).toContain(`Only these`);
    expect(document.body.textContent).toContain(`0 of 2 picked`);
    expect(rows()).toEqual([`storefront shopkit`, `product-health`]);

    await tick(`storefront`);
    expect(sent.at(-1)).toEqual({ shell: false, extensions: [`storefront`] });
    expect(document.body.textContent).toContain(`1 of 2 picked`);
});

it(`keeps a name the profile holds that is no enabled extension here, so it can be taken back`, async () => {
    tools.value = { extensions: [`storefront`, `acme.gone`] };
    await mount();
    expect(rows()).toEqual([`storefront shopkit`, `product-health`, `acme.gone Not enabled`]);
    await tick(`acme.gone`);
    expect(sent.at(-1)).toEqual({ extensions: [`storefront`] });
});

it(`lifts the limit back to every enabled extension, stored as nothing`, async () => {
    tools.value = { files: `read`, extensions: [`storefront`] };
    await mount();
    await choose(`No limit`);
    expect(sent.at(-1)).toEqual({ files: `read`, extensions: undefined });
    expect(rows()).toEqual([]);
});
