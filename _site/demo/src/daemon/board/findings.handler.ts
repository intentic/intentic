import type { Findings, FindingsStart, WaitingFinding } from "@intentic/sandbox-contract/schemas/findings";
import { demoFindings } from "../../fixture/backlogs";
import { type Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { finishCard, putCard, workCard } from "./workCards";

// What waits for tonight's agents: left out, timed and started for real, each start a card on the board.

const TURN_MS = 12_000;

let start: FindingsStart = { kind: `nightly`, at: `02:00` };
let waiting: WaitingFinding[] | undefined;
const store = (): WaitingFinding[] => (waiting ??= demoFindings(Date.now()));

const nextAt = (): number | undefined => {
    if (start.kind !== `nightly` || store().every(({ left }) => left)) {
        return undefined;
    }
    const [hours = 0, minutes = 0] = start.at.split(`:`).map(Number);
    const today = new Date().setHours(hours, minutes, 0, 0);
    return today > Date.now() ? today : today + 86_400_000;
};
const view = (): Findings => {
    const at = nextAt();
    return { start, waiting: store(), ...(at === undefined ? {} : { nextAt: at }) };
};
const moved = (): Findings => {
    pushRuntime(`findings`);
    return view();
};
const startAll = (): void => {
    const now = Date.now();
    for (const { id, title } of store().filter(({ left }) => !left)) {
        putCard(workCard({ id, title, now }));
        setTimeout(() => finishCard(id, Date.now(), 0.18), TURN_MS);
    }
    waiting = store().filter(({ left }) => left);
};

export const findingsDoors = {
    list: () => view(),
    time: (next) => {
        start = next;
        if (next.kind === `at-once`) {
            startAll();
        }
        return moved();
    },
    leave: ({ id, left }) => {
        waiting = store().map((one) => (one.id === id ? { ...one, left } : one));
        return moved();
    },
    now: () => {
        startAll();
        return moved();
    },
} satisfies Doors<`findings`>;
