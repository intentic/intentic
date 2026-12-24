import "@intentic/testing/dom";
import { defineComponent, h, nextTick, shallowRef } from "vue";
import { mounting } from "../../../testing/mounting";
import HoverCard from "./HoverCard.vue";

// The card a truncated name raises: beside its anchor in the room there is, only when it adds something, gone with it.
jest.doMock(`../drafts/attachmentPreviews`, () => ({ attachmentPreview: (path: string) => `blob:${path}` }));

const mount = mounting();
const hoverCard = () => {
    const card = shallowRef<InstanceType<typeof HoverCard>>();
    mount(defineComponent(() => () => h(HoverCard, { ref: card })));
    const anchor = document.body.appendChild(document.createElement(`button`));
    return {
        anchor,
        text: (): string => document.body.textContent ?? ``,
        show: async (content: object, left = 0, top = 0, width = 100): Promise<CSSStyleDeclaration | undefined> => {
            anchor.getBoundingClientRect = () => new DOMRect(left, top, width, 20);
            const event = new MouseEvent(`mouseenter`);
            Object.defineProperty(event, `currentTarget`, { value: anchor });
            card.value!.hide();
            card.value!.show(event, content);
            await nextTick();
            return document.querySelector<HTMLElement>(`.fixed`)?.style;
        },
    };
};

// jsdom's window is 1024×768. The gap beside the anchor is 8px; the width is four fifths of the room, from 320 to 640.
it.each([
    [`right of a left-hand column, hung from the anchor's top`, [40, 100, 120], { left: `168px`, top: `100px`, bottom: ``, maxWidth: `640px`, maxHeight: `660px` }],
    [`left of an anchor against the right edge`, [900, 10, 100], { left: `252px`, top: `10px`, bottom: ``, maxWidth: `640px`, maxHeight: `750px` }],
    [`up from the bottom of an anchor low in the window`, [40, 600, 120], { left: `168px`, top: ``, bottom: `148px`, maxWidth: `640px`, maxHeight: `612px` }],
    [`in a share of a middling gutter`, [400, 100, 120], { left: `528px`, top: `100px`, bottom: ``, maxWidth: `390px`, maxHeight: `660px` }],
    [`at its least width in a narrow one`, [550, 100, 120], { left: `678px`, top: `100px`, bottom: ``, maxWidth: `320px`, maxHeight: `660px` }],
] as const)(`opens %s`, async (_name, [left, top, width], placed) => {
    const { left: x, top: y, bottom, maxWidth, maxHeight } = (await hoverCard().show({ title: `Fix the tab strip` }, left, top, width))!;
    expect({ left: x, top: y, bottom, maxWidth, maxHeight }).toEqual(placed);
});

it(`drops a message that only repeats the title, keeps its picture, and stays shut with nothing to say`, async () => {
    const { show, text } = hoverCard();
    await show({ title: `Fix the tabs`, messages: [{ text: `  Fix the tabs `, attachments: [`a/shot.png`] }, { label: `Latest`, text: `Now the rail.` }] });
    expect(text()).toBe(`Fix the tabsLatestNow the rail.`);
    expect(document.querySelector(`img`)?.getAttribute(`src`)).toBe(`blob:a/shot.png`);
    expect(await show({ label: `Landed by`, title: undefined, messages: [{ text: `   ` }] })).toBeUndefined();
});

// A removed element fires no leave event (a tab closed by its own ✕), and the card takes no pointer: nothing could close it.
it(`closes once its anchor has been taken off the page`, async () => {
    const { show, text, anchor } = hoverCard();
    await show({ title: `Fix the tab strip` });
    anchor.remove();
    document.dispatchEvent(new MouseEvent(`pointermove`));
    await nextTick();
    expect(text()).toBe(``);
});
