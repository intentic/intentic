// Pins what a role's What it is told tab says (2026-12-25): whose system prompt it runs on, resolved through the sandbox's
// own choice; that text typed into its own prompt is never lost to a tab left or a save refused, nor drawn empty while it
// could not be read; and how much of what the sandbox sends ahead of a message it gets.
import "@intentic/testing/dom";
import type { Loaded } from "@intentic/extension-api";
import { type RoleKit, TURN_BRIEFING_FIXTURES, TURN_BRIEFING_NOTES, type TurnBriefingNoteId } from "@intentic/sandbox-contract/schemas/roles";
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import { waitFor } from "@intentic/testing/bun";
import * as uiOriginal from "@intentic/ui";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { computed, defineComponent, h, nextTick, reactive, ref } from "vue";
import * as routerOriginal from "vue-router";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { type DetailLevel, PAGE_DETAIL } from "../../../parts/sandbox/detailLevel";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import { RouterLinkStub } from "../../../testing/routerLinkStub";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import type { RoleDraft } from "./RoleForm.vue";

const draw = mounting();

// The kit as the daemon has it, and what the view has of it.
const stored = ref<RoleKit>({ prompt: ``, skills: [] });
const state = ref<`ready` | `waiting` | `failed`>(`ready`);
const retry = jest.fn();
const loaded = computed((): Loaded<RoleKit> =>
    state.value === `waiting`
        ? { state: `waiting`, since: 0, retry: undefined }
        : state.value === `failed`
          ? { state: `failed`, error: `The daemon did not answer.`, retry }
          : { state: `ready`, data: stored.value, refreshing: false, refreshError: undefined },
);
jest.doMock(`../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: () => ({ query: { data: computed(() => (state.value === `ready` ? stored.value : undefined)) }, loaded }),
}));

const savePrompt = jest.fn(async ({ prompt }: { id: string; prompt: string }) => {
    stored.value = { ...stored.value, prompt };
    return { ok: true as const };
});
const readSkill = jest.fn(async ({ name }: { id: string; name: string }) => ({
    name,
    description: `Use when a parcel is missing.`,
    body: `Look the order up first.`,
}));
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ roles: { savePrompt, readSkill } }) }));

const sandboxPrompt = ref<SystemPromptMode>(`intentic`);
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({ settings: computed(() => ({ systemPromptMode: sandboxPrompt.value })) }),
}));
const realRouter = { ...routerOriginal };
jest.doMock(`vue-router`, () => ({ ...realRouter, RouterLink: RouterLinkStub }));

// The document surface is the kit's own and has its own suite; what is under test is what this tab hands it.
interface Doc {
    readonly modelValue: string;
    readonly stored: string;
    readonly save: string;
    readonly editable: boolean;
}
let doc: Doc | undefined;
let typeDoc: ((text: string) => void) | undefined;
let saveDoc: (() => void) | undefined;
const focused = jest.fn();
const realUi = { ...uiOriginal };
jest.doMock(`@intentic/ui`, () => ({
    ...realUi,
    MarkdownDocument: defineComponent({
        props: {
            modelValue: { type: String, required: true },
            stored: String,
            save: String,
            editable: Boolean,
            saving: Boolean,
            frame: String,
            label: String,
            placeholder: String,
            maxChars: Number,
        },
        emits: [`update:modelValue`, `save`],
        setup(props, { emit, slots, expose }) {
            doc = props as unknown as Doc;
            typeDoc = (text) => emit(`update:modelValue`, text);
            saveDoc = () => emit(`save`, props.modelValue);
            expose({ focus: focused });
            return () => h(`div`, { class: `prompt-doc` }, [props.modelValue, slots[`note`]?.(), slots[`actions`]?.()]);
        },
    }),
}));

const { default: RoleToldFields } = await import("./RoleToldFields.vue");
const { holdPrompt } = await import("./useRoleKit");

const level = ref<DetailLevel>(`simple`);
const draftOf = (over: Partial<RoleDraft> = {}): RoleDraft =>
    reactive({
        original: `maya`,
        label: `Maya`,
        brief: ``,
        capabilities: [],
        systemPromptMode: undefined,
        omitNotes: [] as TurnBriefingNoteId[],
        ...over,
    }) as unknown as RoleDraft;
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const mount = async (draft: RoleDraft = draftOf()): Promise<HTMLElement> => {
    const host = draw(
        RoleToldFields,
        { draft },
        {
            plugins: [(app) => app.use(PrimeVue), installI18n],
            provides: [
                provided(PAGE_DETAIL, {
                    level: computed({ get: () => level.value, set: (next) => void (level.value = next) }),
                    land: () => undefined,
                }),
            ],
        },
    );
    await settle();
    return host;
};
const said = (host: HTMLElement): string => host.textContent ?? ``;
const press = async (host: HTMLElement, label: string): Promise<void> => {
    const button = [...host.querySelectorAll<HTMLElement>(`button, [role="radio"], [role="tab"]`)].find((entry) =>
        (entry.textContent ?? ``).includes(label),
    );
    expect(button, `no button labelled ${label}`).toEqual(expect.any(Object));
    button!.click();
    await settle();
};
const author = (host: HTMLElement): string | null | undefined => host.querySelector(`[data-role-prompt-of]`)?.getAttribute(`data-author`);
const row = (host: HTMLElement): string => host.querySelector(`[data-role-prompt-of]`)?.textContent ?? ``;

afterEach(() => {
    stored.value = { prompt: ``, skills: [] };
    state.value = `ready`;
    sandboxPrompt.value = `intentic`;
    level.value = `simple`;
    holdPrompt(`maya`, undefined);
    doc = undefined;
    typeDoc = undefined;
    saveDoc = undefined;
    savePrompt.mockClear();
    readSkill.mockClear();
    focused.mockClear();
    retry.mockClear();
});

describe(`whose prompt it runs on`, () => {
    test(`a role that follows the sandbox is named by what the sandbox runs on`, async () => {
        const host = await mount();
        expect(author(host)).toBe(`intentic`);
        expect(row(host)).toContain(`Same as the sandbox`);

        sandboxPrompt.value = `claude`;
        await nextTick();
        expect(author(host)).toBe(`claude`);
        sandboxPrompt.value = `custom`;
        await nextTick();
        expect(author(host)).toBe(`sandbox`);
        expect(host.querySelector(`.prompt-doc`)).toBeNull();
    });

    test(`a pick is written to the draft, and following the sandbox again stores nothing`, async () => {
        const draft = draftOf();
        const host = await mount(draft);
        await press(host, `Claude`);
        expect(draft.systemPromptMode).toBe(`claude`);
        expect(author(host)).toBe(`claude`);
        expect(row(host)).toContain(`On this role only`);
        await press(host, `Sandbox`);
        expect(draft.systemPromptMode).toBeUndefined();
    });

    test(`its own prompt with nothing in it says whose is used, and takes the caret when just asked for`, async () => {
        const host = await mount();
        await press(host, `Own`);
        expect(author(host)).toBe(`role`);
        expect(row(host)).toContain(`Sandbox's until written`);
        expect(focused).toHaveBeenCalledTimes(1);

        // One a role came with leaves the caret where it is.
        focused.mockClear();
        draw.unmount();
        await mount(draftOf({ systemPromptMode: `custom` }));
        expect(focused).not.toHaveBeenCalled();
    });

    test(`text it wrote and no longer runs on is said to be kept`, async () => {
        stored.value = { prompt: `Sign off as Maya.`, skills: [] };
        const host = await mount(draftOf({ systemPromptMode: `intentic` }));
        expect(said(host)).toContain(`Its own text is kept, not used.`);
        await press(host, `Own`);
        expect(said(host)).not.toContain(`Its own text is kept`);
        expect(doc?.modelValue).toBe(`Sign off as Maya.`);
    });
});

describe(`its own text`, () => {
    test(`offers a Save only once there is something to save, and puts it away when that lands`, async () => {
        stored.value = { prompt: `Sign off as Maya.`, skills: [] };
        await mount(draftOf({ systemPromptMode: `custom` }));
        expect(doc?.save).toBe(`none`);

        typeDoc!(`Sign off as Maya, acme support.\n`);
        await nextTick();
        expect(doc?.save).toBe(`explicit`);
        saveDoc!();
        await waitFor(() => expect(doc?.save).toBe(`none`));
        expect(savePrompt).toHaveBeenCalledWith({ id: `maya`, prompt: `Sign off as Maya, acme support.` });
    });

    test(`keeps what was typed through a tab left and a save refused, and Cancel takes it back`, async () => {
        stored.value = { prompt: `Sign off as Maya.`, skills: [] };
        const draft = draftOf({ systemPromptMode: `custom` });
        await mount(draft);
        typeDoc!(`Half a thought`);
        await nextTick();
        draw.unmount();

        const host = await mount(draft);
        expect(doc?.modelValue).toBe(`Half a thought`);
        expect(doc?.save).toBe(`explicit`);

        savePrompt.mockRejectedValueOnce(new Error(`The disk is full.`));
        saveDoc!();
        await waitFor(() => expect(said(host)).toContain(`The disk is full.`));
        expect(doc?.modelValue).toBe(`Half a thought`);

        await press(host, `Cancel`);
        expect(doc?.modelValue).toBe(`Sign off as Maya.`);
        expect(said(host)).not.toContain(`The disk is full.`);
        draw.unmount();
        await mount(draft);
        expect(doc?.modelValue).toBe(`Sign off as Maya.`);
    });

    test(`a save that lands after its tab was left holds nothing back`, async () => {
        stored.value = { prompt: `Sign off as Maya.`, skills: [] };
        const draft = draftOf({ systemPromptMode: `custom` });
        await mount(draft);
        typeDoc!(`Sign off as acme.`);
        await nextTick();
        saveDoc!();
        draw.unmount();
        await waitFor(() => expect(stored.value.prompt).toBe(`Sign off as acme.`));
        await settle();

        // Changed by an agent since: what was saved from here is no longer the reader's own unsaved text.
        stored.value = { prompt: `Sign off as Owen.`, skills: [] };
        await mount(draft);
        expect(doc?.modelValue).toBe(`Sign off as Owen.`);
        expect(doc?.save).toBe(`none`);
    });
});

describe(`a kit not in hand`, () => {
    test(`one that could not be read is said once, with a retry, and never drawn as empty`, async () => {
        state.value = `failed`;
        const host = await mount(draftOf({ systemPromptMode: `custom` }));
        expect(said(host)).toContain(`The daemon did not answer.`);
        expect(host.querySelector(`.prompt-doc`)).toBeNull();
        expect(said(host)).not.toContain(`None yet`);
        expect(row(host)).not.toContain(`Sandbox's until written`);
        await press(host, `Try again`);
        expect(retry).toHaveBeenCalledTimes(1);
    });

    test(`one still being read is not drawn as empty either, and nothing can be written over it`, async () => {
        state.value = `waiting`;
        const host = await mount(draftOf({ systemPromptMode: `custom` }));
        expect(host.querySelector(`.prompt-doc`)).toBeNull();
        expect(said(host)).not.toContain(`None yet`);
        const write = [...host.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => (button.textContent ?? ``).includes(`Write a skill`));
        expect(write?.disabled).toBe(true);
    });
});

test(`a skill is its name and when it is used, read only once opened`, async () => {
    stored.value = { prompt: ``, skills: [{ name: `refund-macro`, description: `Use when a parcel is missing.` }] };
    const host = await mount();
    expect(said(host)).toContain(`refund-macro`);
    expect(said(host)).toContain(`Use when a parcel is missing.`);
    expect(readSkill).not.toHaveBeenCalled();
    await press(host, `refund-macro`);
    expect(readSkill).toHaveBeenCalledWith({ id: `maya`, name: `refund-macro` });
});

describe(`the notes sent ahead of a message`, () => {
    const MAP = TURN_BRIEFING_NOTES.find((note) => note.id === `map`)!;
    const all = TURN_BRIEFING_NOTES.length;
    const line = (host: HTMLElement, id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-note="${id}"]`)!;
    const flip = async (host: HTMLElement, id: string): Promise<void> => {
        line(host, id).querySelector<HTMLInputElement>(`input[type="checkbox"]`)!.click();
        await nextTick();
    };

    test(`every note is one switch behind the row, and one switched off says what the role loses`, async () => {
        level.value = `advanced`;
        const draft = draftOf();
        const host = await mount(draft);
        expect(host.querySelector(`[data-note]`)).toBeNull();
        await press(host, `All ${all} notes`);
        expect([...host.querySelectorAll(`[data-note]`)].map((entry) => entry.getAttribute(`data-note`))).toEqual(
            TURN_BRIEFING_NOTES.map((note) => note.id),
        );
        expect(line(host, `map`).textContent?.trim()).toBe(MAP.label);

        await flip(host, `map`);
        expect(draft.omitNotes).toEqual([`map`]);
        expect(said(host)).toContain(`${all - 1} of ${all} notes`);
        expect(said(host)).toContain(`Without ${MAP.label}`);
        expect(line(host, `map`).textContent).toContain(`Finds its way by listing folders`);

        await flip(host, `map`);
        expect(draft.omitNotes).toEqual([]);
        expect(said(host)).toContain(`All ${all} notes`);
    });

    test(`the ones no role drops are listed on asking`, async () => {
        level.value = `advanced`;
        const host = await mount();
        await press(host, `All ${all} notes`);
        expect(said(host)).not.toContain(TURN_BRIEFING_FIXTURES[0]!);
        await press(host, `${TURN_BRIEFING_FIXTURES.length} more are always sent`);
        for (const fixture of TURN_BRIEFING_FIXTURES) {
            expect(said(host)).toContain(fixture);
        }
    });

    test(`Simple lists them only for a role that goes without one, and not away from under the press`, async () => {
        const plain = await mount();
        expect(said(plain)).not.toContain(`All ${all} notes`);
        draw.unmount();

        const host = await mount(draftOf({ omitNotes: [`map`] }));
        await press(host, `${all - 1} of ${all} notes`);
        await flip(host, `map`);
        expect(said(host)).toContain(`All ${all} notes`);
    });
});
