// The pane's viewer state: it walks what the strips draw, set-aside pictures only for turns the reader revealed, and a
// tool card opening a set-aside picture reveals that turn rather than landing on a picture no strip shows.
import { nextTick, ref } from "vue";
import { STATE_DIR } from "@intentic/constants";
import { type ChatShot, shotKey } from "./shots";
import type { ChatTurn } from "../../../../models/conversations/transcript/transcript";

const plain = new Set<string>();
const gone = new Set<string>();
const forgotten: string[] = [];
jest.doMock("./shotLooks", () => ({
    shotLook: (_agent: string | undefined, path: string) => ({ plain: plain.has(path), print: path, ...(gone.has(path) ? { gone: true } : {}) }),
    forgetShot: (_agent: string | undefined, path: string) => forgotten.push(path),
}));

const { useShotViewer } = await import("./useShotViewer");
const { checkoutPictures } = await import("./checkoutPictures");
const { namedPicture } = await import("../../../../lib/markdown/namedPictures");

const SHOTS = `${STATE_DIR}/records/artifacts/browser`;
const shotAt = (turnId: number, name: string): ChatShot => {
    const path = `${SHOTS}/${name}.png`;
    return { key: shotKey(name, path), path, toolId: name, turnId };
};

const [blank, page, later] = [shotAt(1, `blank`), shotAt(1, `page`), shotAt(2, `later`)];
const viewerOf = () =>
    useShotViewer(
        ref<ChatTurn[]>([]),
        ref(
            new Map([
                [1, [blank, page]],
                [2, [later]],
            ]),
        ),
        checkoutPictures(() => undefined),
    );

beforeEach(() => {
    forgotten.length = 0;
    plain.clear();
    gone.clear();
    plain.add(blank.path);
});

describe(`useShotViewer`, () => {
    it(`walks only what the strips draw, and a turn's set-aside pictures once that turn is revealed`, () => {
        const viewer = viewerOf();
        expect(viewer.shots.value).toEqual([page, later]);
        viewer.reveal(1, true);
        expect(viewer.shots.value).toEqual([blank, page, later]);
        viewer.reveal(1, false);
        expect(viewer.shots.value).toEqual([page, later]);
    });

    it(`opening a set-aside picture from its tool card reveals its turn and opens there`, () => {
        const viewer = viewerOf();
        expect(viewer.viewCall(blank.toolId, blank.path)).toBe(true);
        expect(viewer.revealed.value.has(1)).toBe(true);
        expect(viewer.start.value).toBe(blank.key);
        expect(viewer.open.value).toBe(true);
    });

    it(`leaves a picture no strip holds to the card`, () => {
        expect(viewerOf().viewCall(`elsewhere`, `${SHOTS}/attached.png`)).toBe(false);
    });

    it(`walks past a picture whose file is gone, and leaves it to the card`, () => {
        gone.add(page.path);
        const viewer = viewerOf();
        viewer.reveal(1, true);
        expect(viewer.shots.value).toEqual([blank, later]);
        expect(viewer.viewCall(page.toolId, page.path)).toBe(false);
        expect(viewer.open.value).toBe(false);
    });

    it(`forgets what it drew of a path a later call shows again, and nothing on first read`, async () => {
        const turnShots = ref<ReadonlyMap<number, readonly ChatShot[]>>(new Map([[1, [blank, page]]]));
        useShotViewer(ref<ChatTurn[]>([]), turnShots, checkoutPictures(() => undefined));
        expect(forgotten).toEqual([]);

        // The same file taken again later in the turn: a new call, the same path.
        const retaken: ChatShot = { key: shotKey(`retake`, page.path), path: page.path, toolId: `retake`, turnId: 1 };
        turnShots.value = new Map([[1, [blank, retaken]]]);
        await nextTick();
        expect(forgotten).toEqual([page.path]);

        // A new picture under a new name is drawn fresh anyway.
        forgotten.length = 0;
        turnShots.value = new Map([[1, [blank, retaken, later]]]);
        await nextTick();
        expect(forgotten).toEqual([]);
    });

    it(`names every picture it shows, so the prose can mention one bare`, () => {
        viewerOf();
        expect(namedPicture(undefined, `page.png`)).toBe(page.path);
        expect(namedPicture(undefined, `later.png`)).toBe(later.path);
    });
});
