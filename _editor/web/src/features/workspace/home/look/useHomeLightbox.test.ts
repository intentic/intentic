// The full-window view opens only when asked, only for a picture or a video, and hands the keyboard back where it ended.
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { useHomeLightbox } from "./useHomeLightbox";

const file = (name: string): WorkspaceTreeEntry => ({ name, path: `shots/${name}`, type: `file`, size: 1 });
const NOTES = file(`notes.md`);
const PICTURE = file(`a.png`);
const ORDER = [NOTES, PICTURE, file(`clip.mp4`), file(`b.jpg`)];

const setup = () => {
    const focused: number[] = [];
    const lightbox = useHomeLightbox(
        () => ORDER,
        () => true,
        async (at) => {
            focused.push(at);
        },
        () => undefined,
    );
    return { lightbox, focused };
};
const space = (init: KeyboardEventInit = {}): KeyboardEvent => new KeyboardEvent(`keydown`, { cancelable: true, key: ` `, ...init });

it(`opens on Space over a selected picture, and leaves Space to the filter on anything else`, () => {
    const { lightbox } = setup();
    expect([lightbox.onSpace(space(), NOTES), lightbox.onSpace(space(), undefined), lightbox.onSpace(space({ ctrlKey: true }), PICTURE)]).toEqual([false, false, false]);
    expect(lightbox.viewing.value).toBeUndefined();
    const pressed = space();
    expect([lightbox.onSpace(pressed, PICTURE), pressed.defaultPrevented, lightbox.viewing.value]).toEqual([true, true, `shots/a.png`]);
});

it(`steps through pictures and videos alone, and hands the keyboard back to the tile it ended on`, () => {
    const { lightbox, focused } = setup();
    expect(lightbox.viewable.value.map((entry) => entry.name)).toEqual([`a.png`, `clip.mp4`, `b.jpg`]);
    lightbox.closed(`shots/b.jpg`);
    lightbox.closed(`shots/gone.png`);
    expect(focused).toEqual([3]);
});
