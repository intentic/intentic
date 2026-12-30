// One skill as a page: what was typed survives the tab being switched away and a refused save, and a saved draft takes
// its tab's place.
import "@intentic/testing/dom";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { SkillBody, SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { stubGlobal } from "@intentic/testing/bun";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";

// BrandMark fetches a mark from an icon CDN; stubbed to fail like an offline sandbox, falling to the glyph tier.
stubGlobal(`fetch`, () => Promise.resolve({ ok: false, text: () => Promise.resolve(``) }));

const skills = ref<SkillSummary[]>([]);
const body = ref<SkillBody | undefined>();
const saveMutate = jest.fn();
const removeMutate = jest.fn();
const setTested = jest.fn();
const gone = jest.fn();
const edited = jest.fn();

const ready = <T>(data: T) => ({ state: `ready` as const, data, refreshing: false, refreshError: undefined });

jest.doMock(`../../environment/useSkills`, () => ({
    useSkills: () => ({
        skills,
        settings: ref({}),
        loaded: computed(() => ready([skills.value, {}])),
        save: { mutateAsync: saveMutate, isPending: ref(false) },
        remove: { mutate: removeMutate },
        setEnabled: () => undefined,
        refusal: ref(undefined),
        setTested,
        testRefusal: ref(undefined),
    }),
}));
jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: () => ({ query: { data: body }, loaded: computed(() => ready(body.value)) }),
}));
const vueQuery = await import(`@tanstack/vue-query`);
jest.doMock(`@tanstack/vue-query`, () => ({ ...vueQuery, useQueryClient: () => ({ invalidateQueries: async () => undefined }) }));
jest.doMock(`vue-router`, () => ({
    useRouter: () => ({ push: jest.fn() }),
    RouterLink: defineComponent({
        props: { to: { type: [String, Object], required: true } },
        setup:
            (_, { slots }) =>
            () =>
                h(`a`, {}, slots[`default`]?.()),
    }),
}));
jest.doMock(`../../../../models/capabilities/useCapabilities`, () => ({ useCapabilities: () => ({ capabilities: ref<CapabilitySummary[]>([]) }) }));
jest.doMock(`../../../../models/extensions/useExtensions`, () => ({ useExtensions: () => ({ enabled: ref<ExtensionSummary[]>([]) }) }));

const { default: SkillPage } = await import("./SkillPage.vue");
const { dropDraft, heldDraft, holdDraft, NEW_SKILL } = await import("./skillDrafts");
const { openBeside, useSidePanel, closeAllTabs } = await import("../../../../workbench/side/sideTabs");

const own = (over: Partial<SkillSummary> = {}): SkillSummary => ({
    id: `notes`,
    name: `notes`,
    description: `Use when the user asks for notes.`,
    origin: `own`,
    enabled: true,
    switchable: true,
    editable: true,
    removable: true,
    ...over,
});

let app: App | undefined;

const mount = (skill: string, name = skill): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(SkillPage, { skill, name, onGone: gone, onEdited: edited }) });
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};

const unmount = (): void => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
};

afterEach(() => {
    unmount();
    skills.value = [];
    body.value = undefined;
    for (const fn of [removeMutate, setTested, gone, edited]) {
        fn.mockClear();
    }
    saveMutate.mockReset();
    dropDraft(`notes`);
    dropDraft(NEW_SKILL);
});

const button = (host: HTMLElement, label: string): HTMLElement | undefined =>
    [...host.querySelectorAll<HTMLElement>(`button`)].find((element) => element.textContent?.trim() === label);
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const typeInto = async (field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await nextTick();
};

test(`a loose file deletes from its facts, on a second press, and says it is gone`, async () => {
    skills.value = [own({ id: `scratch`, name: `scratch`, origin: `dropped`, switchable: false, editable: false })];
    body.value = { id: `scratch`, name: `scratch`, body: `Body.`, folder: `.agents/skills/scratch`, files: [] };
    const host = mount(`scratch`);
    await settle();
    button(host, `Delete this skill`)?.click();
    await nextTick();
    expect(removeMutate).not.toHaveBeenCalled();
    button(host, `Delete`)?.click();
    expect(removeMutate).toHaveBeenCalledWith(`scratch`);
    expect(gone).toHaveBeenCalledTimes(1);
});

test(`the reader's own skill is written where it is read, and what was typed outlives the tab being switched away`, async () => {
    skills.value = [own()];
    body.value = { id: `notes`, name: `notes`, body: `Take notes.`, files: [] };
    const first = mount(`notes`);
    await settle();
    expect(button(first, `Save changes`)?.hasAttribute(`disabled`)).toBe(true);
    await typeInto(first.querySelector(`textarea`)!, `Use when the user asks for meeting notes.`);
    expect(heldDraft(`notes`)?.description).toBe(`Use when the user asks for meeting notes.`);
    // Said once, so a host that replaces what it shows on the next open keeps this one.
    expect(edited).toHaveBeenCalledTimes(1);
    unmount();

    // Another tab was picked and this one picked again: the page mounts afresh, on what was typed.
    const again = mount(`notes`);
    await settle();
    expect(again.querySelector<HTMLTextAreaElement>(`textarea`)?.value).toBe(`Use when the user asks for meeting notes.`);
    button(again, `Save changes`)?.click();
    await settle();
    expect(saveMutate).toHaveBeenCalledWith({ name: `notes`, description: `Use when the user asks for meeting notes.`, body: `Take notes.` });
    expect(heldDraft(`notes`)).toBeUndefined();
});

test(`a refused save keeps what was typed and says why beside Save`, async () => {
    skills.value = [own()];
    body.value = { id: `notes`, name: `notes`, body: `Take notes.`, files: [] };
    saveMutate.mockRejectedValueOnce(new Error(`disk is full`));
    const host = mount(`notes`);
    await settle();
    await typeInto(host.querySelector(`textarea`)!, `Use when the user asks for meeting notes.`);
    button(host, `Save changes`)?.click();
    await settle();
    expect(host.textContent).toContain(`disk is full`);
    expect(host.querySelector<HTMLTextAreaElement>(`textarea`)?.value).toBe(`Use when the user asks for meeting notes.`);
    expect(heldDraft(`notes`)).toMatchObject({ description: `Use when the user asks for meeting notes.` });
});

test(`a skill nobody tests offers the test, one that cannot go without says nothing of it`, async () => {
    const all = { judged: 412, right: 330, failed: 21 };
    skills.value = [own({ testable: true, results: { own: { judged: 58, right: 49, failed: 2 }, all } })];
    body.value = { id: `notes`, name: `notes`, body: `Take notes.`, files: [] };
    const host = mount(`notes`);
    await settle();
    expect(host.textContent).toContain(`84% right the first time`);
    expect(host.textContent).toContain(`of 58 conversations (80% overall)`);
    button(host, `Test if it helps`)?.click();
    expect(setTested).toHaveBeenCalledWith(expect.objectContaining({ name: `notes` }), true);

    skills.value = [own({ testable: false })];
    await nextTick();
    expect(button(host, `Test if it helps`)).toBeUndefined();
});

test(`a running test counts each half and can be stopped, a finished one says what it found and by how much`, async () => {
    const since = `2026-12-30T00:00:00.000Z`;
    const running = { since, outcome: `running` as const, with: { judged: 46, right: 40, failed: 1 }, without: { judged: 41, right: 33, failed: 2 }, side: 150 };
    skills.value = [own({ testable: true, trial: running })];
    body.value = { id: `notes`, name: `notes`, body: `Take notes.`, files: [] };
    const host = mount(`notes`);
    await settle();
    expect(host.textContent).toContain(`of 150 conversations each`);
    // How far it is, never how it is going: a test read half way and stopped there finds what is not there.
    expect(host.textContent).not.toContain(`%`);
    button(host, `Stop`)?.click();
    expect(setTested).toHaveBeenLastCalledWith(expect.objectContaining({ name: `notes` }), false);

    const full = { judged: 150, failed: 2 };
    skills.value = [own({ testable: true, trial: { ...running, outcome: `hurts`, with: { ...full, right: 114 }, without: { ...full, right: 133 }, difference: { points: -13, low: -21, high: -4 } } })];
    await nextTick();
    expect(host.textContent).toContain(`It makes results worse`);
    expect(host.textContent).toContain(`-13 points (-21 to -4)`);
    button(host, `Test again`)?.click();
    expect(setTested).toHaveBeenLastCalledWith(expect.objectContaining({ name: `notes` }), true);
});

test(`a new skill can't take a name already in the list`, async () => {
    skills.value = [own()];
    const host = mount(NEW_SKILL, `New skill`);
    await settle();
    await typeInto(host.querySelector<HTMLInputElement>(`input.font-mono`)!, `notes`);
    expect(host.textContent).toContain(`There's already a skill called notes.`);
});

test(`a new skill saved behind another tab replaces the creating tab without stealing focus`, async () => {
    const panel = useSidePanel();
    openBeside(`skill`, { skill: NEW_SKILL, name: `New skill` }, { keep: true });
    const writing = Promise.withResolvers<void>();
    saveMutate.mockReturnValueOnce(writing.promise);
    holdDraft(NEW_SKILL, { name: `changelog`, description: `Use when asked for a changelog.`, body: `Group by Added, Changed, Fixed.` });
    const host = mount(NEW_SKILL, `New skill`);
    await settle();
    // The head follows the name, so what is being made is visible before it exists.
    expect(host.querySelector(`h1`)?.textContent).toContain(`changelog`);
    button(host, `Add skill`)?.click();
    await settle();
    expect(saveMutate).toHaveBeenCalledWith({
        name: `changelog`,
        description: `Use when asked for a changelog.`,
        body: `Group by Added, Changed, Fixed.`,
    });
    unmount();
    openBeside(`skill`, { skill: `notes`, name: `notes` }, { keep: true });
    const focused = panel.active.value;
    writing.resolve();
    await settle();
    expect(panel.tabs.value.map((tab) => tab.input[`skill`])).toEqual([`changelog`, `notes`]);
    expect(panel.active.value).toBe(focused);
    closeAllTabs();
    expect(heldDraft(NEW_SKILL)).toBeUndefined();
});
