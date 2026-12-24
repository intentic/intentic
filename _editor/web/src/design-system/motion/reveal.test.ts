import "@intentic/testing/dom";
import { stubReducedMotion } from "@intentic/ui/testing";
import { dismissRows, rowsUnder, settleDismissed } from "@intentic/ui/motion";

// The row reveal reads the page's own markup for what to play (`data-reveal`, `data-reveal-column`) and plays it as Web
// Animations, which the test DOM does not run: each row's `animate` is recorded instead, which is all the reveal hands
// the browser, the delay being the whole of "row by row".

interface Played {
    readonly row: string;
    readonly delay: number;
}

const build = (html: string): HTMLElement => {
    const root = document.createElement(`div`);
    root.innerHTML = html;
    document.body.append(root);
    return root;
};

let restoreMotion = (): void => {};

beforeEach(() => {
    document.body.innerHTML = ``;
    restoreMotion = stubReducedMotion(false);
});

afterEach(() => {
    restoreMotion();
});

// An exit the test DOM can await and cancel: `finished` settles at once, and a cancel is counted against its row.
const recordExits = (root: HTMLElement): { played: Played[]; cancelled: string[] } => {
    const played: Played[] = [];
    const cancelled: string[] = [];
    for (const row of root.querySelectorAll<HTMLElement>(`[data-reveal]`)) {
        const runs: Animation[] = [];
        row.animate = ((_frames: Keyframe[], timing: KeyframeAnimationOptions) => {
            played.push({ row: row.id, delay: Number(timing.delay ?? 0) });
            // SAFETY: dismissRows reads only `finished`, and settleDismissed only `id` and `cancel`.
            const run = { id: timing.id, finished: Promise.resolve(), cancel: () => cancelled.push(row.id) } as unknown as Animation;
            runs.push(run);
            return run;
        }) as HTMLElement[`animate`];
        row.getAnimations = () => runs;
    }
    return { played, cancelled };
};

describe(`dismissRows`, () => {
    it(`settles at once, having played nothing, when motion is off`, async () => {
        restoreMotion();
        restoreMotion = stubReducedMotion(true);
        const root = build(`<div id="r1" data-reveal></div>`);
        const { played } = recordExits(root);

        await dismissRows(rowsUnder(root)[0] ?? []);

        expect(played).toEqual([]);
    });

    it(`lets a row that outlived its removal be drawn again`, async () => {
        const root = build(`<div id="r1" data-reveal></div><div id="r2" data-reveal></div>`);
        const { cancelled } = recordExits(root);
        const rows = rowsUnder(root)[0] ?? [];

        await dismissRows(rows);
        settleDismissed(rows);

        expect(cancelled).toEqual([`r1`, `r2`]);
    });
});
