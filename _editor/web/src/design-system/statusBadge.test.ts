// A tag says and does not press: no box at rest, the tone's glyph before quiet words that wear the tone only for what
// went wrong and what is new, sentence case unless it is an identifier, and a plate only for what asks the reader to act.
import "@intentic/testing/dom";
import { StatusBadge } from "@intentic/ui";
import { type App, createApp, h } from "vue";

const mounted: App[] = [];
afterEach(() => {
    for (const app of mounted.splice(0)) {
        app.unmount();
    }
    document.body.replaceChildren();
});

type BadgeProps = InstanceType<typeof StatusBadge>[`$props`];

const draw = (props: BadgeProps): HTMLElement => {
    const holder = document.createElement(`div`);
    document.body.append(holder);
    const app = createApp({ render: () => h(StatusBadge, props) });
    app.mount(holder);
    mounted.push(app);
    // SAFETY: the badge renders one root element, a <span>, into the holder it was just mounted in.
    return holder.firstElementChild as HTMLElement;
};

const classes = (el: Element | null | undefined): string[] => [...(el?.classList ?? [])];

describe(`StatusBadge`, () => {
    it(`draws a quiet tag as its glyph and words, with no box`, () => {
        const tag = draw({ variant: `neutral`, label: `installed`, icon: `download`, size: `xs` });
        expect(classes(tag)).toContain(`ui-tag`);
        expect(classes(tag)).not.toContain(`ui-tag-plate`);
        expect(classes(tag)).not.toContain(`ui-status-pill`);
        expect(tag.firstElementChild?.tagName.toLowerCase()).toBe(`svg`);
        expect(tag.textContent?.trim()).toBe(`Installed`);
    });

    it(`keeps an identifier's case`, () => {
        expect(draw({ variant: `neutral`, label: `npm`, verbatim: true }).textContent?.trim()).toBe(`npm`);
        expect(draw({ variant: `neutral`, label: `npm` }).textContent?.trim()).toBe(`Npm`);
    });

    it(`gives the words the tone only for what went wrong and what is new`, () => {
        expect(classes(draw({ variant: `warning`, label: `not recommended` }))).toContain(`text-warning`);
        expect(classes(draw({ variant: `danger`, label: `failed` }))).toContain(`text-danger`);
        expect(classes(draw({ variant: `primary`, label: `new` }))).toContain(`text-accent`);
        expect(classes(draw({ variant: `success`, label: `applied` }))).toContain(`text-muted`);
        // The glyph still wears it.
        expect(classes(draw({ variant: `success`, label: `applied` }).querySelector(`svg`))).toContain(`text-success`);
    });

    it(`draws a loud tag as the tone's plate, with a glyph only when one is named`, () => {
        const plate = draw({ variant: `warning`, label: `question`, loud: true });
        expect(classes(plate)).toEqual(expect.arrayContaining([`ui-tag-plate`, `bg-warning-plate`, `text-plate-content`]));
        expect(plate.querySelector(`svg`)).toBeNull();
        expect(plate.textContent?.trim()).toBe(`Question`);
        expect(draw({ variant: `warning`, label: `question`, loud: true, icon: `question-circle` }).querySelector(`svg`)).not.toBeNull();
    });
});
