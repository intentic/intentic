// The `@` picker as one list under one highlight the parent drives: the settings a word names, then files, then the
// settings that only hide its letters; a drilled kind puts the files away.
import "@intentic/testing/dom";
import { h, nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";
import type { QuickPick, QuickPickSources } from "./composerQuickPick";

// modelPickerState imports conversation.ts for the live catalogs; stub its side-effects so the import is inert.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({ sandboxRequest: jest.fn() }));
jest.doMock("../../../models/conversations/accounts/useChat-catalog", () => ({ loadProviderModels: jest.fn(async () => {}) }));
// The other-boxes poll is the placement menu's concern; here it only has to be started and stopped.
jest.doMock("../../../models/sandbox/live/fleetAcross", () => ({ subscribe: () => () => {} }));
// The file list under the settings, driven by hand; `asked` is what the picker asked it for.
const files = ref<readonly string[]>([`src/high.ts`, `docs/highlights.md`]);
let asked = (): [string, boolean] => [``, false];
jest.doMock("../../../models/workspace/search/useFuzzyFiles", () => ({
    useFuzzyFiles: (query: { value: string }, active: { value: boolean }) => {
        asked = () => [query.value, active.value];
        return { paths: files, floor: ref(1), searching: ref(false), pending: ref(false), truncated: ref(false), error: ref(undefined) };
    },
}));

const { default: ChatMentionPopover } = await import("./ChatMentionPopover.vue");

const SOURCES: QuickPickSources = {
    role: undefined,
    sandbox: { runners: [], boxes: [], box: undefined, runner: undefined },
    model: undefined,
    effort: { options: [{ label: `High`, value: `high` }], picked: `high` },
};

const mount = mounting();

it(`walks settings, files and coincidences with one highlight, and searches no files while drilled`, async () => {
    const picks: QuickPick[] = [];
    const query = ref(`hi`);
    const popover = ref<{ move: (delta: number) => void; pickActive: () => boolean }>();
    mount({ render: () => h(ChatMentionPopover, { ref: popover, query: query.value, sources: SOURCES, filesOffered: true, onPick: (pick: QuickPick) => picks.push(pick) }) });
    await nextTick();
    expect(asked()).toEqual([`hi`, true]);
    for (const delta of [0, 1, 1, 1]) {
        popover.value!.move(delta);
        await nextTick();
        expect(popover.value!.pickActive()).toBe(true);
    }
    expect(picks).toMatchObject([
        { kind: `effort`, value: `high` },
        { kind: `file`, path: `src/high.ts` },
        { kind: `file`, path: `docs/highlights.md` },
        { kind: `drill`, into: `sandbox` },
    ]);

    query.value = `effort:zzz`;
    await nextTick();
    expect(asked()).toEqual([``, false]);
    expect(popover.value!.pickActive()).toBe(false);
});
