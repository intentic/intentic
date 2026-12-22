<script setup lang="ts">
import { Button, formatElapsed, Icon, timeAgo } from "@intentic/ui";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { childLook } from "../../../../models/fleet/board/childLook";
import ChildWait from "../../../../parts/fleet/ChildWait.vue";
import RunFacts from "../../../../parts/fleet/RunFacts.vue";
import { inProcess, startingChild, type TrayChild } from "../../../../models/fleet/board/childFold";
import { subagentLive } from "../../../../models/fleet/subagentRoster";
import { useAudience } from "../../../../app/useAudience";
import { useDriveRefusal } from "../../session/driveRefusal";

// WHERE THE COMPOSER STANDS WHEN THE CHAT IS A SUBAGENT'S. A subagent is its parent's to direct: the parent wrote its
// ask, reads its report, and decides what it does next, so a box to type into here would invite words the parent never
// hears. The bar takes the box's place rather than leaving a hole, since a composer that vanishes reads as the app
// breaking, and says in four places, each with a job of its own, what the composer would have:
//   whose it is: the parent, as the way back, a breadcrumb above the rest;
//   which it is and how it stands: its title, with its standing and clock in one pill at the end (childLook, the same
//   glyph and clock its row in the parent's tray wears);
//   what it is: the model, tier and account it runs on (RunFacts; its kind is only the title's hover), where the composer's picker would name them;
//   what the reader can do: one short line on why there is no box, and the presses there are instead.
//
// A spawned subagent is a conversation of its own, so the reader may still speak to it directly ("Write to it") and stop
// it while it works. Once stopped short (the reader's Stop, most often) it offers Continue in Stop's place, since the
// strip a chat shows for that is the composer's and gives way here with it: without it, the one way back was "Write to
// it" and the strip behind it. One its parent's runtime ran in-process has no conversation to send to: its press is the
// parent's. Nor has a spawned one whose first turn has not begun (childFold.startingChild): its line says what it
// starts on, drawn (ChildWait), and its clock how long it has waited, so a press on its dashed row answers why it sits there.

const props = defineProps<{
    // The subagent: a conversation the parent spawned, or the roster's record of one its runtime ran in-process.
    child: TrayChild;
    // The parent's title, and the provider it runs on: a subagent is named by its provider only when that differs.
    parentTitle: string;
    provider: AgentProvider;
    // The parent's account: what an in-process subagent spends. A spawned one names its own.
    account?: string;
    // Offer the press that stops it: a spawned one whose turn is running.
    stoppable?: boolean;
    // Offer the press that carries on a turn that stopped short: a spawned one whose pick-up a press would get through.
    continuable?: boolean;
}>();
const emit = defineEmits<{ back: []; stop: []; write: []; continue: [] }>();

const t = useT();
// A reader who cannot run agents follows along: the press that writes to it is not theirs to make.
const readOnly = useDriveRefusal();

const look = computed(() => childLook(props.child, props.provider, props.account));
// Spawned, and still waiting for its first turn: its clock counts the wait.
const waiting = computed(() => startingChild(props.child) && subagentLive(props.child));
const now = useNow(() => look.value.working || waiting.value);
const { maker } = useAudience();
const runner = computed(() => (maker.value ? undefined : look.value.runner));
const spawned = computed(() => !inProcess(props.child));
const starting = computed(() => startingChild(props.child));
const waitsOn = computed(() => (startingChild(props.child) ? props.child.waits : undefined));
// The clock the pill carries: how long it has worked or waited to start, else when it settled.
const clock = computed(() =>
    (look.value.working || waiting.value) && look.value.since !== undefined && look.value.since > 0
        ? formatElapsed((now.value - look.value.since) / 1000)
        : look.value.at > 0
          ? timeAgo(look.value.at, { days: true })
          : undefined,
);
</script>

<template>
    <div role="group" :aria-label="t(`shared.subagent`)" class="flex flex-col rounded-2xl border border-line bg-overlay shadow-lg">
        <div class="flex min-w-0 flex-col gap-1 px-3 pt-2 pb-2.5">
            <!-- Whose it is, first and smallest: the breadcrumb a reader follows out of the subagent they stepped into. -->
            <button
                type="button"
                class="ui-row-select -ml-1.5 flex max-w-full min-w-0 items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-2xs text-muted hover:text-content max-md:min-h-9"
                :aria-label="t(`chat.chatSubagentBar.backTo`, { title: props.parentTitle })"
                @click="emit(`back`)"
            >
                <Icon name="arrow-left" class="shrink-0 text-2xs" />
                <span class="truncate">{{ props.parentTitle }}</span>
            </button>
            <!-- Which it is, and how it stands: the title leads, its standing's glyph and its clock close the line, with no box,
                 as a conversation's header says its status. -->
            <div class="flex min-w-0 items-center gap-2">
                <span class="min-w-0 flex-1 truncate text-sm font-medium text-content" v-tooltip.top="look.titleHint">{{ look.title }}</span>
                <span
                    class="flex shrink-0 items-baseline gap-1 text-2xs tabular-nums"
                    :class="look.working ? 'font-medium text-link' : 'text-subtle'"
                    v-tooltip.top="look.working ? look.doing : undefined"
                >
                    <Icon
                        :name="look.glyph.icon"
                        :spin="look.glyph.spin"
                        role="img"
                        :aria-label="look.glyph.label"
                        class="shrink-0 text-2xs"
                        :class="look.working ? '' : look.glyph.class"
                    />
                    <span>{{ clock ?? look.glyph.label }}</span>
                </span>
            </div>
            <!-- What it runs on and who pays, drawn as the composer draws them, where its picker would name them. -->
            <div v-if="look.run !== undefined || runner !== undefined" class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                <RunFacts v-if="look.run !== undefined" :run="look.run" bar />
                <!-- Where it runs, when that is another machine: the board card's own fact. -->
                <span
                    v-if="runner !== undefined"
                    class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle"
                    v-tooltip.top="{ title: t(`agents.agentCard.runner`), rows: [{ label: t(`agents.agentCard.machine`), value: runner }] }"
                >
                    <Icon name="desktop" class="shrink-0 text-2xs" />
                    <span class="truncate">{{ runner }}</span>
                </span>
            </div>
        </div>
        <!-- What the reader can do instead of typing: why there is no box, and the presses there are. -->
        <!-- A child still waiting has no press here, only its line: its own right edge, and the height a button gave the rest. -->
        <div class="flex min-w-0 items-center gap-2 border-t border-line pl-3" :class="starting ? `min-h-10 py-2 pr-3` : `py-1.5 pr-1.5`">
            <ChildWait v-if="waitsOn !== undefined" :wait="waitsOn" :provider="look.run?.provider ?? provider" />
            <p v-else class="min-w-0 flex-1 text-2xs text-subtle">
                {{
                    starting
                        ? look.hint
                        : !spawned
                          ? t(`chat.chatSubagentBar.inProcessNote`)
                          : continuable
                            ? t(`chat.chatSubagentBar.stoppedNote`)
                            : t(`chat.chatSubagentBar.spawnedNote`)
                }}
            </p>
            <Button v-if="!spawned && !starting" size="small" thumb tier="quiet" class="shrink-0" @click="emit(`back`)">
                <Icon name="arrow-left" class="text-2xs" />{{ t(`chat.chatSubagentBar.writeParent`) }}
            </Button>
            <Button v-if="spawned && !readOnly" size="small" thumb tier="quiet" class="shrink-0" @click="emit(`write`)">
                <Icon name="pencil" class="text-2xs" />{{ t(`chat.chatSubagentBar.write`) }}
            </Button>
            <Button v-if="continuable && !stoppable" size="small" thumb tier="boring" class="shrink-0" @click="emit(`continue`)">
                <Icon name="play" class="text-2xs" />{{ t(`chat.chatSubagentBar.continue`) }}
            </Button>
            <Button v-if="stoppable" size="small" thumb tier="boring" class="shrink-0" @click="emit(`stop`)">
                <Icon name="stop" class="text-2xs" />{{ t(`ui.action.stop`) }}
            </Button>
        </div>
    </div>
</template>
