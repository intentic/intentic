import { type DockEntry, type DockKept, type DockSeat, type DockTone, standingLine } from "./dockSeats";

// One line of the dock stands and the rest are icons: the most pressing, until the reader picks another, which holds until
// something they have not seen asks for them.

const line = (seat: DockSeat, tone: DockTone, about = seat as string): DockEntry => ({ seat, tone, about: [about], icon: `circle`, label: about });
const ASK = line(`ask`, `ask`, `question 1`);
const LAND = line(`land`, `done`);
const RUNNING = line(`running`, `busy`);
const kept = (seat: DockSeat, ...seen: string[]): DockKept => ({ seat, seen });

it.each<[string, readonly DockEntry[], DockKept | undefined, DockSeat | undefined]>([
    [`the first in the order`, [ASK, LAND, RUNNING], undefined, `ask`],
    [`none of none`, [], undefined, undefined],
    [`the one picked, over one more pressing that was already seen`, [ASK, LAND, RUNNING], kept(`running`, `question 1`), `running`],
    [`a new ask over the one picked`, [line(`ask`, `ask`, `question 2`), LAND], kept(`land`, `question 1`), `ask`],
    // Work that finished asks nothing of anybody.
    [`the one picked, over one more pressing that asks nothing`, [LAND, RUNNING], kept(`running`), `running`],
    [`the first again once the one picked is gone`, [ASK, LAND], kept(`running`, `question 1`), `ask`],
    // An answer to the reader's own press: nothing waits on it, and it comes up all the same.
    [`an armed edit over what waits on the reader`, [line(`edit`, `on`), ASK], undefined, `edit`],
    [`what a command says back, over the one picked`, [line(`command`, `quiet`, `command 2`), ASK, LAND], kept(`land`, `question 1`), `command`],
    [`the one picked, over messages that wait since`, [LAND, line(`queue`, `quiet`)], kept(`land`), `land`],
    [`a turn that stopped over the one picked`, [line(`stopped`, `warning`, `turn 4`), LAND], kept(`land`, `question 1`), `stopped`],
])(`stands %s`, (_what, lines, was, stands) => {
    expect(standingLine(lines, was)?.seat).toBe(stands);
});
