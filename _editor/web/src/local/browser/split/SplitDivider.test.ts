// The divider between two panes: what a hand and the keyboard make of it.
import "@intentic/testing/dom";
import { nextTick } from "vue";
import { mounting } from "../../../testing/mounting";
import SplitDivider from "./SplitDivider.vue";

const mount = mounting();

const pointer = (type: string, clientX: number, button = 0): Event =>
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX }), { pointerType: `mouse`, pointerId: 1 });
const drawn = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

const divider = () => {
    const said: string[] = [];
    const host = mount(SplitDivider, {
        size: 600,
        between: 1200,
        onSize: (wanted: number) => said.push(`size ${wanted}`),
        onSwap: () => said.push(`swap`),
        onSeparate: () => said.push(`separate`),
        onLeaving: (side: string | undefined) => said.push(`leaving ${side ?? `none`}`),
        onPutAway: (side: string) => said.push(`away ${side}`),
    });
    const seam = host.querySelector<HTMLElement>(`[role="separator"]`)!;
    // The test DOM captures no pointer.
    seam.setPointerCapture = () => undefined;
    seam.hasPointerCapture = () => false;
    const drag = async (...to: readonly number[]): Promise<void> => {
        for (const x of to) {
            seam.dispatchEvent(pointer(`pointermove`, x));
            // oxlint-disable-next-line no-await-in-loop -- each is drawn before the next
            await drawn();
        }
    };
    return { said, seam, drag };
};

it(`shares the width out, and puts the pane away it is let go on past`, async () => {
    const { said, seam, drag } = divider();
    await nextTick();
    seam.dispatchEvent(pointer(`pointerdown`, 600));
    await drag(400, 100);
    seam.dispatchEvent(pointer(`pointerup`, 100));
    expect(said).toEqual([`size 400`, `leaving left`, `size 100`, `leaving none`, `away left`]);
});

it(`leaves the pane where the hand comes back before it lets go`, async () => {
    const { said, seam, drag } = divider();
    seam.dispatchEvent(pointer(`pointerdown`, 600));
    await drag(1150, 700);
    seam.dispatchEvent(pointer(`pointerup`, 700));
    expect(said).toEqual([`leaving right`, `size 1150`, `leaving none`, `size 700`]);
});

it(`lets the two go on a double-click, and by the keyboard evens them out and puts neither away`, () => {
    const { said, seam } = divider();
    seam.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }));
    seam.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    seam.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Home`, bubbles: true }));
    expect(said).toEqual([`separate`, `size 600`, `size 0`]);
});
