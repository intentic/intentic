import { groupSummary } from "@intentic/ui/device";
import type { OsMark } from "@intentic/ui/device-machine";
import { formatAge } from "@intentic/ui/format";
import { osLabel, sideWarnings } from "../../../../models/sandbox/devices/deviceFacts";
import {
    boardBody,
    deviceState,
    deviceTone,
    machineMark,
    type MachineRow,
    type MachineVerdict,
    machineVerdict,
} from "../../../../models/sandbox/devices/deviceRows";
import { machineWork } from "../../../../models/sandbox/devices/work/deviceWork";

// WHAT THE BOARD SAYS ABOUT A COMPUTER, on a desktop's tile and a phone's row alike (2026-12-27): a name, a dot, and one
// line only when it is news. Both used to carry its processor, its memory and its system, which nobody chose a computer by,
// and the tile a line for every warning besides; those are on the tile's hover and on the computer's own page.

/** The first thing a computer wants, and how many more there are. */
export interface BoardNews {
    /** The sandbox or side it is about; absent for the computer's own, which its name already says. */
    readonly about: string | undefined;
    readonly text: string;
    readonly more: number;
}

// A warning is written as a sentence for the checklist it also stands in; a line on the board has no full stop.
const asLine = (text: string): string => text.replace(/[.。]$/u, ``);
/** Words that open a line open with a capital; the ones after a sandbox's name go on from it. */
export const opening = (text: string): string => `${text.charAt(0).toLocaleUpperCase()}${asLine(text).slice(1)}`;

export const boardNews = (machine: MachineRow, readAt: number): BoardNews | undefined => {
    const own = [...new Set(machine.environments.flatMap((side) => sideWarnings(side.device, readAt)))].map((text) => ({ about: undefined, text }));
    const held = machine.groups.flatMap((group) => groupSummary(group).warnings.map((text) => ({ about: group.title, text })));
    const [first, ...rest] = [...own, ...held];
    if (first !== undefined) {
        return { about: first.about, text: first.about === undefined ? opening(first.text) : asLine(first.text), more: rest.length };
    }
    // A PC only a distro of which still answers is amber for that alone, so the side that went is the news.
    const gone =
        machineVerdict(machine, readAt).status === `attention`
            ? machine.environments.find((side) => deviceTone(side.device, readAt) === `neutral`)?.device
            : undefined;
    return gone === undefined ? undefined : { about: osLabel(gone) ?? gone.label, text: deviceState(gone, readAt), more: 0 };
};

/** When the last of its sides was heard from; undefined for a computer that never said. */
export const lastSeenAt = (machine: MachineRow): number | undefined => {
    const heard = machine.environments.flatMap((side) => (side.device.lastSeen === undefined ? [] : [side.device.lastSeen]));
    return heard.length === 0 ? undefined : Math.max(...heard);
};

export interface ComputerLine {
    readonly machine: MachineRow;
    readonly verdict: MachineVerdict;
    readonly mark: OsMark;
    /** What is moving on it now: the one fact here about to change, so it goes before what it wants. */
    readonly doing: string | undefined;
    readonly news: BoardNews | undefined;
    /** The sandboxes the board's filter found it by, since it lists none. */
    readonly matches: string;
    /** How long it has been gone, once nothing on it answers. */
    readonly gone: string | undefined;
}

export const computerLine = (machine: MachineRow, needle: string, ownSlug: string | undefined, readAt: number): ComputerLine => {
    const verdict = machineVerdict(machine, readAt);
    const seen = lastSeenAt(machine);
    return {
        machine,
        verdict,
        mark: machineMark(machine),
        doing: machineWork(machine.key),
        news: verdict.status === `attention` ? boardNews(machine, readAt) : undefined,
        matches: boardBody(machine, needle, ownSlug, readAt).matches.join(`, `),
        gone: verdict.status === `offline` && seen !== undefined ? formatAge(seen, readAt) : undefined,
    };
};

/** Whether it has a line to say at all; most computers, most of the time, are their name and their dot. */
export const hasWords = (line: ComputerLine): boolean => line.doing !== undefined || line.news !== undefined || line.matches !== ``;
