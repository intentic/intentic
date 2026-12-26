import "@intentic/testing/dom";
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
