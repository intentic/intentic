import type { AudioSource } from "@intentic/sandbox-contract/schemas/audio";
import { type DeviceSandboxGroup, groupSummary } from "@intentic/ui/device";
import { followsDefault } from "../../../../models/sandbox/audio/hearing";
import { sideWarnings, stoppedWarnings } from "../../../../models/sandbox/devices/deviceFacts";
import { type MachineRow, machineVerdict } from "../../../../models/sandbox/devices/deviceRows";
import type { Errand, MapLayout } from "../map/machineMap";

// WHAT A PHONE SAYS ABOUT A COMPUTER (2026-12-27). A phone is where somebody away from the desk asks "is it up", "does it
// want me" and "let me in", and the desktop's answers to everything else (its processor, its memory, its shells, each
// sandbox's share) made every one of those three harder to find. So a line here is a name, a dot, and words only when
// they are news. Pure: these pick what is said, the components beside it draw it.

/** The first thing a computer wants, and how many more there are. */
export interface BoardNews {
    /** The sandbox it is about; absent for the computer's own, which the row already names. */
    readonly about: string | undefined;
    readonly text: string;
    readonly more: number;
}

// A warning is written as a sentence for the checklist it also stands in; a row's line has no full stop.
const asLine = (text: string): string => text.replace(/[.。]$/u, ``);
// A line that opens a row opens with a capital; one after a sandbox's name goes on from it.
const opening = (text: string): string => `${text.charAt(0).toLocaleUpperCase()}${asLine(text).slice(1)}`;

export const boardNews = (machine: MachineRow, readAt: number): BoardNews | undefined => {
    const own = [...new Set(machine.environments.flatMap((side) => sideWarnings(side.device, readAt)))].map((text) => ({ about: undefined, text }));
    const held = machine.groups.flatMap((group) => groupSummary(group).warnings.map((text) => ({ about: group.title, text })));
    const [first, ...rest] = [...own, ...held];
    return first === undefined ? undefined : { about: first.about, text: first.about === undefined ? opening(first.text) : asLine(first.text), more: rest.length };
};

/** When the last of its sides was heard from; undefined for a computer that never said. */
export const lastSeenAt = (machine: MachineRow): number | undefined => {
    const heard = machine.environments.flatMap((side) => (side.device.lastSeen === undefined ? [] : [side.device.lastSeen]));
    return heard.length === 0 ? undefined : Math.max(...heard);
};

/** The board as a phone reads it: what answers, the ones that want a hand first, then what does not, last heard first. */
export const boardShelves = (machines: readonly MachineRow[], readAt: number): { readonly up: readonly MachineRow[]; readonly away: readonly MachineRow[] } => {
    const status = new Map(machines.map((machine) => [machine.key, machineVerdict(machine, readAt).status]));
    const wants = (machine: MachineRow): number => Number(status.get(machine.key) === `attention`);
    return {
        up: machines.filter((machine) => status.get(machine.key) !== `offline`).toSorted((a, b) => wants(b) - wants(a)),
        away: machines.filter((machine) => status.get(machine.key) === `offline`).toSorted((a, b) => (lastSeenAt(b) ?? 0) - (lastSeenAt(a) ?? 0)),
    };
};

/** What a phone's computer asks for: what warns, and the upkeep only where there is nothing else to say, since a computer
 *  that is away has just the one line, how to get it back. A side whose agent or sync has stopped is asked for here too,
 *  where a desktop says it on the side it draws, or the board's amber dot led to a screen with nothing amber on it. */
export const phoneErrands = (errands: readonly Errand[], machine: Pick<MachineRow, `environments`>, readAt: number, away: boolean): readonly Errand[] => {
    const stopped = away
        ? []
        : machine.environments.flatMap((side) =>
              stoppedWarnings(side.device, readAt).map(
                  (text): Errand => ({
                      key: `${side.device.key}:${text}`,
                      part: { kind: `side`, key: side.device.key },
                      side: side.device.key,
                      who: undefined,
                      text,
                      tone: `warning`,
                  }),
              ),
          );
    return [...stopped, ...errands.filter((errand) => away || errand.tone !== `info`)].map((errand) => ({ ...errand, text: opening(errand.text) }));
};

/** A list cut to its first few, with how many a press adds; whole where that press would add a single row. */
export const firstFew = <T,>(items: readonly T[], few: number): readonly T[] => (items.length > few + 1 ? items.slice(0, few) : items);

/** How many sandboxes a computer's screen lists before "more". */
export const SANDBOXES_SHOWN = 6;

/** The sandboxes on a computer's screen: people's own first, or the folders it keeps where it runs none, then what a
 *  press on "more" adds: the runners, and what it keeps for sandboxes that run elsewhere. */
export const phoneSandboxes = (layout: MapLayout): { readonly shown: readonly DeviceSandboxGroup[]; readonly more: readonly DeviceSandboxGroup[] } => {
    const here = layout.here.map((tile) => tile.group);
    const rest = [...layout.runners.map((tile) => tile.group), ...layout.elsewhere, ...layout.idle];
    const lead = here.length > 0 ? here : rest;
    const more = [...lead.slice(SANDBOXES_SHOWN), ...(here.length > 0 ? rest : [])];
    // A press that adds one row costs the row it would have saved.
    return more.length === 1 ? { shown: [...lead.slice(0, SANDBOXES_SHOWN), ...more], more: [] } : { shown: lead.slice(0, SANDBOXES_SHOWN), more };
};

/** A computer's sound as a phone lists it. */
export interface PhoneSound {
    /** What is heard now, then what can be. */
    readonly shown: readonly AudioSource[];
    /** The kinds this sandbox may not hear: one line each, however many microphones that is. */
    readonly off: readonly AudioSource[`kind`][];
}

// The default output is listed twice by a computer, once as whatever is the default and once by its name; a phone keeps
// the first unless the second is the one being heard.
export const phoneSound = (sources: readonly AudioSource[], heard: (ref: string) => boolean): PhoneSound => {
    const following = new Set(sources.filter((source) => source.granted && followsDefault(source)).map((source) => source.kind));
    const kept = sources.filter((source) => heard(source.ref) || (source.granted && !(source.isDefault === true && !followsDefault(source) && following.has(source.kind))));
    return {
        shown: kept.toSorted((a, b) => Number(heard(b.ref)) - Number(heard(a.ref))),
        off: [...new Set(sources.filter((source) => !source.granted && !heard(source.ref)).map((source) => source.kind))],
    };
};
