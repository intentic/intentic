import { effectScope, nextTick, ref } from "vue";
import { rememberPer, useDraft, useTrimmedDraft } from "@intentic/ui";

// The seeding rule carries a bug's history (see the composable): a dirty-check guard once blocked the INITIAL
// seed, because an empty draft always differs from a saved value. These pin the three states the seed
// comparison tells apart: not yet seeded, untouched, and the user's own typing.
describe(`useDraft`, () => {
    const drafted = (saved: ReturnType<typeof ref<string | undefined>>) => effectScope().run(() => useDraft(() => saved.value))!;

    it(`seeds an empty draft from the first loaded value`, async () => {
        const saved = ref<string | undefined>(undefined);
        const draft = drafted(saved);
        expect(draft.value).toBe(``);

        saved.value = `pnpm test`;
        await nextTick();
        expect(draft.value).toBe(`pnpm test`);
    });

    it(`never overwrites the user's own typing`, async () => {
        const saved = ref<string | undefined>(`one`);
        const draft = drafted(saved);
        draft.value = `one, edited`;

        saved.value = `two`;
        await nextTick();
        expect(draft.value).toBe(`one, edited`);

        // The edit committed (saved now equals it): from here the draft is untouched again and follows.
        saved.value = `one, edited`;
        await nextTick();
        saved.value = `three`;
        await nextTick();
        expect(draft.value).toBe(`three`);
    });

    it(`treats undefined as not-loaded, not as empty`, async () => {
        const saved = ref<string | undefined>(`kept`);
        const draft = drafted(saved);

        saved.value = undefined;
        await nextTick();
        expect(draft.value).toBe(`kept`);

        // An empty SAVED value is a real value and seeds like any other.
        saved.value = ``;
        await nextTick();
        expect(draft.value).toBe(``);
    });
});

// A setting saved as `text.trim()` under a document editor whose text always ends in the gap after its last block.
describe(`useTrimmedDraft`, () => {
    const drafted = (saved: ReturnType<typeof ref<string | undefined>>) => effectScope().run(() => useTrimmedDraft(() => saved.value))!;

    it(`reads the saved value as the draft once a save wrote the draft trimmed, so nothing is left unsaved`, async () => {
        const saved = ref<string | undefined>(`Be brief.`);
        const { draft, stored } = drafted(saved);
        draft.value = `Be brief. Cite files.\n\n`;
        expect(stored.value).toBe(`Be brief.`);

        saved.value = draft.value.trim();
        await nextTick();

        expect(stored.value).toBe(`Be brief. Cite files.\n\n`);
        expect(draft.value).toBe(`Be brief. Cite files.\n\n`);
    });

    it(`follows a change made elsewhere while the draft differs from the saved value only at its ends`, async () => {
        const saved = ref<string | undefined>(`one`);
        const { draft } = drafted(saved);
        draft.value = `one\n\n`;

        saved.value = `two`;
        await nextTick();

        expect(draft.value).toBe(`two`);
    });
});

describe(`a draft with a name`, () => {
    beforeEach(() => {
        localStorage.clear();
        rememberPer(() => `one`);
    });
    afterEach(() => rememberPer(() => undefined));

    const visit = (saved: () => string | undefined) => {
        const scope = effectScope();
        const drafted = scope.run(() => useTrimmedDraft(saved, `agent.instructions`))!;
        return { ...drafted, leave: () => scope.stop() };
    };

    it(`is there again when its writer comes back to the page, and gone once it is what is saved`, async () => {
        const saved = ref<string | undefined>(`one`);
        const first = visit(() => saved.value);
        first.draft.value = `one, and what I was writing`;
        first.leave();

        const second = visit(() => saved.value);
        expect(second.draft.value).toBe(`one, and what I was writing`);
        saved.value = `one, and what I was writing`;
        await nextTick();
        second.leave();
        expect(localStorage.length).toBe(0);

        saved.value = `rewritten elsewhere`;
        const third = visit(() => saved.value);
        expect(third.draft.value).toBe(`rewritten elsewhere`);
        third.leave();
    });

    // An automation's instructions write themselves as their page is left, so words brought back over a text saved since
    // would replace it with nobody having typed or pressed anything (2026-12-26).
    it(`gives way to a text saved elsewhere since it was written, known at once or a moment later`, async () => {
        const saved = ref<string | undefined>(`one`);
        const write = (): void => {
            const visited = visit(() => saved.value);
            visited.draft.value = `one, and what I was writing`;
            visited.leave();
        };

        write();
        saved.value = `rewritten elsewhere`;
        const known = visit(() => saved.value);
        expect(known.draft.value).toBe(`rewritten elsewhere`);
        known.leave();
        expect(localStorage.length).toBe(0);

        saved.value = `one`;
        write();
        const late = visit(() => saved.value);
        expect(late.draft.value).toBe(`one, and what I was writing`);
        saved.value = `rewritten elsewhere`;
        await nextTick();
        expect(late.draft.value).toBe(`rewritten elsewhere`);
        late.leave();
        expect(localStorage.length).toBe(0);
    });

    it(`stays over a text saved elsewhere once its writer types on`, async () => {
        const saved = ref<string | undefined>(`one`);
        const first = visit(() => saved.value);
        first.draft.value = `one, and`;
        first.leave();

        const second = visit(() => saved.value);
        second.draft.value = `one, and more`;
        saved.value = `rewritten elsewhere`;
        await nextTick();
        expect(second.draft.value).toBe(`one, and more`);
        second.leave();
    });
});
