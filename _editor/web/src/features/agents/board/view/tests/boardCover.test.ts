// Pins what the cover is painted with: the board's ground, in the light the last one was seen in, kept until it is off.
import "@intentic/testing/dom";
import { nextTick, ref } from "vue";
import { lastLight } from "../../../../../skins/lastLight";
import { mounting } from "../../../../../testing/mounting";
import BoardCover from "../../BoardCover.vue";
import { BOARD_COVER } from "../boardOpening";

const GLOW = { x: 300, y: 500, reach: 700, strength: 0.8 };
const NEXT = { x: 900, y: 500, reach: 420, strength: 0.4 };

const mount = mounting();
const cover = () => {
    const covered = ref(true);
    const host = mount(BoardCover, { plain: false }, { provides: [{ key: BOARD_COVER, value: covered }] });
    return {
        covered,
        stands: () => host.querySelector(`[data-board-cover]`) !== null,
        light: () => host.querySelector<HTMLElement>(`.board-light`)?.style,
    };
};

beforeEach(() => {
    lastLight.value = undefined;
});

it(`stands over the first board at rest, and is gone once it is lifted`, async () => {
    const { covered, stands, light } = cover();
    expect(stands()).toBe(true);
    expect(light()).toBeUndefined();

    covered.value = false;
    await nextTick();
    expect(stands()).toBe(false);
});

it(`keeps the light of the board before it while the one under it is lit anew`, async () => {
    lastLight.value = GLOW;
    const { covered, light } = cover();
    lastLight.value = NEXT;
    await nextTick();
    expect(light()?.opacity).toBe(`0.8`);
    expect(light()?.getPropertyValue(`--light-x`)).toBe(`300px`);

    covered.value = false;
    await nextTick();
    covered.value = true;
    await nextTick();
    expect(light()?.opacity).toBe(`0.4`);
});
