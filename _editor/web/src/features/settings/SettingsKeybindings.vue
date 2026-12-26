<script setup lang="ts">
import { Button, FilterBar, Row, RowGroup, RowNote, type Tip, ToggleSwitch, toneRim, ui, useRemembered } from "@intentic/ui";
import { computed, onUnmounted, ref } from "vue";
import { keymapCommands } from "../../workbench/commands/builtinCommands";
import { commandLabel } from "../../workbench/commands/useCommands";
import { rankCommands } from "../../workbench/commands/commandSearch";
import { chordFromEvent, formatChord, isApplePlatform } from "../../workbench/commands/keybindings";
import { effectiveKeybinding, keymapOverrides, useKeymap } from "../../workbench/commands/useKeymap";
import { useT } from "@intentic/ui/i18n";
import { categoryLabel } from "../../workbench/commands/categories";
import { useAudience } from "../../app/useAudience";
import { installApp, installOffered } from "../../workbench/commands/appInstall";
import { chordKeeper } from "../../workbench/commands/reservedChords";
import { inAppWindow } from "../../workbench/commands/windowKind";
import { optionIsMeta } from "../terminal/terminalEditKeys";
import HintLanes from "../../components/hint/HintLanes.vue";

// Lists every command a person can bind (keymapCommands: every declared built-in, whichever window this is and whatever
// it has mounted, and every live registration, extensions' included) with its effective chord; lets the user record,
// reset, or unbind a shortcut, live everywhere via the keymap store. Recording captures one keystroke in the capture
// phase, so the shell's dispatcher never fires the old shortcut mid-capture.

const t = useT();

const isMac = isApplePlatform();
const appWindow = inAppWindow();
const { setKeybinding, unbindKeybinding, resetKeybinding, resetKeymap } = useKeymap();

const query = useRemembered(`keybindings.query`, ``, `filter`);
// The command id currently capturing a keystroke, or undefined when not recording.
const recording = ref<string | undefined>(undefined);
// A command's id (`view.agents`) is a developer's handle on it, and says why the row answers a search its name does not
// hold; no other row needs it.
const { maker } = useAudience();
const foundById = (row: CommandRow): boolean => {
    const typed = query.value.trim().toLowerCase();
    return !maker.value && typed !== `` && row.command.toLowerCase().includes(typed) && !row.label.toLowerCase().includes(typed);
};

interface CommandRow {
    readonly command: string;
    readonly title: string;
    readonly category: string | undefined;
    /** "Category: Title", for the places that need the command's whole name in one string (tooltips, aria). */
    readonly label: string;
    readonly owner: string;
    readonly chord: string | undefined;
    readonly overridden: boolean;
    readonly hasDefault: boolean;
}

// Filtered and ordered by the palette's own matcher, so a word that finds a command there finds it here; families end
// up in one run, since ordering falls back to the "Category: Title" the palette shows.
const rows = computed<readonly CommandRow[]>(() =>
    rankCommands(keymapCommands.value, query.value).map((entry): CommandRow => ({
        command: entry.command,
        title: entry.title,
        // The family in the reader's language ("Przejdź do"), never its id ("Go to"), which is an English constant.
        category: entry.category === undefined ? undefined : categoryLabel(entry.category),
        label: commandLabel(entry),
        owner: entry.owner,
        chord: effectiveKeybinding(entry.command, entry.keybinding),
        overridden: keymapOverrides.value[entry.command] !== undefined,
        hasDefault: entry.keybinding !== undefined,
    })),
);

// Any override at all → the "Reset all" affordance is meaningful.
const hasAnyOverride = computed(() => Object.keys(keymapOverrides.value).length > 0);

// Chord → commands sharing it, for collision warnings; a `when` gate excludes a command since it can't collide.
const chordOwners = computed<Record<string, readonly string[]>>(() => {
    const byChord: Record<string, string[]> = {};
    for (const entry of keymapCommands.value) {
        if (entry.when !== undefined) {
            continue;
        }
        const chord = effectiveKeybinding(entry.command, entry.keybinding);
        if (chord !== undefined) {
            (byChord[chord] ??= []).push(entry.command);
        }
    }
    return byChord;
});
const conflicting = (chord: string | undefined): boolean => chord !== undefined && (chordOwners.value[chord]?.length ?? 0) > 1;
// The clash's hover names the other command(s) on the same chord, which is what the reader has to go and change.
const conflictTip = (row: CommandRow): Tip => {
    const others = (row.chord === undefined ? [] : (chordOwners.value[row.chord] ?? []))
        .filter((command) => command !== row.command)
        .map((command) => {
            const entry = keymapCommands.value.find((candidate) => candidate.command === command);
            return entry === undefined ? command : commandLabel(entry);
        });
    return { title: t(`settings.settingsKeybindings.shortcutClash`), tone: `warning`, rows: [{ label: t(`settings.settingsKeybindings.alsoOn`), value: others.join(`, `) }] };
};

// A chord this window never receives: the system answers it first, or (in a tab) the browser does. Said on the row, so a
// default that only works in the app, or a chord someone recorded that their browser keeps, reads as what it is.
const keeperOf = (chord: string | undefined): ReturnType<typeof chordKeeper> => (chord === undefined ? undefined : chordKeeper(chord, isMac, appWindow));
const keeperTip = (chord: string | undefined): Tip => ({
    title:
        keeperOf(chord) === `browser`
            ? t(`settings.settingsKeybindings.keptByBrowser`)
            : isMac
              ? t(`settings.settingsKeybindings.keptByMacos`)
              : t(`settings.settingsKeybindings.keptBySystem`),
    tone: `warning`,
    note: keeperOf(chord) === `browser` && installOffered.value ? t(`settings.settingsKeybindings.worksInApp`) : undefined,
});

// A Mac in a tab is the one window whose own chords (⌘W, ⌘⇧T, ⌘⇧]) the browser keeps; installed, Intentic gets them.
const appNote = computed(() => isMac && !appWindow && installOffered.value);
const appKeys = { close: formatChord(`Mod+W`, true), reopen: formatChord(`Mod+Shift+T`, true), next: formatChord(`Mod+Shift+]`, true) };

// Shared so the capture handler and stopRecording can each reference and clear the same listener.
let capture: ((event: KeyboardEvent) => void) | undefined;

const stopRecording = (): void => {
    recording.value = undefined;
    if (capture !== undefined) {
        window.removeEventListener(`keydown`, capture, true);
        capture = undefined;
    }
};

const onCapture = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === `Escape`) {
        stopRecording();
        return;
    }
    const chord = chordFromEvent(event, isMac);
    // A lone modifier / invalid keystroke: keep listening for the real chord.
    if (chord === undefined) {
        return;
    }
    const command = recording.value;
    if (command !== undefined) {
        setKeybinding(command, chord);
    }
    stopRecording();
};

const startRecording = (command: string): void => {
    // Swap targets cleanly if another row was already capturing.
    stopRecording();
    recording.value = command;
    capture = onCapture;
    // Capture phase so this handler beats the shell dispatcher's window listener and stopPropagation halts it.
    window.addEventListener(`keydown`, capture, true);
};

onUnmounted(stopRecording);
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup :label="t(`settings.section.keybindings`)">
            <template v-if="hasAnyOverride" #actions>
                <Button size="small" tier="boring" class="shrink-0" @click="resetKeymap()">
                    {{ t(`settings.settingsKeybindings.resetAll`) }}
                </Button>
            </template>
            <RowNote v-if="appNote" icon="info-circle">
                <span class="flex flex-wrap items-center justify-between gap-2">
                    <span>{{ t(`settings.settingsKeybindings.appWindowNote`, appKeys) }}</span>
                    <Button size="small" tier="boring" class="shrink-0" @click="void installApp()">{{ t(`settings.settingsKeybindings.installApp`) }}</Button>
                </span>
            </RowNote>

            <template #lead>
                <FilterBar v-model="query" :placeholder="t(`settings.settingsKeybindings.filterCommands`)" />
            </template>

            <!-- Compact tier: a long list of commands read by scanning. -->
            <Row v-for="row in rows" :key="row.command" :title="row.label" :description="foundById(row) ? row.command : undefined">
                <template #title>
                    <span class="flex items-center gap-2">
                        <span class="truncate"
                            ><span v-if="row.category" class="text-muted">{{ row.category }}: </span>{{ row.title }}</span
                        >
                        <span v-if="row.owner !== 'builtin'" class="shrink-0 rounded bg-overlay px-1 text-2xs font-normal text-subtle">{{
                            t(`settings.settingsKeybindings.ext`)
                        }}</span>
                    </span>
                </template>

                <!-- Chord is a fact (#meta, right-aligned); the buttons that change it are actions (#control), at a fixed width. -->
                <template #meta>
                    <span class="flex w-40 items-center justify-end gap-1.5">
                        <span v-if="recording === row.command" class="italic text-accent">{{
                            t(`settings.settingsKeybindings.pressKeysEsc`)
                        }}</span>
                        <template v-else>
                            <span
                                v-if="conflicting(row.chord)"
                                v-tooltip.top="conflictTip(row)"
                                class="text-warning"
                            >
                                <Icon name="exclamation-triangle" />
                            </span>
                            <span v-else-if="keeperOf(row.chord) !== undefined" v-tooltip.top="keeperTip(row.chord)" class="text-warning">
                                <Icon name="exclamation-triangle" />
                            </span>
                            <kbd
                                v-if="row.chord"
                                class="rounded border px-1.5 py-0.5 font-mono text-muted"
                                :class="conflicting(row.chord) ? toneRim(`warning`, `strong`, `bg-overlay`) : `border-line bg-overlay`"
                                >{{ formatChord(row.chord, isMac) }}</kbd
                            >
                            <span v-else>{{ t(`settings.settingsKeybindings.unbound`) }}</span>
                        </template>
                    </span>
                </template>

                <template #control>
                    <button
                        type="button"
                        :class="ui.iconButton()"
                        v-tooltip.top="recording === row.command ? t(`ui.action.cancel`) : t(`settings.settingsKeybindings.recordShortcut`)"
                        :aria-label="
                            recording === row.command
                                ? t(`settings.settingsKeybindings.cancelRecording`)
                                : t(`settings.settingsKeybindings.recordShortcut2`, { label: row.label })
                        "
                        @click="recording === row.command ? stopRecording() : startRecording(row.command)"
                    >
                        <Icon :name="recording === row.command ? 'times' : 'pencil'" />
                    </button>
                    <button
                        v-if="row.chord && recording !== row.command"
                        type="button"
                        :class="ui.iconButton()"
                        v-tooltip.top="t(`settings.settingsKeybindings.unbind`)"
                        :aria-label="t(`settings.settingsKeybindings.unbind2`, { label: row.label })"
                        @click="unbindKeybinding(row.command)"
                    >
                        <Icon name="trash" />
                    </button>
                    <button
                        v-if="row.overridden && recording !== row.command"
                        type="button"
                        :class="ui.iconButton()"
                        v-tooltip.top="t(`settings.settingsKeybindings.resetDefault`)"
                        :aria-label="t(`settings.settingsKeybindings.resetToDefault2`, { label: row.label })"
                        @click="resetKeybinding(row.command)"
                    >
                        <Icon name="undo" />
                    </button>
                </template>
            </Row>

            <RowNote v-if="rows.length === 0" variant="empty">{{ t(`settings.settingsKeybindings.noCommandsMatch`, { query }) }}</RowNote>
        </RowGroup>
        <!-- A Mac's Option is the shell's Meta only when chosen, as Terminal.app and iTerm offer it; elsewhere Alt already is. -->
        <RowGroup v-if="isMac" :label="t(`settings.settingsKeybindings.terminal`)">
            <Row as="label" icon="code" :title="t(`settings.settingsKeybindings.optionIsMeta`)">
                <template #hint>
                    <HintLanes
                        :title="t(`settings.settingsKeybindings.optionHint.title`)"
                        :lanes="[
                            {
                                steps: [
                                    { text: `⌥B`, mono: true },
                                    { icon: `arrow-left`, text: t(`settings.settingsKeybindings.optionHint.back`) },
                                ],
                            },
                            {
                                steps: [
                                    { text: `⌥F`, mono: true },
                                    { icon: `arrow-right`, text: t(`settings.settingsKeybindings.optionHint.forward`) },
                                ],
                            },
                            {
                                steps: [
                                    { text: `⌥.`, mono: true },
                                    { icon: `undo`, text: t(`settings.settingsKeybindings.optionHint.last`) },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control><ToggleSwitch v-model="optionIsMeta" /></template>
            </Row>
        </RowGroup>
    </div>
</template>
