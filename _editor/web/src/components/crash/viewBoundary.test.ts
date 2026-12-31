// A view that throws while it is drawn, inside the boundary every page, side tab, panel and window is drawn in.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../testing/mounting";

const reported: string[] = [];
jest.doMock("../../app/clientDiagnostics", () => ({
    describeError: (error: Error) => ({ message: `${error.name}: ${error.message}`, fields: { stack: `Error: ${error.message}\n    at Broken` } }),
    reportFault: (event: string) => void reported.push(event),
}));
jest.doMock("../../app/selfHeal", () => ({ reportStartupError: () => undefined }));

const { default: ViewBoundary } = await import("./ViewBoundary.vue");
const { crashMail, stoppedDrawing } = await import("./viewFault");

const draw = mounting();
const settled = async (): Promise<void> => {
    await nextTick();
    await nextTick();
    await nextTick();
};

const broken = ref(true);
const at = ref(`one`);
const Broken = defineComponent({
    name: `Broken`,
    render: () => {
        if (broken.value) {
            throw new Error(`no such field`);
        }
        return h(`p`, `the view`);
    },
});
// A page with a part that throws beside a part that does not, under an app that has a rail of its own.
const app = (page: () => unknown, props: Record<string, unknown> = {}) =>
    defineComponent({ render: () => h(`div`, [h(`nav`, `the rail`), h(ViewBoundary, { at: at.value, ...props }, { default: page })]) });
const button = (host: HTMLElement, label: string): HTMLElement => {
    const found = [...host.querySelectorAll<HTMLElement>(`button, a`)].find((each) => each.textContent.includes(label) || each.ariaLabel === label);
    if (found === undefined) {
        throw new Error(`no ${label} in ${host.innerHTML}`);
    }
    return found;
};

let quiet: { mockRestore: () => void };
beforeEach(() => {
    broken.value = true;
    at.value = `one`;
    reported.length = 0;
    quiet = jest.spyOn(console, `error`).mockImplementation(() => undefined);
});
afterEach(() => quiet.mockRestore());

it(`gives a page that drew nothing its place to a card, and leaves what stands beside it`, async () => {
    const host = draw(app(() => h(Broken)));
    await settled();
    expect(host.textContent).toContain(`the rail`);
    expect(host.textContent).toContain(`This view crashed.`);
    expect(host.textContent).toContain(`no such field`);
    expect(reported).toEqual([`vue.render-function`]);
    expect(decodeURIComponent(button(host, `Report`).getAttribute(`href`) ?? ``)).toContain(`In: Broken`);

    // Tried again while it is still broken it says so again; once it is not, the page is there.
    button(host, `Try again`).click();
    await settled();
    expect(host.textContent).toContain(`This view crashed.`);
    broken.value = false;
    button(host, `Try again`).click();
    await settled();
    expect(host.textContent).toBe(`the railthe view`);
});

it(`offers the way out of a page whose own went with it`, async () => {
    const go = jest.fn();
    const host = draw(app(() => h(Broken), { back: { label: `Back to agents`, go } }));
    await settled();
    button(host, `Back to agents`).click();
    expect(go).toHaveBeenCalledTimes(1);
});

it(`draws the next page although the last one crashed`, async () => {
    const host = draw(app(() => (at.value === `one` ? h(Broken) : h(`p`, `another page`))));
    await settled();
    expect(host.textContent).toContain(`This view crashed.`);
    at.value = `two`;
    await settled();
    expect(host.textContent).toBe(`the railanother page`);
});

it(`keeps the rest of a page that lost a part, with the strip over it`, async () => {
    broken.value = false;
    const host = draw(app(() => h(`section`, [h(`h1`, `the title`), h(Broken)])));
    await settled();
    broken.value = true;
    await settled();
    expect(host.textContent).toContain(`the title`);
    expect(host.textContent).toContain(`Part of this view crashed.`);
    button(host, `Dismiss`).click();
    await settled();
    expect(host.textContent).toBe(`the railthe title`);
});

it(`says nothing over a whole window that lost a part, and answers for one left empty`, async () => {
    const part = draw(app(() => h(`section`, [h(`h1`, `the title`), h(Broken)]), { parts: false }));
    const whole = draw(app(() => h(Broken), { parts: false }));
    await settled();
    expect(part.textContent).toBe(`the railthe title`);
    expect(whole.textContent).toContain(`This view crashed.`);
});

it(`leaves a view whose handler threw as it is, and the app's own handler hears of it`, async () => {
    const heard: string[] = [];
    const Pressed = defineComponent({
        render: () =>
            h(
                `button`,
                {
                    onClick: () => {
                        throw new Error(`the press`);
                    },
                },
                `press`,
            ),
    });
    const host = draw(
        app(() => h(Pressed)),
        {},
        { plugins: [(each) => (each.config.errorHandler = (error) => void heard.push(String(error)))] },
    );
    button(host, `press`).click();
    await settled();
    expect(host.textContent).toBe(`the railpress`);
    expect(heard).toEqual([`Error: the press`]);
    expect(reported).toEqual([]);
});

it(`hands every error to a view's own reporter, and not to the app's`, async () => {
    const heard: string[] = [];
    draw(app(() => h(Broken), { report: (error: unknown, _instance: unknown, info: string) => void heard.push(`${info}: ${String(error)}`) }));
    await settled();
    expect(heard).toEqual([`render function: Error: no such field`]);
    expect(reported).toEqual([]);
});

it(`reads both spellings Vue has of what it was doing`, () => {
    expect(
        [`render function`, `setup function`, `https://vuejs.org/error-reference/#runtime-1`, `https://vuejs.org/error-reference/#runtime-15`].every(
            stoppedDrawing,
        ),
    ).toBe(true);
    expect(
        [`native event handler`, `mounted hook`, `https://vuejs.org/error-reference/#runtime-5`, `https://vuejs.org/error-reference/#runtime-m`].some(
            stoppedDrawing,
        ),
    ).toBe(false);
});

it(`writes a mail that a mail program will take, with no address of the reader's in it`, () => {
    const mail = crashMail(Object.assign(new Error(`x`.repeat(5_000)), {}), `ChangesPage`);
    expect(mail.length).toBeLessThanOrEqual(1_900);
    const { searchParams, pathname } = new URL(mail);
    expect(pathname).toBe(`contact@intentic.dev`);
    expect(searchParams.get(`body`)).toContain(`In: ChangesPage`);
    expect(mail).not.toContain(location.hostname === `` ? `about:blank` : location.hostname);
});
