// The Changelog row on Agent ▸ Finishing: the repositories that get release notes are its value, by name while they fit, and
// the value opens a tick for each. What is written back is the setting's own list, whatever else it names.
import "@intentic/testing/dom";
import { type ServedSettings, ServedSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import * as uiOriginal from "@intentic/ui";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { SANDBOX_SETTINGS_KEY, type SandboxSettingsSeam } from "../../../../models/sandbox/useSandboxSettings";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { namedRepositories } from "./agentChangelog";

const draw = mounting();

const all = ref<string[]>([]);
const known = ref(true);
jest.doMock(`../../../../models/workspace/tree/useRepos`, () => ({ useRepos: () => ({ all, known }) }));

// The panel's frame measures its anchor and shuts on a zero-size one, which every element in this DOM is; it just draws
// its slot while open.
jest.doMock(`@intentic/ui`, () => ({
    ...uiOriginal,
    ResponsiveOverlay: defineComponent({
        props: { modelValue: Boolean, anchor: Object, header: String, side: String, cross: String },
        emits: [`update:modelValue`],
        setup(props, { slots }) {
            return () => (props.modelValue ? h(`div`, { class: `picker` }, slots[`default`]?.()) : null);
        },
    }),
}));

const { default: AgentChangelog } = await import("./AgentChangelog.vue");

const settings = ref<ServedSettings | undefined>();
const patch = jest.fn((fields: Partial<ServedSettings>) => {
    settings.value = { ...settings.value!, ...fields };
});
const sandbox: SandboxSettingsSeam = { settings: computed(() => settings.value), patch, refusal: computed(() => undefined) };

const mount = async (changelogRepos: string[]): Promise<HTMLElement> => {
    settings.value = ServedSettingsSchema.parse({ changelogRepos });
    const host = draw(AgentChangelog, {}, { plugins: [(app) => app.use(PrimeVue)], provides: [provided(SANDBOX_SETTINGS_KEY, sandbox)] });
    await nextTick();
    return host;
};
const value = (host: HTMLElement): HTMLButtonElement | null => host.querySelector<HTMLButtonElement>(`button[aria-haspopup="dialog"]`);
const shown = (host: HTMLElement): string | undefined => value(host)?.textContent?.replaceAll(/\s+/gu, ` `).trim();
const open = async (host: HTMLElement): Promise<void> => {
    value(host)!.click();
    await nextTick();
};
const tick = async (name: string): Promise<void> => {
    const line = [...document.querySelectorAll<HTMLLabelElement>(`.picker label`)].find(
        (label) => label.querySelector(`[data-select-title]`)?.textContent === name,
    )!;
    line.querySelector<HTMLInputElement>(`input`)!.click();
    await nextTick();
};

beforeEach(() => {
    all.value = [`api`, `web`, `extensions/docs`];
    known.value = true;
    patch.mockClear();
});

test("the value is off, then the ones that are on, then every repository", async () => {
    expect(shown(await mount([]))).toBe(`Off`);
    expect(shown(await mount([`web`]))).toBe(`web`);
    expect(shown(await mount([`root`, `api`, `web`, `extensions/docs`]))).toBe(`Every repository`);
});

test("a name past the second is counted on the row and still spoken", async () => {
    const host = await mount([`extensions/docs`, `api`, `web`]);

    expect(shown(host)).toBe(`api, web+1`);
    expect(value(host)?.getAttribute(`aria-label`)).toBe(`Write release notes in commits: api, web, extensions/docs`);
});

test("a tick changes the row it was opened from, and writes the whole list back", async () => {
    const host = await mount([`web`]);
    await open(host);

    await tick(`extensions/docs`);
    expect(patch).toHaveBeenLastCalledWith({ changelogRepos: [`web`, `extensions/docs`] });
    expect(shown(host)).toBe(`web, docs`);

    await tick(`web`);
    expect(patch).toHaveBeenLastCalledWith({ changelogRepos: [`extensions/docs`] });
    expect(shown(host)).toBe(`docs`);
});

test("every repository is one tick on and one tick off, and a name that is no repository now is left as it was", async () => {
    const host = await mount([`gone`, `web`]);
    expect(shown(host)).toBe(`web`);
    await open(host);

    await tick(`Every repository`);
    expect(patch).toHaveBeenLastCalledWith({ changelogRepos: [`gone`, `web`, `root`, `api`, `extensions/docs`] });
    expect(shown(host)).toBe(`Every repository`);

    await tick(`Every repository`);
    expect(patch).toHaveBeenLastCalledWith({ changelogRepos: [`gone`] });
    expect(shown(host)).toBe(`Off`);
});

test("a workspace with no repository but its own has a switch and nothing to pick", async () => {
    all.value = [];
    const host = await mount([]);
    expect(value(host)).toBeNull();

    host.querySelector<HTMLInputElement>(`input`)!.click();
    await nextTick();

    expect(patch).toHaveBeenLastCalledWith({ changelogRepos: [`root`] });
});

test("until the repositories are read the row names what the setting does, and opens nothing", async () => {
    all.value = [];
    known.value = false;
    const host = await mount([`web`]);

    expect(shown(host)).toBe(`web`);
    expect(value(host)?.disabled).toBe(true);
});

test("a repository goes by its own name, or by its path where another shares it", () => {
    const repos = [`root`, `docs`, `extensions/docs`, `extensions/issues`];

    expect(namedRepositories([`extensions/issues`], repos, `Workspace`)).toEqual({ names: `issues`, more: 0 });
    expect(namedRepositories([`root`, `extensions/docs`, `extensions/issues`], repos, `Workspace`)).toEqual({ names: `Workspace, extensions/docs`, more: 1 });
});
