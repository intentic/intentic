import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentScriptRun } from "@intentic/sandbox-contract/schemas/agents";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { t } from "@intentic/ui/i18n";
import { type IconName, ICONS } from "@intentic/ui/icons";
import type { NativeFace, NativeMark } from "../../../../app/environments/nativeApp";
import type { LiveCardRow, LiveFace, LivePress } from "../../../../app/environments/nativeCardPresses";
import { SELF_START_GLYPHS, type SelfStart, selfStartTip } from "../../../../models/agent-status/agentStatus-clock";
import { childLook, type RunLook } from "../../../../models/fleet/board/childLook";
import { startingChild } from "../../../../models/fleet/board/childFold";
import { subagentLive } from "../../../../models/fleet/subagentRoster";
import { type Stamp, stampMark, stampName, stampState } from "../../../../models/fleet/board/stamps";

/* WHAT AN AGENT'S CARD SAYS BEYOND WHAT THE ANDROID APP READS OF IT ITSELF. The app draws its own card of an agent from the
   roster: its title, its ring, the word in its corner, why its last turn failed, what it asks, the land it offers. The rest of
   what the web's card says (AgentCard.vue) is a line each here, in the card's own words and with its own presses, so a line
   added to the web's card reaches the app by being added here, with no build of the app. Pure: the readings are the card's
   (cardReading.ts), taken by AgentFaceRead.vue. */

const TONES: Readonly<Record<string, NativeMark[`tone`]>> = { "text-link": `primary`, "text-success": `success`, "text-warning": `warning`, "text-danger": `danger` };
const mark = (icon: IconName, ink?: string, spin?: boolean): NativeMark => {
    const tone = TONES[ink ?? ``];
    return { glyph: ICONS[icon], ...(tone === undefined ? {} : { tone }), ...(spin === true ? { spin } : {}) };
};

/** A line of the card: its glyph in the ink the web's card gives it, its words, and what may be pressed on it. */
export interface FaceLine {
    readonly id: string;
    readonly icon: IconName;
    readonly ink?: string | undefined;
    readonly text: string;
    readonly end?: string | undefined;
    readonly presses?: readonly LivePress[];
}
const lineRow = ({ id, icon, ink, text, end, presses }: FaceLine): LiveCardRow => ({
    id,
    title: text,
    mark: mark(icon, ink),
    ...(end === undefined ? {} : { end }),
    ...(presses === undefined || presses.length === 0 ? {} : { presses }),
});

/** When it goes again by itself. A booked message is the app's own line, with its own Send now. */
export const goesLine = (goes: SelfStart | undefined, now: number, provider: string): FaceLine | undefined => {
    if (goes === undefined || goes.kind === `send`) {
        return undefined;
    }
    const icon = SELF_START_GLYPHS[goes.kind];
    // A resend's words are its time alone, which its glyph says the verb of on the web: here its name leads.
    return goes.kind === `resend`
        ? { id: `goes`, icon, text: selfStartTip(goes, now, provider).title, end: goes.text }
        : { id: `goes`, icon, text: goes.text };
};

const STAMP_ICONS: Readonly<Record<Stamp[`kind`], IconName>> = { self: `terminal`, review: `eye`, test: `flask` };
const STAMP_TONES: Readonly<Record<Stamp[`outcome`], NativeMark[`tone`]>> = { passed: `success`, findings: `warning`, failed: `danger`, running: `primary`, done: undefined };
const stampFace = (stamp: Stamp): NonNullable<NativeFace[`marks`]>[number] => {
    const tone = stamp.stale ? undefined : STAMP_TONES[stamp.outcome];
    const count = stampMark(stamp);
    return {
        glyph: ICONS[STAMP_ICONS[stamp.kind]],
        ...(tone === undefined ? {} : { tone }),
        ...(count === undefined ? {} : { count }),
        says: `${stampName(stamp)}: ${stampState(stamp)}${stamp.stale ? ` · ${t(`agents.stamps.stale`)}` : ``}`,
    };
};

/** What a child runs on, as its row in a tray says it: the model, and the tier it runs at. */
export const runWords = (run: RunLook | undefined): string | undefined => (run === undefined ? undefined : [run.model, run.effort?.label].filter(Boolean).join(` · `));

/** What stands in a card's tray (ChildRows.vue) without being an agent the app has a card of: its workflow runs, each with its
 *  Stop, and the agents at work that are no conversation, or not one yet. */
export const trayRows = (
    provider: AgentProvider,
    runs: readonly AgentScriptRun[],
    subagents: readonly SubagentSession[],
    stop: (run: AgentScriptRun) => void,
): readonly LiveCardRow[] => [
    ...runs.map((run): LiveCardRow => ({
        id: `run:${run.id}`,
        title: run.name,
        mark: mark(`sitemap`, `text-link`),
        says: [run.phase, t(`agents.familyStop.workflowCounts`, { working: run.working, calls: run.calls })].filter(Boolean).join(` · `),
        presses: [{ id: `stop`, label: t(`ui.action.stop`), run: () => stop(run) }],
    })),
    ...subagents.filter(subagentLive).map((child): LiveCardRow => {
        const { title, glyph, hint, run } = childLook(child, provider);
        const says = startingChild(child) ? hint : runWords(run);
        return { id: `child:${child.id}`, title, mark: mark(glyph.icon, glyph.class, glyph.spin), ...(says === undefined ? {} : { says }) };
    }),
];

export interface FaceReading {
    readonly agent: string;
    readonly title?: string | undefined;
    readonly facts: readonly (string | undefined)[];
    readonly stamps: readonly Stamp[];
    readonly lines: readonly (FaceLine | undefined)[];
    readonly presses: readonly (LivePress | undefined)[];
    readonly news?: string | undefined;
    readonly tray?: readonly LiveCardRow[];
    readonly rides?: LiveFace[`rides`] | undefined;
    readonly past?: boolean;
    readonly path?: string | undefined;
}

/** Undefined for an agent of which the app's own card says everything there is. */
export const agentFace = ({ agent, title, facts, stamps, lines, presses, news, tray, rides, past, path }: FaceReading): LiveFace | undefined => {
    const said = facts.filter((fact) => fact !== undefined && fact !== ``).join(` · `);
    const rows = lines.filter((line) => line !== undefined).map(lineRow);
    const offered = presses.filter((press) => press !== undefined);
    const face: Omit<LiveFace, `agent`> = {
        ...(title === undefined ? {} : { title }),
        ...(said === `` ? {} : { facts: said }),
        ...(stamps.length === 0 ? {} : { marks: stamps.map(stampFace) }),
        ...(rows.length === 0 ? {} : { rows }),
        ...(offered.length === 0 ? {} : { presses: offered }),
        ...(news === undefined ? {} : { news }),
        ...(tray === undefined || tray.length === 0 ? {} : { tray }),
        ...(rides === undefined || Object.keys(rides).length === 0 ? {} : { rides }),
        ...(past === true ? { past } : {}),
        ...(path === undefined ? {} : { path }),
    };
    return Object.keys(face).length === 0 ? undefined : { agent, ...face };
};
