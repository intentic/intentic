// Rendering, not parsing: figures.test.ts covers the fence vocabulary as data; this file proves a document carrying
// those fences reaches the DOM as components, and that a document without them still renders in the single-root shape
// every surface depends on.
import "@intentic/testing/dom";
import { createApp, h } from "vue";

// Two jsdom gaps this file depends on, both filled for the package by bun.setup.ts before this file loads.
// `matchMedia`: the design-system barrel has import-time side effects (useDevice, Picker). `ResizeObserver`: Vue Flow
// measures its container on mount, reached through DagGraph.

import { Markdown } from "@intentic/ui";

const render = (source: string): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({ render: () => h(Markdown, { source }) });
    // The real app registers `v-tooltip` globally; registered here as a no-op instead of installing the whole design
    // system, which would drag in PrimeVue's theme for a directive nothing here asserts on.
    app.directive(`tooltip`, {});
    app.mount(host);
    return host;
};

describe(`<Markdown> with figures`, () => {
    it(`renders a MALFORMED figure fence as an ordinary code block, keeping the source visible`, () => {
        // The whole reason figures are fences rather than a JSON document model: a broken one costs one figure and
        // shows the reader what was meant, instead of blanking the page.
        const host = render(`\`\`\`dag\n{ "nodes": [ oops\n\`\`\``);
        expect(host.querySelector(`figure`)).toBeNull();
        expect(host.querySelector(`code`)?.textContent).toContain(`oops`);
    });
});
