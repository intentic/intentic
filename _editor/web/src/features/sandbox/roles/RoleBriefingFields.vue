<script setup lang="ts">
import {
    type TurnBriefingNote,
    type TurnBriefingNoteId,
    TURN_BRIEFING_FIXTURES,
    TURN_BRIEFING_NOTES,
} from "@intentic/sandbox-contract/schemas/roles";
import { DisclosureRow, Icon, type IconName, RowGroup, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

// What the sandbox says before the user does, as a role's own decision: one row that says how much of it this role gets,
// opening to a switch per note. The notes are named with the exact titles the chat's "Sent ahead of your message" fold
// shows, so switching one off means switching off the line you just read there; what a role loses with it is said for
// that note, once it is off. The draft is the parent's, mutated in place.

const t = useT();

const { omitted } = defineProps<{
    /** Note ids this role drops; everything not listed is sent. Mutated in place. */
    omitted: TurnBriefingNoteId[];
}>();

const sends = (id: TurnBriefingNoteId): boolean => !omitted.includes(id);
const setSends = (id: TurnBriefingNoteId, on: boolean): void => {
    const at = omitted.indexOf(id);
    if (on && at !== -1) {
        omitted.splice(at, 1);
        return;
    }
    if (!on && at === -1) {
        omitted.push(id);
    }
};

type NoteId = TurnBriefingNote[`id`];
const GLYPHS: Record<NoteId, IconName> = {
    map: `file-tree`,
    context: `folder`,
    skills: `book`,
    delegation: `subagents`,
    checks: `list-check`,
    dependencies: `box`,
    repoSync: `sync`,
    handoff: `history`,
};
// What the role does without, in a few words.
const WITHOUT: Record<NoteId, () => string> = {
    map: () => t(`sandbox.roleBriefingFields.without.map`),
    context: () => t(`sandbox.roleBriefingFields.without.context`),
    skills: () => t(`sandbox.roleBriefingFields.without.skills`),
    delegation: () => t(`sandbox.roleBriefingFields.without.delegation`),
    checks: () => t(`sandbox.roleBriefingFields.without.checks`),
    dependencies: () => t(`sandbox.roleBriefingFields.without.dependencies`),
    repoSync: () => t(`sandbox.roleBriefingFields.without.repoSync`),
    handoff: () => t(`sandbox.roleBriefingFields.without.handoff`),
};

const COUNT = TURN_BRIEFING_NOTES.length;
const off = computed(() => TURN_BRIEFING_NOTES.filter((note) => !sends(note.id)));
const title = computed(() =>
    off.value.length === 0
        ? t(`sandbox.roleBriefingFields.allSent`, { count: COUNT })
        : t(`sandbox.roleBriefingFields.someSent`, { sent: COUNT - off.value.length, count: COUNT }),
);
const missing = computed(() =>
    off.value.length === 0 ? undefined : t(`sandbox.roleBriefingFields.goesWithout`, { notes: off.value.map((note) => note.label).join(`, `) }),
);

const parts = computed(() => [
    { key: `start`, label: t(`sandbox.roleBriefingFields.atStart`), notes: TURN_BRIEFING_NOTES.filter((note) => note.rides === `start`) },
    { key: `event`, label: t(`sandbox.roleBriefingFields.whenItHappens`), notes: TURN_BRIEFING_NOTES.filter((note) => note.rides === `event`) },
]);

const open = ref(false);
// Folded, since it answers "is that the whole list?" and is nothing to act on.
const showFixtures = ref(false);
</script>

<template>
    <RowGroup :label="t(`sandbox.roleBriefingFields.sentEveryMessage`)">
        <DisclosureRow v-model:open="open" body="drawer" :title="title" :description="missing">
            <!-- One line a note, in the list's order, each keeping its place as it goes out: the shape says how much is left. -->
            <template #lead="{ mark }">
                <span
                    class="grid shrink-0 grid-flow-col grid-cols-2 grid-rows-4 gap-x-0.5 gap-y-1"
                    :style="{ width: `${mark}px` }"
                    aria-hidden="true"
                >
                    <span
                        v-for="note in TURN_BRIEFING_NOTES"
                        :key="note.id"
                        class="h-0.75 rounded-full transition-colors"
                        :class="sends(note.id) ? `bg-accent` : `bg-content/15`"
                    />
                </span>
            </template>
            <template #below>
                <div class="flex flex-col gap-4">
                    <div v-for="part in parts" :key="part.key" class="flex flex-col">
                        <span class="pb-1 text-xs text-subtle">{{ part.label }}</span>
                        <label
                            v-for="note in part.notes"
                            :key="note.id"
                            :data-note="note.id"
                            class="flex min-h-9 cursor-pointer items-center gap-3 py-1.5 max-md:min-h-11"
                        >
                            <Icon
                                :name="GLYPHS[note.id]"
                                class="shrink-0"
                                :class="sends(note.id) ? `text-muted` : `text-subtle`"
                                aria-hidden="true"
                            />
                            <span class="flex min-w-0 flex-1 flex-col">
                                <span class="text-sm" :class="sends(note.id) ? `text-content` : `text-muted`">{{ note.label }}</span>
                                <span v-if="!sends(note.id)" class="text-xs text-warning">{{ WITHOUT[note.id]() }}</span>
                            </span>
                            <ToggleSwitch
                                class="ui-switch-sm shrink-0"
                                :model-value="sends(note.id)"
                                @update:model-value="(on: boolean) => setSends(note.id, on)"
                            />
                        </label>
                    </div>

                    <div class="flex flex-col">
                        <button
                            type="button"
                            :class="ui.textButton({ tone: `quiet` })"
                            :aria-expanded="showFixtures"
                            @click="showFixtures = !showFixtures"
                        >
                            {{
                                t(
                                    `sandbox.roleBriefingFields.countMoreAlwaysSent`,
                                    { count: TURN_BRIEFING_FIXTURES.length },
                                    TURN_BRIEFING_FIXTURES.length,
                                )
                            }}
                            <Icon :name="showFixtures ? `chevron-up` : `chevron-down`" class="text-2xs" />
                        </button>
                        <!-- Where a switch would be, the lock that says there is none. -->
                        <ul v-if="showFixtures" class="flex flex-col">
                            <li v-for="fixture in TURN_BRIEFING_FIXTURES" :key="fixture" class="flex items-center gap-3 py-1 text-sm text-muted">
                                <span class="min-w-0 flex-1">{{ fixture }}</span>
                                <span class="flex w-8 shrink-0 justify-center"
                                    ><Icon name="lock" class="text-xs text-subtle" aria-hidden="true"
                                /></span>
                            </li>
                        </ul>
                    </div>
                </div>
            </template>
        </DisclosureRow>
    </RowGroup>
</template>
