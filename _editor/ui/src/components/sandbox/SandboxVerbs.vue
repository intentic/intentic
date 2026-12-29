<!-- Row controls for one sandbox: the power verb plus an overflow menu for the rest, shared by the web and desktop apps.
     `compact` folds the power verb into the menu too, for a list that acts on its rows by selecting them: the row keeps
     one quiet ⋯ instead of a word per line. -->
<script setup lang="ts">
import type { MenuItem } from "primevue/menuitem";
import Button from "../primitives/Button.vue";
import { computed, ref, shallowRef } from "vue";
import type { IconName } from "../../icons/iconSets.js";
import ContextMenu from "../overlays/ContextMenu.vue";
import { foldRows, menuGroups, quickRow } from "../overlays/menuModel.js";
import Icon from "../primitives/Icon.vue";
import { DESTRUCTIVE_VERB, menuVerbs, primaryVerb, type RollbackChoice, type SandboxMenuVerb, type SandboxVerb, VERB_LABEL } from "./sandboxVerbs.js";
import { useT } from "../../i18n/index.js";

const t = useT();

const {
    running,
    busy,
    disabled = false,
    logsOpen = false,
    compact = false,
    container = true,
    rollbackChoices = [],
    sleeps = false,
    extra = [],
    removable = true,
} = defineProps<{
    /** The sandbox's name, which a phone's sheet of these verbs heads itself with. */
    name?: string | undefined;
    /** The container's own state: it decides whether the row's button says Start or Stop. */
    running: boolean;
    /** Every verb behind the ⋯, the power verb first: for a list whose bulk verbs live in a bar above it. */
    compact?: boolean | undefined;
    // False for a row this machine holds only the files of: there is no container to power or reshape, so the menu is
    // the one act that applies to it.
    container?: boolean | undefined;
    /** The verb running on this row right now, which is the one that spins. */
    busy?: SandboxVerb | undefined;
    /** Something is running somewhere: every verb on every row waits, since they all drive one machine. */
    disabled?: boolean | undefined;
    /** Whether this row's log pane is showing, the only thing the toggle's label depends on. */
    logsOpen?: boolean | undefined;
    // The versions this machine kept, newest first, when it can go back to any of them: Roll back opens onto one row per
    // version. Fewer than two is the plain verb, since there is nothing to choose between.
    rollbackChoices?: readonly RollbackChoice[] | undefined;
    // Whether the machine can put this sandbox to sleep (stopped, and started again when somebody opens it): a running
    // row then offers Sleep beside Stop.
    sleeps?: boolean | undefined;
    // The caller's own verbs for what this machine does FOR the sandbox (its file sync, its port mirroring), as a group
    // of their own between the container's verbs and removal: one ⋯ per card, rather than buttons strewn along its lines.
    extra?: readonly SandboxMenuVerb[] | undefined;
    /** False where nothing on this row can be removed from here: the menu is then only `extra`. */
    removable?: boolean | undefined;
}>();

const emit = defineEmits<{ act: [verb: SandboxVerb]; rollbackTo: [choice: RollbackChoice] }>();

// A glyph per row, so the menu is read by shape rather than word-by-word; each icon matches the app's
// vocabulary for the same idea elsewhere.
const VERB_ICON: Record<SandboxVerb, IconName> = {
    start: `play`,
    stop: `stop`,
    sleep: `moon`,
    restart: `refresh`,
    update: `download`,
    rollback: `undo`,
    resources: `sliders-h`,
    logs: `terminal`,
    remove: `trash`,
};

const power = computed(() => primaryVerb(running));
const labelOf = (verb: SandboxVerb): string =>
    verb === `logs` ? (logsOpen ? t(`ui.sandboxSandboxVerbs.hideLogs`) : t(`ui.sandboxSandboxVerbs.logs`)) : VERB_LABEL[verb];

// What the ⋯ button shows while something runs: a menu verb has no button of its own to spin, so the
// control that opened it takes the spinner.
const menuBusy = computed(() => busy !== undefined && (compact || !container || busy !== power.value));
// Sleep says under its label what sets it apart from Stop, since the two look alike from here.
const item = (verb: SandboxVerb): MenuItem => {
    const row: MenuItem = { label: labelOf(verb), icon: VERB_ICON[verb], command: () => emit(`act`, verb) };
    if (verb === `sleep`) {
        row[`hint`] = t(`ui.sandboxSandboxVerbs.sleepHint`);
    }
    return row;
};

// Roll back as one row, which with versions to choose between opens onto each this machine kept, newest first: the newest
// is the plain rollback and the rest name their target.
const rollbackRows = (): MenuItem[] =>
    rollbackChoices.length < 2
        ? [item(`rollback`)]
        : foldRows(
              { label: VERB_LABEL.rollback, icon: VERB_ICON.rollback },
              rollbackChoices.map((choice, at) => ({
                  label: choice.version,
                  command: () => (choice.to === undefined ? emit(`act`, `rollback`) : emit(`rollbackTo`, choice)),
                  ...(at === 0 ? { hint: t(`ui.sandboxSandboxVerbs.versionBefore`) } : {}),
              })),
          );
// What is done to a sandbox day to day stands side by side on top; what changes what it is made of is rows under it.
const AT_HAND: ReadonlySet<SandboxVerb> = new Set([`start`, `stop`, `sleep`, `restart`, `logs`]);

const menu = ref<{ show: (event: Event) => void } | undefined>();
// The ⋯ that opened the menu, handed to a caller's row that opens something of its own there (a picker).
const trigger = shallowRef<HTMLElement | undefined>(undefined);
const openMenu = (event: Event): void => {
    trigger.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
    menu.value?.show(event);
};
const extraRow = (verb: SandboxMenuVerb): MenuItem => {
    const row: MenuItem = { label: verb.label, icon: verb.icon, command: () => verb.run(trigger.value) };
    if (verb.danger === true) {
        row[`danger`] = true;
    }
    if (verb.hint !== undefined) {
        row[`hint`] = verb.hint;
    }
    if (verb.disabled === true) {
        row.disabled = true;
    }
    return row;
};
const items = computed<MenuItem[]>(() => {
    const verbs = container ? [...(compact ? [power.value] : []), ...menuVerbs(running, sleeps)] : [];
    return menuGroups(
        quickRow(verbs.filter((verb) => AT_HAND.has(verb)).map(item)),
        verbs.filter((verb) => !AT_HAND.has(verb)).flatMap((verb) => (verb === `rollback` ? rollbackRows() : [item(verb)])),
        extra.map(extraRow),
        // The caller still asks its own confirmation; this only stops the row presenting removal as the seventh
        // item beside harmless ones.
        removable ? [{ label: VERB_LABEL[DESTRUCTIVE_VERB], icon: VERB_ICON[DESTRUCTIVE_VERB], danger: true, command: () => emit(`act`, DESTRUCTIVE_VERB) }] : [],
    );
});
</script>

<template>
    <span class="flex shrink-0 items-center gap-0.5">
        <Button
            v-if="!compact && container"
            size="small"
            tier="quiet"
            :label="VERB_LABEL[power]"
            :loading="busy === power"
            :disabled="disabled"
            @click="emit(`act`, power)"
        />
        <Button
            size="small"
            tier="quiet"
            :loading="menuBusy"
            :disabled="disabled"
            aria-haspopup="menu"
            :aria-label="t(`ui.action.moreActions`)"
            v-tooltip.top="t(`ui.action.moreActions`)"
            @click="openMenu"
        >
            <template #icon><Icon name="ellipsis" /></template>
        </Button>
        <ContextMenu ref="menu" :model="items" :header="name" :min-width="11" />
    </span>
</template>
