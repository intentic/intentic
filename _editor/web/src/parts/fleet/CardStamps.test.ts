import "@intentic/testing/dom";
import type { Stamp } from "../../models/fleet/board/stamps";
import { mounting } from "../../testing/mounting";
import CardStamps from "./CardStamps.vue";

const mount = mounting();

const SELF: Stamp = { kind: `self`, outcome: `passed`, stale: false, check: `pnpm -C api test`, unviewed: 2 };
const REVIEW: Stamp = { kind: `review`, outcome: `findings`, findings: 3, open: 1, stale: false, by: `reviewer`, own: false };
const TEST: Stamp = { kind: `test`, outcome: `done`, stale: true, by: `tester`, own: false };

it(`says each check that ran, how it ended and whether the work changed since`, () => {
    const el = mount(CardStamps, { stamps: [SELF, REVIEW, TEST] });
    expect(el.querySelector(`[data-stamps]`)?.getAttribute(`aria-label`)?.split(`\n`)).toEqual([
        `Checks`,
        `Self-check: passed after last edit`,
        `Code review: 1 of 3 findings open`,
        `Test: done, see its chat · work changed since`,
    ]);
});

it(`folds what doesn't fit into +N, keeping the stamps that need you`, () => {
    const el = mount(CardStamps, { stamps: [SELF, REVIEW, TEST], max: 1 });
    expect([...el.querySelectorAll<HTMLElement>(`[data-stamp-badge]`)].map((badge) => badge.getAttribute(`data-stamp-kind`))).toEqual([`review`]);
    expect(el.textContent).toContain(`+2`);
});
