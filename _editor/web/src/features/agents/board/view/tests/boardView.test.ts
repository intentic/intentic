import { effectScope, nextTick, ref } from "vue";
import { ARCHIVE_PAGE, useBoardView, VIEW_START, windowedIn } from "../boardView";

it(`opens the archive at one page, reads a new query's list from its first page, and keeps the lane's expand through a visit`, async () => {
    const needle = ref(``);
    const scope = effectScope();
    const { view, move } = scope.run(() => useBoardView(needle))!;
    move({ kind: `expand` });
    move({ kind: `door` });
    move({ kind: `more` });
    move({ kind: `beyond` });
    move({ kind: `purged` });
    expect(view.value).toEqual({ archive: true, all: true, shown: 2 * ARCHIVE_PAGE, beyond: false, purged: true });

    needle.value = `login`;
    await nextTick();
    expect(view.value).toEqual({ archive: true, all: true, shown: ARCHIVE_PAGE, beyond: false, purged: true });

    // A link uncovers its card without resetting a thing; one already uncovered re-runs nothing.
    move({ kind: `more` });
    const deep = view.value;
    move({ kind: `uncover`, into: `archive` });
    move({ kind: `uncover`, into: `lane` });
    expect(view.value).toBe(deep);

    move({ kind: `door` });
    expect(view.value).toMatchObject({ archive: false, all: true, purged: false });
    move({ kind: `door` });
    expect(view.value).toMatchObject({ archive: true, shown: ARCHIVE_PAGE });
    scope.stop();
});

it(`windows Finished only while browsing its own tail`, () => {
    expect([
        windowedIn(VIEW_START, false),
        windowedIn(VIEW_START, true),
        windowedIn({ ...VIEW_START, all: true }, false),
        windowedIn({ ...VIEW_START, archive: true }, false),
    ]).toEqual([true, false, false, false]);
});
