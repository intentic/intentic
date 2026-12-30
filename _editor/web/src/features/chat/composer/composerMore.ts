import type { IconName } from "@intentic/ui";
import type { RunThroughState } from "../models/run-settings/useRunThrough";
import { t } from "@intentic/ui/i18n";
import { FULL_ACCESS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { builtInRoleView } from "../../../models/sandbox/roles/builtInRoles";

// One rule for the composer's settings: they are all rows of the menu behind one button (ComposerMoreMenu), and what is set
// to anything but its default is said on that button by name (set/ComposerSettingsButton.vue), so what Send does
// differently is read before it is pressed. A pure, testable table; model and effort aren't here since the row places
// them itself (effort draws nothing at all under Auto). The rest of the row is presses, not settings: attach, the mic,
// and Send with its caret.
//
// THE READER'S WORDS DECIDE WHAT MORE OFFERS, NEVER WHAT IS SHOWN AS SET (2026-12-25). Plain words kept placement, a role
// or a loop out of both, so "Start on radarsu-omen" pressed in a hands-off sandbox left a composer that looked untouched
// while its next message went to another computer.

// When the message goes is not one of them: it is the send's own caret (ChatPane), beside the press it changes.
export type ComposerControl = `placement` | `startFrom` | `seal` | `role` | `runThrough` | `voice` | `land`;

/** Order the controls at their default read in, down the menu. */
export const CONTROL_ORDER: readonly ComposerControl[] = [`placement`, `startFrom`, `seal`, `role`, `runThrough`, `voice`, `land`];

/**
 * Order the set ones are named in: the button has room for the first, and the menu lists them all in this order over the
 * rest. Where the message goes, then what sending it does, then how the chat is kept; whether its work lands, which is
 * read once the work is done, comes last.
 */
export const NAMED_ORDER: readonly ComposerControl[] = [`placement`, `runThrough`, `voice`, `role`, `startFrom`, `seal`, `land`];

/** The ones that change where this message goes or what sending it does, which the button says in full ink. */
export const CHANGES_SEND: ReadonlySet<ComposerControl> = new Set([`placement`, `runThrough`, `voice`, `role`, `startFrom`]);

/** What a picked workflow leaves to the chat: where it runs, what it starts from, who reads it, and the workflow itself. */
export const WORKFLOW_LEAVES: ReadonlySet<ComposerControl> = new Set([`placement`, `startFrom`, `seal`, `runThrough`]);

export interface ComposerControlSituation {
    /**
     * Whether there is anywhere else to run: a runner is paired (busy, asleep or not), another sandbox is reachable, or the
     * chat is already placed. A chat the board has seen keeps the row too, since placement is fixed then and the menu says
     * where it runs.
     */
    readonly placementOffered: boolean;
    /** Running somewhere other than this sandbox: on one of its runners, or in another box. */
    readonly placed: boolean;
    /**
     * Where it runs was fixed by its first message (Conversation.registered): the row still opens, to say so and offer a
     * new agent, but it reads locked before it is pressed so nobody hunts for a pick that cannot take. Absent reads as open.
     */
    readonly placementFixed?: boolean;
    /**
     * Where a new agent starts is still this chat's to choose: a draft nothing has been sent from, on a private copy in
     * this sandbox (composerStartFrom.ts). Absent reads as not offered.
     */
    readonly startOffered?: boolean;
    /** It starts from a branch or another agent's copy rather than the main line. */
    readonly startSet?: boolean;
    /** The shared workspace's main line by name ("main"), what a new agent starts from by default. */
    readonly mainLine?: string | undefined;
    /**
     * Whether it starts private is still this chat's to answer: the house lets conversations be private and nothing has
     * been sent yet. Absent reads as not offered.
     */
    readonly sealOffered?: boolean;
    /** Whether it starts private, as answered now: the reader's own press, else the house's start for them. */
    readonly sealPrivate?: boolean;
    /** Whether that answer is the reader's own and differs from the house's start. */
    readonly sealOwn?: boolean;
    readonly role: string | undefined;
    readonly runThrough: RunThroughState;
    readonly voiceAgent: boolean;
    /** Roles belong to one daemon, so a chat living in another sandbox is offered none. */
    readonly roleOffered: boolean;
    /** Writing as the agent needs a transcript to place into: offered from this chat's first turn on. */
    readonly voiceOffered: boolean;
    /** Whether finished work lands by itself is this chat's to answer: a private copy here, and a reader who may land. */
    readonly landOffered: boolean;
    /** Whether it does, as this chat answers it now (its own answer, else the sandbox's). */
    readonly lands: boolean;
    /** Whether that answer is the chat's own rather than the sandbox's. */
    readonly landOwn: boolean;
    /**
     * Plain words keep where it runs and whether its work stays out of the files, worded without the developer's terms.
     * Model and effort have their own controls in either audience. Absent reads as the developer's menu.
     */
    readonly plain?: boolean;
    /** A guest talks to the assistant it was handed, with its model: nothing here is theirs to change. */
    readonly guest?: boolean;
    /**
     * The chat is with an agent that runs on this computer itself, outside every sandbox (local/agents/): where it runs,
     * what it starts from, who it acts as, a workflow or a loop to run it through, writing as the agent and landing are all
     * a sandbox's, so it is offered nothing here. Absent reads as a sandbox's chat.
     */
    readonly computer?: boolean;
}

// A name and a value, and no line under them (the owner, 2026-12-30): a name that needs explaining is the wrong name.
export interface ComposerMoreRow {
    readonly key: ComposerControl;
    readonly icon: IconName;
    readonly label: string;
    /** What it is set to right now. */
    readonly value: string;
    /** The value can no longer be changed here: drawn with a lock, and its picker says why. */
    readonly locked?: true;
}

/** One yes or no per control: whether it applies, is set, or is said on the button. */
export type ControlFlags = Readonly<Record<ComposerControl, boolean>>;

const NOTHING: ControlFlags = { placement: false, startFrom: false, seal: false, role: false, runThrough: false, voice: false, land: false };

/** Whether the control means anything to this chat's next send. One that doesn't is in neither place, set or not. */
const appliesIn = (situation: ComposerControlSituation): ControlFlags => {
    if (situation.guest === true || situation.computer === true) {
        return NOTHING;
    }
    return {
        placement: situation.placementOffered,
        startFrom: situation.startOffered === true,
        seal: situation.sealOffered === true,
        role: situation.roleOffered,
        runThrough: true,
        voice: situation.voiceOffered,
        land: situation.landOffered,
    };
};

// What More offers a reader of plain words: where it runs, who reads it, and whether the work stays out of the
// files, since a hands-off sandbox lands everything else, so this is the one way to ask something of an agent without its
// edits going in. The rest are a developer's tools. Set all the same (an `@` pick), they are shown.
//
// Where it runs was one of the rest until 2026-12-29: the owner, on a hands-off sandbox with runners, read a menu with no
// word of them as the runners being gone. The strip offered one of them whenever this machine was busy, and `@` did always.
const PLAIN_OFFERS: ReadonlySet<ComposerControl> = new Set([`placement`, `seal`, `land`]);

// Whether a control is doing something to the next send; the whole rule turns on this predicate. A
// running loop counts (its row is also its stop).
const setIn = (situation: ComposerControlSituation): ControlFlags => ({
    placement: situation.placed,
    startFrom: situation.startSet === true,
    seal: situation.sealOwn === true,
    role: situation.role !== undefined,
    runThrough: situation.runThrough !== `idle`,
    voice: situation.voiceAgent,
    land: situation.landOwn,
});

/** Controls the button says: this chat's to send with, and set to something other than their default. */
export const ridesRow = (situation: ComposerControlSituation): ControlFlags => {
    const applies = appliesIn(situation);
    const set = setIn(situation);
    return {
        placement: applies.placement && set.placement,
        startFrom: applies.startFrom && set.startFrom,
        seal: applies.seal && set.seal,
        role: applies.role && set.role,
        runThrough: applies.runThrough && set.runThrough,
        voice: applies.voice && set.voice,
        land: applies.land && set.land,
    };
};

/**
 * One control's row in the menu: its name in the reader's words, and its value. Where only a set control
 * knows its value (a computer, a role, a branch), this is the default's, and composerSet.ts puts the set one over it.
 */
export const rowFor = (control: ComposerControl, situation: ComposerControlSituation): ComposerMoreRow => {
    switch (control) {
        // Fixed once the first message went: locked, which reads before anyone presses it.
        case `placement`:
            return {
                key: control,
                icon: `desktop`,
                label: t(`chat.words.whereRuns`),
                value: t(`shared.thisSandbox`),
                ...(situation.placementFixed === true ? { locked: true as const } : {}),
            };
        case `startFrom`:
            return {
                key: control,
                icon: `git-branch`,
                label: t(`chat.composerMore.startFrom`),
                value: situation.mainLine ?? t(`workspace.workspaceScopeChip.mainLine`),
            };
        // The press itself, as landing's is: it starts the chat the other way, and the same press turns it back.
        case `seal`: {
            const closed = situation.sealPrivate === true;
            return {
                key: control,
                icon: closed ? `lock` : `unlock`,
                label: t(`chat.seal.who`),
                value: closed ? t(`chat.seal.private`) : t(`chat.seal.shared`),
            };
        }
        case `role`:
            return {
                key: control,
                icon: `users`,
                label: t(`chat.words.acts`),
                // Unset is Full access.
                value: builtInRoleView(FULL_ACCESS_ROLE).label,
            };
        case `runThrough`:
            return {
                key: control,
                icon: `fork`,
                label: t(`chat.runThrough.loopOrWorkflow`),
                value: t(`chat.composerMore.off`),
            };
        case `voice`:
            return {
                key: control,
                icon: `robot`,
                label: t(`chat.composerMore.writeAgent`),
                value: t(`chat.composerMore.off`),
            };
        // The press itself, as voice's is: it turns the answer the other way, and the same press turns it back.
        case `land`:
            if (situation.plain === true) {
                return {
                    key: control,
                    icon: `git-branch`,
                    label: t(`chat.composerMore.plain.keepSeparate`),
                    value: situation.lands ? t(`chat.composerMore.off`) : t(`chat.composerMore.on`),
                };
            }
            return {
                key: control,
                icon: `download`,
                label: t(`chat.composerMore.landWhenDone`),
                value: situation.lands ? t(`chat.composerMore.on`) : t(`chat.composerMore.off`),
            };
    }
};

/** Every control the menu offers this reader at its default, under the ones that are set. */
export const overflowRows = (situation: ComposerControlSituation): ComposerMoreRow[] => {
    const applies = appliesIn(situation);
    const set = setIn(situation);
    return CONTROL_ORDER.filter((control) => applies[control] && !set[control] && (situation.plain !== true || PLAIN_OFFERS.has(control))).map(
        (control) => rowFor(control, situation),
    );
};
