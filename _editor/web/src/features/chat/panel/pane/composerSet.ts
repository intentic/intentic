import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { RoleLike, Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type Ref } from "vue";
import { startingMode } from "../../../../models/conversations/run/turnDefaults";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { startOnMainLine } from "../../../../models/fleet/branches/branchStart";
import type { Operation } from "../../../../workbench/operations/operationRun";
import { type ComposerControl, type ComposerMoreRow, NAMED_ORDER, rowFor, WORKFLOW_LEAVES } from "../../composer/composerMore";
import type { useStartFrom } from "../../composer/composerStartFrom";
import type { SetControl } from "../../composer/set/setControl";
import { loopDesignWords } from "../../models/run-settings/loopDesignWords";
import type { RunThrough } from "../../models/run-settings/useRunThrough";
import { unplace, type useComposerControls } from "./composerControls";

// WHAT THE NEXT SEND DOES DIFFERENTLY, SAID BY THE BUTTON THAT SETS IT (ComposerSettingsButton.vue). Every control
// composerMore.ts says is set to something other than its default is one entry here: its name for the button, its row in
// the menu, the picker its press opens, and the way back to the default. One table, so a state added later is said the
// way the others are, at every width and in either audience's words.
//
// Until 2026-12-25 each was a pill of its own among the row's presses, down to a bare glyph in the docked chat's ordinary
// width; then, for a day, a line of lit chips inside the box, which took a quarter of it to say something as quiet as
// "Kept separate". The owner: "ugly and too loud".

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
        | "landing"
        | "voiceAgent"
        | "modeOpen"
        | "placementOpen"
        | "roleOpen"
        | "moreOpen"
        | "moreHint"
    >;
    readonly mode: Ref<PermissionMode>;
    readonly startFrom: ReturnType<typeof useStartFrom>;
    readonly runThrough: Pick<RunThrough, "open" | "icon" | "name" | "hint" | "loop" | "running" | "clear" | "end">;
    readonly role: { readonly face: Readonly<Ref<RoleLike>>; readonly name: Readonly<Ref<string>>; readonly pick: (id: string | undefined) => void };
    /** The move back to this sandbox under way or refused (chatPresses.ts moveHereKey). */
    readonly move: Readonly<Ref<Operation<void> | undefined>>;
    /** The strip over the box says this chat's work is kept separate, with the press that lands it (ChatLandStrip). */
    readonly landSaid: Readonly<Ref<boolean>>;
    readonly steered: Readonly<Ref<boolean>>;
    readonly reachable: Readonly<Ref<boolean>>;
}

export const useComposerSet = (host: SetHost) => {
    const { conversation, controls, runThrough, startFrom, role } = host;
    const { controlSituation, landing } = controls;

    const row = (control: ComposerControl, over: Partial<ComposerMoreRow>): ComposerMoreRow => ({ ...rowFor(control, controlSituation.value), ...over });
    // Named for the control rather than the press alone: "Back to default" of what is all a screen reader would have.
    const back = (control: ComposerControl, run: () => void): NonNullable<SetControl["clear"]> => ({
        label: t(`chat.composerSet.back`, { control: rowFor(control, controlSituation.value).label }),
        run,
    });

    const placement = (): SetControl => {
        const move = host.move.value;
        const failed = move?.failure !== undefined;
        const moving = move?.state === `running`;
        const name = controls.placementLabel.value;
        return {
            key: `placement`,
            name,
            row: row(`placement`, { value: name, icon: moving ? `spinner` : failed ? `exclamation-triangle` : controls.remote.value ? `boxes` : `desktop` }),
            spin: moving,
            failed,
            press: controls.placementOpen,
            // Its first message fixed it; the menu says so and offers what can still be done (ChatPlacementMenu).
            ...(controlSituation.value.placementFixed === true ? {} : { clear: back(`placement`, () => unplace(conversation())) }),
        };
    };

    const run = (): SetControl => {
        const running = runThrough.running.value;
        const loop = runThrough.loop.value;
        const icon = runThrough.icon.value;
        if (running !== undefined) {
            const name = `${t(`chat.runThrough.loop`)} ${running.iteration}/${running.maxIterations}`;
            return {
                key: `runThrough`,
                name,
                row: row(`runThrough`, { icon, value: name, description: t(`chat.runThrough.repeatsUntilMet`) }),
                spin: true,
                clear: {
                    label: t(`chat.runThrough.stopLooping`),
                    tip: runThrough.hint.value,
                    run: () => void runThrough.end(),
                    disabled: !host.reachable.value,
                },
            };
        }
        const name = runThrough.name.value ?? ``;
        return {
            key: `runThrough`,
            name,
            // A loop spends every round unattended, so what ends it and its ceilings are read before the send.
            row: row(`runThrough`, { icon, value: name, description: loop === undefined ? t(`chat.runThrough.messageIsRequest`) : loopDesignWords(loop) }),
            press: runThrough.open,
            clear: back(`runThrough`, runThrough.clear),
        };
    };

    const land = (): SetControl => {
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
            name,
            row: row(`land`, landing.midTurn.value ? { description: t(`chat.chatPane.appliesAfterTurn`) } : {}),
            press: `turnBack`,
            clear: back(`land`, landing.toggle),
        };
    };

    const say: Readonly<Record<ComposerControl, () => SetControl>> = {
        mode: () => ({
            key: `mode`,
            name: controls.modeLabel.value,
            row: row(`mode`, {}),
            press: controls.modeOpen,
            clear: back(`mode`, () => (host.mode.value = startingMode(conversation().isolated.value))),
        }),
        placement,
        startFrom: () => ({
            key: `startFrom`,
            name: startFrom.name.value,
            row: row(`startFrom`, {
                icon: startFrom.icon.value,
                value: startFrom.name.value,
                ...(startFrom.scope.value.branch === undefined ? {} : { description: t(`agents.branchStart.fromNote`) }),
            }),
            press: startFrom.open,
            clear: back(`startFrom`, () => startOnMainLine(conversation())),
        }),
        seal: () => ({
            key: `seal`,
            name: controlSituation.value.sealPrivate === true ? t(`chat.seal.private`) : t(`chat.seal.shared`),
            row: row(`seal`, {}),
            press: `turnBack`,
            // Follows the house again, as an unpressed draft does.
            clear: back(`seal`, () => (conversation().privateDraft.value = undefined)),
        }),
        role: () => ({
            key: `role`,
            name: role.name.value,
            row: row(`role`, { value: role.name.value }),
            face: role.face.value,
            press: controls.roleOpen,
            clear: back(`role`, () => role.pick(undefined)),
        }),
        runThrough: run,
        voice: () => ({
            key: `voice`,
            name: t(`chat.chatPane.writingAgent`),
            row: row(`voice`, { value: t(`chat.composerMore.on`) }),
            press: `turnBack`,
            clear: back(`voice`, () => (controls.voiceAgent.value = false)),
        }),
        land,
    };

    const set = computed((): readonly SetControl[] =>
        // On a computer's own agent the mode is a standing control on the row, set or not (ChatPane).
        NAMED_ORDER.filter((control) => controls.inRow.value[control] && !(control === `mode` && controlSituation.value.computer === true)).map((control) => ({
            ...say[control](),
            steered: host.steered.value && !WORKFLOW_LEAVES.has(control),
        })),
    );

    // The menu closes on every press, as it does on a row at its default: the next panel's dismissal never catches the
    // same press, and what a turn-back changed is read on the button.
    const clear = (control: SetControl): void => {
        controls.moreOpen.value = false;
        control.clear?.run();
    };

    return {
        set,
        // What the button names: not what a workflow decides instead, nor what the strip right over the box says already.
        said: computed(() => set.value.filter(({ key, steered }) => steered !== true && !(key === `land` && host.landSaid.value))),
        // The rest of a "+2" by name, before the press; with nothing set, what is behind the button.
        hint: computed(
            (): Tip =>
                set.value.length === 0
                    ? controls.moreHint.value
                    : { title: t(`chat.composerSet.label`), rows: set.value.map(({ row: { label, value } }) => ({ label, value })) },
        ),
        press: (control: SetControl): void => {
            if (control.press === `turnBack`) {
                clear(control);
            } else if (control.press !== undefined) {
                controls.moreOpen.value = false;
                control.press.value = true;
            }
        },
        clear,
    };
};
