import "@intentic/testing/dom";
import { mounting } from "../../../testing/mounting";

const realNativeApp = { ...(await import("../../../app/environments/nativeApp")) };
jest.doMock("../../../app/environments/nativeApp", () => ({ ...realNativeApp, embedded: () => true }));

const { default: UsageOverview } = await import("./UsageOverview.vue");
const mount = mounting();

// A phone set to large letters draws every font 1.3 times what is asked for: a figure sized to fill its column ended in
// an ellipsis there, "$181.…" (2026-12-26).
it(`leaves the figure room for the phone's own font size`, () => {
    jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(130);
    const overview = mount(UsageOverview, { current: [], previous: undefined, window: { from: `2026-12-20`, to: `2026-12-26` }, comparedTo: undefined, measure: `cost` });
    const figure = overview.querySelector<HTMLElement>(`[style*="cqi"]`);
    // "$0.00" is 4 * 0.69 + 0.29 ems wide, which fills the column at 32.79cqi in letters of the size asked for.
    expect(figure?.textContent?.trim()).toBe(`$0.00`);
    expect(figure?.style.fontSize).toContain(`25.22cqi`);
});
