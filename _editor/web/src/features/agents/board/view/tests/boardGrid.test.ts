import { NARROW_HYSTERESIS_REM, UI_BASE } from "@intentic/ui";
import { CAPACITY_RAIL_PX, PANE_COMFORT_PX } from "../../../../chat/panel/capacity/railWidth";
import { ICON_RAIL_SCREEN_PX } from "../../../../../workbench/window/iconRailWidth";
import { DEFAULT_CHAT_WIDTH } from "../../../../../workbench/window/useLayout";
import { boardInset, boardLayout, boardSides, type CardFit, LOUD, ROOMY_BOARD_REM } from "../boardGrid";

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
    // A 4K screen at 150%, the chat just wide enough for its Usage left rail, less the lane grid's own padding (lg:p-6).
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
