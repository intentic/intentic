import type { IcEvent } from "./generated/ic-event-types.js";

// WHAT `ic` SAYS, READ. Asked for events, ic prints one JSON object per line, typed by the code that writes it
// (_hosts/ic/ic-client/src/event.blood, which generates the types below); the plain line it stands for rides in `text`, so a
// log shows the same words either way.

export type { IcEvent, Requirement, RequirementState, SetupPhase, Stop, UpdateStage } from "./generated/ic-event-types.js";

/** What asks an ic for events. One from before them ignores it and prints its plain lines. */
export const EVENTS_ENV = `INTENTIC_EVENTS`;

/** One thing a run said: the words a person reads, and what it was where the ic that said it tells. */
export interface IcLine {
    readonly text: string;
    readonly event?: IcEvent | undefined;
}

/** A line as ic printed it. */
export const icLine = (line: string): IcLine => {
    if (!line.startsWith(`{"event":`)) {
        return { text: line };
    }
    try {
        // SAFETY: only `text` is read here, and it is checked; the rest is ic's own event, whose kinds every reader picks from by name.
        const { text, ...event } = JSON.parse(line) as IcEvent & { text?: unknown };
        return typeof text === `string` ? { text, event: event as IcEvent } : { text: line };
        // allow(silent-catch): a line that only looks like an event is a line like any other
    } catch {
        return { text: line };
    }
};

// THE LINES OF AN ic THAT SENDS NO EVENTS (before 2026-12-21, on a machine that has not updated yet): everything that reads
// a run's words for what they mean is here, but for the update card's sentences (web, deviceUpdateStages.ts). It goes when
// no such ic is left; nothing new is read this way.

// Format: `intentic: [<phase>] <sentence>`; unphased output is detail under the running step, not a step itself.
const STEP = /^intentic: \[([a-z-]+)\] (.*)$/;

// Fraction complete per layer state; only Downloading and Extracting actually take time.
const LAYER_DONE: Readonly<Record<string, number>> = {
    "Pulling fs layer": 0,
    Waiting: 0,
    Downloading: 0.15,
    "Verifying Checksum": 0.6,
    "Download complete": 0.6,
    Extracting: 0.8,
    "Pull complete": 1,
    "Already exists": 1,
};
// One line per layer per state change, a layer id being hex in either case.
const LAYER = new RegExp(`^([0-9a-fA-F]{6,}): (${Object.keys(LAYER_DONE).join(`|`)})`);

// The image's download, every two seconds: `downloading the sandbox image: 812 of 2140 MB (11.2 MB/s)`, indented when
// piped. Its "MB" is 1024 × 1024 bytes.
const DOWNLOAD = /\bdownloading the sandbox image: (\d+) of (\d+) MB\b/;
const MIB = 1024 * 1024;

// Everything else ic says of itself; the rest of a run's output is docker's and the scripts' own.
const NARRATION = /^intentic: (.*)$/;

const eventFromText = (said: string): IcEvent | undefined => {
    const step = STEP.exec(said);
    if (step !== null) {
        return { event: `step`, phase: step[1] ?? ``, said: (step[2] ?? ``).trim() };
    }
    const download = DOWNLOAD.exec(said);
    if (download !== null) {
        return { event: `bytes`, done: Number(download[1]) * MIB, total: Number(download[2]) * MIB, said: said.trim() };
    }
    const layer = LAYER.exec(said);
    if (layer !== null) {
        return { event: `layer`, id: layer[1] ?? ``, share: LAYER_DONE[layer[2] ?? ``] ?? 0, said };
    }
    const narrated = NARRATION.exec(said);
    return narrated === null ? undefined : { event: `note`, said: narrated[1] ?? `` };
};

/** What a line says: ic's own word for it, else what an older ic's words are known to mean; undefined for any other line. */
export const eventOf = ({ text, event }: IcLine): IcEvent | undefined => event ?? eventFromText(text);

/** What ic says of the step it is on, for the reader watching it; undefined for output, and for a line that only goes on with the one above. */
export const sentenceOf = (event: IcEvent | undefined): string | undefined => {
    switch (event?.event) {
        case `step`:
        case `stage`:
        case `note`:
        case `unfinished`:
        case `result`: {
            const first = event.said.split(`\n`, 1)[0] ?? ``;
            return first.startsWith(` `) || first.trim() === `` ? undefined : first.trim();
        }
        default:
            return undefined;
    }
};
