import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { RoleLike } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { startingMode } from "../../../../models/conversations/run/turnDefaults";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { startOnMainLine } from "../../../../models/fleet/branches/branchStart";
import type { Operation } from "../../../../workbench/operations/operationRun";
import { type ComposerControl, CONTROL_ORDER, rowFor } from "../../composer/composerMore";
import type { useStartFrom } from "../../composer/composerStartFrom";
import type { SetChip } from "../../composer/set/setChip";
import { loopDesignWords } from "../../models/run-settings/loopDesignWords";
import type { RunThrough } from "../../models/run-settings/useRunThrough";
import { unplace, type useComposerControls } from "./composerControls";

// WHAT THE NEXT SEND DOES DIFFERENTLY, AS ONE LINE OF CHIPS (ComposerSetLine.vue). Every control composerMore.ts says is
// set to something other than its default says it here in one shape: what it is ("Runs on"), what it is set to, the
// picker its press opens, and the × that puts the default back. One table, so a state added later is said the way the
// others are, at every width and in either audience's words.
//
// Before it (2026-12-25) each was a pill of its own among the row's presses: six markups that lit or did not, dropped
// their names at three different widths, and came down to a bare glyph in the docked chat's ordinary width.

type Controls = ReturnType<typeof useComposerControls>;

export interface SetHost {
    readonly conversation: () => Conversation;
    readonly controls: Pick<
        Controls,
        | "inRow"
        | "controlSituation"
        | "placementLabel"
        | "remote"
        | "modeLabel"
        | "modeIcon"
        | "landing"
        | "voiceAgent"
        | "modeOpen"
        | "placementOpen"
        | "roleOpen"
    >;
    readonly mode: Ref<PermissionMode>;
    readonly startFrom: ReturnType<typeof useStartFrom>;
    readonly runThrough: Pick<RunThrough, "open" | "icon" | "name" | "hint" | "loop" | "running" | "clear" | "end">;
    readonly role: { readonly face: Readonly<Ref<RoleLike>>; readonly name: Readonly<Ref<string>>; readonly pick: (id: string | undefined) => void };
    /** The move back to this sandbox under way or refused (chatPresses.ts moveHereKey). */
    readonly move: Readonly<Ref<Operation<void> | undefined>>;
    readonly steered: Readonly<Ref<boolean>>;
    readonly reachable: Readonly<Ref<boolean>>;
}

export const useComposerSet = (host: SetHost) => {
    const { conversation, controls, runThrough, startFrom, role } = host;
    const { controlSituation, landing } = controls;

    // Named for the control rather than the press alone: "Back to default" of what is all a screen reader would have.
    const back = (control: ComposerControl, run: () => void): NonNullable<SetChip["clear"]> => ({
        label: t(`chat.composerSet.back`, { control: rowFor(control, controlSituation.value).label }),
        run,
    });

    const placement = (): SetChip => {
        const move = host.move.value;
        const failed = move?.failure !== undefined;
        const moving = move?.state === `running`;
        return {
            key: `placement`,
            icon: moving ? `spinner` : failed ? `exclamation-triangle` : controls.remote.value ? `boxes` : `desktop`,
            spin: moving,
            failed,
            lead: t(`chat.composerSet.runsOn`),
            name: controls.placementLabel.value,
            opens: controls.placementOpen,
            // Its first message fixed it; the menu says so and offers what can still be done (ChatPlacementMenu).
            ...(controlSituation.value.placementFixed === true ? {} : { clear: back(`placement`, () => unplace(conversation())) }),
        };
    };

    const run = (): SetChip => {
        const running = runThrough.running.value;
        const loop = runThrough.loop.value;
        const base = { key: `runThrough`, icon: runThrough.icon.value } as const;
        if (running !== undefined) {
            return {
                ...base,
                spin: true,
                lead: t(`chat.runThrough.loop`),
                name: `${running.iteration}/${running.maxIterations}`,
                clear: {
                    label: t(`chat.runThrough.stopLooping`),
                    tip: runThrough.hint.value,
                    run: () => void runThrough.end(),
                    disabled: !host.reachable.value,
                },
            };
        }
        return {
            ...base,
            lead: loop === undefined ? t(`chat.runThrough.workflow`) : t(`chat.runThrough.loop`),
            name: runThrough.name.value ?? ``,
            // A loop spends every round unattended, so what ends it and its ceilings are read before the send.
            ...(loop === undefined ? {} : { detail: loopDesignWords(loop) }),
            tip: runThrough.hint.value,
            opens: runThrough.open,
            clear: back(`runThrough`, runThrough.clear),
        };
    };

    const land = (): SetChip => {
        const lands = landing.lands.value;
        const plain = controlSituation.value.plain === true;
        const name = plain
            ? lands
                ? t(`chat.composerQuickPick.plain.goesInItself`)
                : t(`agents.agentStatus.keptSeparate`)
            : lands
              ? t(`chat.chatPane.landsWhenDone`)
              : t(`chat.chatPane.holdsOnBranch`);
        return {
            key: `land`,
            icon: lands ? `download` : plain ? `git-branch` : `pause`,
            name,
            ...(landing.midTurn.value ? { tip: { title: name, note: t(`chat.chatPane.appliesAfterTurn`) } } : {}),
            clear: back(`land`, landing.toggle),
        };
    };

    const seal = (): SetChip => {
        const closed = controlSituation.value.sealPrivate === true;
        return {
            key: `seal`,
            icon: closed ? `lock` : `unlock`,
            name: closed ? t(`chat.seal.private`) : t(`chat.seal.shared`),
            tip: { title: t(`chat.seal.who`), note: closed ? t(`chat.seal.privateHint`) : t(`chat.seal.sharedHint`) },
            // Follows the house again, as an unpressed draft does.
            clear: back(`seal`, () => (conversation().privateDraft.value = undefined)),
        };
    };

    const say: Readonly<Record<ComposerControl, () => SetChip>> = {
        mode: () => ({
            key: `mode`,
            icon: controls.modeIcon.value,
            name: controls.modeLabel.value,
            opens: controls.modeOpen,
            clear: back(`mode`, () => (host.mode.value = startingMode(conversation().isolated.value))),
        }),
        placement,
        startFrom: () => ({
            key: `startFrom`,
            icon: startFrom.icon.value,
            lead: t(`chat.composerSet.startsFrom`),
            name: startFrom.name.value,
            ...(startFrom.scope.value.branch === undefined
                ? {}
                : { tip: { title: t(`agents.branchStart.howItWorks`), note: t(`agents.branchStart.fromNote`) } }),
            opens: startFrom.open,
            clear: back(`startFrom`, () => startOnMainLine(conversation())),
        }),
        seal,
        role: () => ({
            key: `role`,
            icon: `users`,
            face: role.face.value,
            lead: t(`chat.words.acts`),
            name: role.name.value,
            tip: { title: t(`chat.chatPane.role`), note: t(`chat.chatPane.itsAccountsOnly`) },
            opens: controls.roleOpen,
            clear: back(`role`, () => role.pick(undefined)),
        }),
        runThrough: run,
        voice: () => ({
            key: `voice`,
            icon: `robot`,
            name: t(`chat.chatPane.writingAgent`),
            clear: back(`voice`, () => (controls.voiceAgent.value = false)),
        }),
        land,
    };

    // What a picked workflow does not decide: where the chat runs, what it starts from, who reads it, and itself.
    const OWN: ReadonlySet<ComposerControl> = new Set([`placement`, `startFrom`, `seal`, `runThrough`]);

    return {
        chips: computed((): readonly SetChip[] =>
            // On a computer's own agent the mode is a standing control on the row, set or not (ChatPane).
            CONTROL_ORDER.filter((control) => controls.inRow.value[control] && !(control === `mode` && controlSituation.value.computer === true)).map(
                (control) => ({ ...say[control](), steered: host.steered.value && !OWN.has(control) }),
            ),
        ),
    };
};
