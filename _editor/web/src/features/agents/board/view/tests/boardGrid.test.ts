import { NARROW_HYSTERESIS_REM, UI_BASE } from "@intentic/ui";
import { CAPACITY_RAIL_PX, PANE_COMFORT_PX } from "../../../../chat/panel/capacity/railWidth";
import { ICON_RAIL_SCREEN_PX } from "../../../../../workbench/window/iconRailWidth";
import { DEFAULT_CHAT_WIDTH } from "../../../../../workbench/window/useLayout";
import { boardInset, boardLayout, boardSides, type CardFit, LANE_GAP, LANE_SIDES, LOUD, ROOMY_BOARD_REM } from "../boardGrid";

const quiet = (...lanes: (keyof typeof LOUD)[]) => ({ ...LOUD, ...Object.fromEntries(lanes.map((lane) => [lane, true])) });

it(`lays the lanes out by width and by which of them hold nothing`, () => {
    const three = { kind: `three` } as const;
    const paired = { kind: `paired` } as const;
    const rows: [ReturnType<typeof boardLayout>, ...Parameters<typeof boardLayout>][] = [
        [{ kind: `stacked` }, true, true, LOUD],
        [{ kind: `stacked` }, true, true, quiet(`finished`), true],
        [three, false, false, LOUD],
        [paired, false, true, LOUD],
        [paired, false, false, quiet(`attention`)],
        [paired, false, false, quiet(`active`)],
        [{ kind: `tucked` }, false, true, quiet(`finished`)],
        [{ kind: `ledger`, wide: `finished` }, false, false, quiet(`attention`, `active`)],
        [{ kind: `ledger`, wide: `attention` }, false, true, quiet(`active`, `finished`)],
        // Roomy, no lane is cramped; with nothing anywhere, no lane is the one to give the board to.
        [three, false, false, quiet(`attention`, `active`), true],
        [three, false, false, quiet(`attention`, `active`, `finished`)],
        [paired, false, true, quiet(`attention`, `active`, `finished`)],
    ];
    expect(rows.map(([, ...asked]) => boardLayout(...asked))).toEqual(rows.map(([layout]) => layout));
});

// The board must clear the roomy width by the hysteresis too, or one that once folded would never unfold again there. The
// rail, the gutter (10px) and the chat's seam (1px) are screen pixels; the rest is drawn at the app's base zoom (UI_BASE).
it.each([
    // A 4K screen at 150%, the chat just wide enough for its Usage left rail, less the lane grid's own sides.
    [`a 2560px screen beside a chat showing its usage rail`, (2560 - ICON_RAIL_SCREEN_PX - 10 - 1) / UI_BASE - (PANE_COMFORT_PX + CAPACITY_RAIL_PX) - 48],
    [`a 1760px screen beside the chat at its default width`, (1760 - ICON_RAIL_SCREEN_PX - 1) / UI_BASE - DEFAULT_CHAT_WIDTH],
])(`keeps three lanes on %s`, (_screen, board) => {
    expect(board).toBeGreaterThanOrEqual((ROOMY_BOARD_REM + NARROW_HYSTERESIS_REM) * 16);
});

it.each<CardFit>([`full`, `compact`, `mini`, `tile`])(`pins the selection's dock at the cards' own sides on a %s board`, (fit) => {
    for (const gutter of [false, true]) {
        expect(boardInset(fit, gutter)).toBe(boardSides(fit, gutter).replaceAll(`px-`, `mx-`));
    }
});

// What a spacing comes to in a width, in pixels at the app's root size: a share of it, less a length, between two others.
const drawnAt = (spacing: string, width: number): number => {
    const [least, share, less, most] = /\[clamp\(([\d.]+)rem,([\d.]+)%(?:_-_([\d.]+)rem)?,([\d.]+)rem\)\]$/
        .exec(spacing)!
        .slice(1)
        .map((part: string | undefined) => Number(part ?? 0)) as [number, number, number, number];
    const rem = 16 * UI_BASE;
    return Math.min(Math.max(least * rem, (width * share) / 100 - less * rem), most * rem);
};
const spacingOf = (board: number) => {
    const side = drawnAt(LANE_SIDES, board);
    const gap = drawnAt(LANE_GAP, board - 2 * side);
    return { side, gap, lane: (board - 2 * side - 2 * gap) / 3 };
};

// The board's widths in screen pixels, as measured on the page.
it.each([
    [`the narrowest with columns`, 48 * 16 * UI_BASE],
    [`a 1440px screen's beside the chat`, 904],
    [`a 1600px screen's beside the chat`, 1064],
])(`parts the lanes by the board's own sides on a small board: %s`, (_board, width) => {
    const { side, gap } = spacingOf(width);
    expect(Math.abs(gap - side)).toBeLessThan(1);
    expect(gap).toBeGreaterThanOrEqual(1.5 * 16 * UI_BASE);
});

it.each([
    [`1920px`, 1860],
    [`2560px`, 2500],
])(`parts the lanes by a tenth of a lane on a %s screen with the chat folded away`, (_screen, width) => {
    const { gap, lane } = spacingOf(width);
    expect(gap / lane).toBeCloseTo(0.1, 1);
});
