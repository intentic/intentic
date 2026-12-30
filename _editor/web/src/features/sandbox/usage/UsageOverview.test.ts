import "@intentic/testing/dom";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { nextTick } from "vue";
import { mounting } from "../../../testing/mounting";

const realNativeApp = { ...(await import("../../../app/environments/nativeApp")) };
jest.doMock("../../../app/environments/nativeApp", () => ({ ...realNativeApp, embedded: () => true }));

const { default: UsageOverview } = await import("./UsageOverview.vue");
const mount = mounting();

// A phone set to large letters draws every font 1.3 times what is asked for: a figure sized to fill its column ended in
// an ellipsis there, "$181.…" (2026-12-26).
it(`leaves the figure room for the phone's own font size`, () => {
    jest.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(130);
    const overview = mount(UsageOverview, {
        current: [],
        previous: undefined,
        window: { from: `2026-12-20`, to: `2026-12-26` },
        comparedTo: undefined,
        measure: `cost`,
    });
    const figure = overview.querySelector<HTMLElement>(`[style*="cqi"]`);
    // "$0.00" is 4 * 0.69 + 0.29 ems wide, which fills the column at 32.79cqi in letters of the size asked for.
    expect(figure?.textContent?.trim()).toBe(`$0.00`);
    expect(figure?.style.fontSize).toContain(`25.22cqi`);
});

const row = (over: Partial<UsageRollupRow>): UsageRollupRow => ({
    day: `2026-12-20`,
    provider: `claude`,
    harness: `native`,
    turns: 1,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    durationMs: 1_000,
    ...over,
});

// The legend followed the palette's order and gave every provider ever used a line, five of eight at $0.00 (2026-12-30).
it(`names the providers that spent, dearest first, and keeps their places while one day is read`, async () => {
    const overview = mount(UsageOverview, {
        current: [
            row({ provider: `kimi`, costUsd: 5 }),
            row({ provider: `claude`, costUsd: 2 }),
            row({ provider: `codex`, costKnown: false }),
            row({ provider: `claude`, costUsd: 1, day: `2026-12-21` }),
        ],
        previous: undefined,
        window: { from: `2026-12-20`, to: `2026-12-26` },
        comparedTo: undefined,
        measure: `cost`,
    });
    const legend = (): string[] =>
        [...overview.querySelectorAll(`li`)].map((part) => {
            const shown = part.cloneNode(true) as HTMLElement;
            shown.querySelectorAll(`[aria-hidden]`).forEach((ghost) => ghost.remove());
            return shown.textContent.replaceAll(/\s+/gu, ` `).trim();
        });
    expect(legend()).toEqual([expect.stringMatching(/^Kimi.*\$5\.00$/u), expect.stringMatching(/^Claude.*\$3\.00$/u)]);

    overview.querySelectorAll(`figure [role="img"]`)[1]?.dispatchEvent(new Event(`pointerenter`));
    await nextTick();
    expect(legend()).toEqual([expect.stringMatching(/^Kimi.*\$0\.00$/u), expect.stringMatching(/^Claude.*\$1\.00$/u)]);
});
