// The markdown preview's outline rail over a real DOM: which headings exist, which section is active, where a jump lands.
import "@intentic/testing/dom";
import { nextTick, shallowRef } from "vue";
import { inSetup } from "../../../../testing/inSetup";
import { matchHeadings, useMarkdownOutline } from "../markdownOutline";

// jsdom lays nothing out: a pane 1000 tall over 2000 of prose, scrollTop clamped as a browser clamps it, and each
// heading `data-top` pixels down the document.
const pane = (html: string, height = 2000): HTMLElement => {
    const view = document.createElement(`div`);
    view.innerHTML = html;
    let scrolled = 0;
    Object.defineProperties(view, {
        scrollHeight: { value: height },
        clientHeight: { value: 1000 },
        scrollTop: {
            get: () => scrolled,
            set: (to: number) => {
                scrolled = Math.min(Math.max(0, height - 1000), to);
            },
        },
    });
    for (const heading of view.querySelectorAll<HTMLElement>(`[data-top]`)) {
        heading.getBoundingClientRect = () => new DOMRect(0, Number(heading.dataset[`top`]) - scrolled, 0, 20);
    }
    return view;
};

const outlineOf = async (view: HTMLElement) => {
    // onBeforeUnmount warns outside a component; the scope's stop is the teardown here.
    const warned = jest.spyOn(console, `warn`).mockImplementation(() => undefined);
    const { result } = inSetup(() => useMarkdownOutline(shallowRef(view)));
    warned.mockRestore();
    await nextTick();
    const scrollTo = async (top: number): Promise<number> => {
        view.scrollTop = top;
        view.dispatchEvent(new Event(`scroll`));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return result.active.value;
    };
    return { ...result, scrollTo };
};

it(`reads the headings a reader sees: words only, h1 to h4, nested runs included, and none that are empty`, async () => {
    const { headings } = await outlineOf(
        pane(`<h1><span class="md-marker"># </span></h1><h3>  </h3><h5>Too deep</h5>
            <h2>\n <code>api.views</code>\n — the\n surfaces</h2>
            <div class="md-run"><h4><span class="md-marker">#### </span>Ship <strong><span class="md-marker">**</span>fast<span class="md-marker">**</span></strong></h4></div>`),
    );
    expect(headings.value).toEqual([
        { level: 2, text: `api.views — the surfaces` },
        { level: 4, text: `Ship fast` },
    ]);
});

it(`marks the section the reader is in, the last one at the bottom though it cannot scroll to the top`, async () => {
    const outline = await outlineOf(pane(`<h1 data-top="0">A</h1><h2 data-top="500">B</h2><h2 data-top="1200">C</h2><h2 data-top="1900">D</h2>`));
    expect([outline.active.value, outline.progress.value, outline.scrollable.value]).toEqual([0, 0, true]);
    expect([await outline.scrollTo(400), await outline.scrollTo(440), outline.progress.value, await outline.scrollTo(1000)]).toEqual([0, 1, 0.44, 3]);

    // A jump near the end lands clamped at the bottom, where position alone would name the last section instead.
    outline.jump(2);
    expect(outline.active.value).toBe(2);
    expect([await outline.scrollTo(1000), await outline.scrollTo(980)]).toEqual([2, 1]);
});

it(`has no section for a document without headings, and calls one that fits its pane fully read`, async () => {
    const { active, progress, scrollable } = await outlineOf(pane(`<p>text</p>`, 1000));
    expect([active.value, progress.value, scrollable.value]).toEqual([-1, 1, false]);
});

it(`filters by any part of a heading, ignoring case, each survivor keeping its place in the document`, () => {
    const headings = [`Five extensions`, `Publishing one`, `Still uncovered`].map((text) => ({ level: 2, text }));
    expect(matchHeadings(headings, `  `).map((row) => row.index)).toEqual([0, 1, 2]);
    expect(matchHeadings(headings, `PUBLISH`)).toEqual([{ heading: headings[1]!, index: 1 }]);
});
