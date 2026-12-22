// What the stage of a sign-in window holds while it starts, and that the page waits behind it.
import "@intentic/testing/dom";
import { createApp, h, nextTick, reactive } from "vue";
import { IconStub } from "@intentic/ui/testing";
import BrowserOpening from "./BrowserOpening.vue";

const STARTING = {
    open: false,
    mark: { name: `Reddit` },
    line: `Starting the browser`,
    share: 0.25,
    note: undefined as string | undefined,
    failed: false,
};

const mount = (over: Partial<typeof STARTING> = {}) => {
    const props = reactive({ ...STARTING, ...over });
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(BrowserOpening, props, { default: () => h(`canvas`) }) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    const page = (): HTMLElement => el.querySelector(`canvas`)!.parentElement!;
    const trace = (): HTMLElement | null => el.querySelector(`.opening-trace`);
    return { el, props, page, trace };
};

it("says what is happening to a reader who cannot see it, and keeps the page back", () => {
    const { el, page, trace } = mount();
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`Starting the browser`);
    expect(trace()?.style.getPropertyValue(`--opening-share`)).toBe(`0.25`);
    expect(page().style.display).toBe(`none`);
});

it("closes the outline and shows the page once it is there", async () => {
    const { props, page, trace } = mount();
    props.open = true;
    await nextTick();
    expect(trace()?.style.getPropertyValue(`--opening-share`)).toBe(`1`);
    expect(page().style.display).toBe(``);
});

it("promises no progress on a start that failed", () => {
    const { el, trace } = mount({ failed: true, line: `Couldn't start the browser.` });
    expect(trace()).toBeNull();
    expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`Couldn't start the browser.`);
});
