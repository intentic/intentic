// `v-tooltip`'s two shapes, pinned here since @intentic/ui has no test runner of its own: a string is a label, a `Tip`
// is a card of headline, figures and key cap, and neither can put markup on screen.
import "@intentic/testing/dom";
import { createApp, h, ref, withDirectives } from "vue";
import { tipText, type TooltipValue, vTooltip } from "@intentic/ui";

const anchored = (value: TooltipValue) => {
    const held = ref<TooltipValue>(value);
    const tick = ref(0);
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({
        // `tick` re-renders the owner without changing what the tooltip says, as a streaming panel does.
        render: () => withDirectives(h(`button`, { class: `anchor`, "data-tick": tick.value }, `go`), [[vTooltip, held.value]]),
    });
    app.mount(host);
    const anchor = host.querySelector<HTMLElement>(`.anchor`)!;
    const done = (): void => {
        app.unmount();
        host.remove();
    };
    return { anchor, held, tick, done };
};

const box = (): HTMLElement | null => document.body.querySelector<HTMLElement>(`.ui-tooltip`);
const hover = (el: HTMLElement): void => {
    el.dispatchEvent(new MouseEvent(`mouseenter`));
};

it(`never renders a tip's words as markup`, () => {
    const { anchor, done } = anchored({ title: `<b>bold</b>`, rows: [{ label: `<i>x</i>`, value: 3 }] });
    hover(anchor);
    expect(box()?.querySelector(`b, i`)).toBeNull();
    expect(box()?.querySelector(`.ui-tip-title`)?.textContent).toBe(`<b>bold</b>`);
    done();
});

it(`says last what a press does that has no button, in a card and in one line`, () => {
    const tip = { title: `Inbox`, note: `mail.test`, ways: [{ label: `Unpin`, press: `Double-click` }] };
    const { anchor, done } = anchored(tip);
    hover(anchor);
    expect([box()?.querySelector(`.ui-tip-note + .ui-tip-ways dt`)?.textContent, box()?.querySelector(`.ui-tip-ways kbd`)?.textContent]).toEqual([
        `Unpin`,
        `Double-click`,
    ]);
    expect(tipText(tip)).toBe(`Inbox, mail.test, Unpin Double-click`);
    done();
});

// A tap is not a hover: a touch screen fires the mouse events after the finger lifts, and a box built for them measures
// the page and then stays up over whatever the tap opened. A mouse entering after a finger still gets its label.
it(`draws nothing for the mouse events a tap fires, and still answers a mouse`, () => {
    const { anchor, done } = anchored(`Archive`);
    anchor.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `touch` }));
    hover(anchor);
    expect(box()).toBeNull();

    anchor.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType: `mouse` }));
    hover(anchor);
    expect(box()?.textContent).toBe(`Archive`);
    done();
});

// A right click is no click: its menu opened with the label still over its first rows (2026-12-29).
it(`goes as its anchor's menu is asked for`, () => {
    const { anchor, done } = anchored(`README.md`);
    hover(anchor);
    anchor.dispatchEvent(new MouseEvent(`contextmenu`, { bubbles: true }));
    expect(box()).toBeNull();
    done();
});

// A panel the reader pressed open outranks a hint the pointer raised in passing: the trigger whose menu is up says
// nothing over it, and a disclosure toggle, which opens no popup, keeps its label.
it(`raises nothing on a popup trigger while its popup is up`, () => {
    const { anchor, done } = anchored(`Apps`);
    anchor.setAttribute(`aria-haspopup`, `dialog`);
    anchor.setAttribute(`aria-expanded`, `true`);
    hover(anchor);
    expect(box()).toBeNull();

    anchor.setAttribute(`aria-expanded`, `false`);
    hover(anchor);
    expect(box()?.textContent).toBe(`Apps`);
    anchor.dispatchEvent(new MouseEvent(`mouseleave`));

    anchor.removeAttribute(`aria-haspopup`);
    anchor.setAttribute(`aria-expanded`, `true`);
    hover(anchor);
    expect(box()?.textContent).toBe(`Apps`);
    done();
});

// A card on the board whose marks one panel explains (models/fleet/board/peek.ts): a glyph in it raises no box of its own,
// while a press still says what pressing it does.
it(`lets an anchor clear content that overflows its layout box`, () => {
    const { anchor, done } = anchored(`Archive`);
    const measure = jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains(`anchor`)) {
            return new DOMRect(100, 200, 40, 10);
        }
        return new DOMRect(0, 0, 80, 20);
    });
    try {
        hover(anchor);
        expect(box()?.style.top).toBe(`174px`);
        anchor.dispatchEvent(new MouseEvent(`mouseleave`));

        anchor.style.setProperty(`--ui-tooltip-gap`, `12px`);
        hover(anchor);
        expect(box()?.style.top).toBe(`168px`);
    } finally {
        done();
        measure.mockRestore();
    }
});

it(`leaves a part's marks to the panel that explains them, and keeps its presses' labels`, () => {
    const press = anchored(`Archive`);
    const card = document.createElement(`article`);
    document.body.append(card);
    const glyph = document.createElement(`span`);
    card.append(press.anchor);
    // The same anchor drawn as a glyph: a wrapper the reader cannot press.
    const app = createApp({ render: () => withDirectives(h(`span`, { class: `glyph` }), [[vTooltip, `Claude Opus`]]) });
    app.mount(glyph);
    card.append(glyph);
    const drawn = glyph.querySelector<HTMLElement>(`.glyph`)!;
    hover(drawn);
    expect(box()?.textContent).toBe(`Claude Opus`);
    drawn.dispatchEvent(new MouseEvent(`mouseleave`));

    card.dataset[`tips`] = `presses`;
    hover(drawn);
    expect(box()).toBeNull();
    hover(press.anchor);
    expect(box()?.textContent).toBe(`Archive`);
    app.unmount();
    card.remove();
    press.done();
});
