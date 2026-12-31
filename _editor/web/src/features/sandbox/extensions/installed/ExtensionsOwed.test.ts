import "@intentic/testing/dom";
import type { ExtensionEntry } from "../../../extensions/useExtensionList";
import { mounting } from "../../../../testing/mounting";
import ExtensionsOwed from "./ExtensionsOwed.vue";

// The list of what waits for a person is headed for the person reading it: a viewer has nothing to answer in it.

const draw = mounting();
const heading = (manage: boolean): string | null =>
    draw(ExtensionsOwed, { waiting: [], invalid: [{ dir: `digest`, reason: `no manifest` }], unlisted: [], troubled: [], tone: `warning`, manage }).textContent;

it(`says "Needs you" only to whoever may answer it`, () => {
    expect(heading(true)).toContain(`Needs you`);
    const read = heading(false);
    expect(read).toContain(`Needs attention`);
    expect(read).not.toContain(`Needs you`);
});

// One the sandbox stopped after it failed twice: its switch is still on, and what helps is starting it again.
const stopped = {
    title: `Digest`,
    description: `Writes the digest`,
    facets: [],
    dependents: [],
    state: { label: `stopped after failing`, variant: `danger`, badge: true, attention: true },
    detail: `Stopped: it ran out of memory`,
    placement: { stopped: true, line: `Stopped: it ran out of memory` },
    extension: { id: `acme.digest`, source: `workspace`, enabled: true, manifest: { publisher: `acme`, name: `digest` } },
    // SAFETY: the tile reads only these.
} as unknown as ExtensionEntry;

it(`says why one was stopped, and starts it again for whoever may`, () => {
    const startAgain = jest.fn();
    const props = { waiting: [], invalid: [], unlisted: [], troubled: [stopped], tone: `danger`, onStartAgain: startAgain };
    const list = draw(ExtensionsOwed, { ...props, manage: true });
    expect(list.textContent).toContain(`it ran out of memory`);
    [...list.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Start again`))?.click();
    expect(startAgain).toHaveBeenCalledWith(stopped);
    expect(draw(ExtensionsOwed, { ...props, manage: false }).textContent).not.toContain(`Start again`);
});
