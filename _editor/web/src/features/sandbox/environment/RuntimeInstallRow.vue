<script setup lang="ts">
import type { EnvironmentRecurring } from "@intentic/sandbox-contract/schemas/environment";
import { BrandMark, Button, Code, timeAgo } from "@intentic/ui";
import { computed, ref } from "vue";
import { useTier } from "../../../client/sandbox/useTier";
import { startAgent } from "../../../models/fleet/agentActions";
import { runtimeInstallVisual } from "./environmentVisual";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import RuntimeInstallAdvice from "./RuntimeInstallAdvice.vue";

// One runtime install: its headline with the verbs that answer it, the daemon's advice under it so deciding takes no
// opening, and behind the chevron the evidence (who installed it, how, and what a press would add). Drawn alone in the
// list or as one member of a batch (RuntimeInstallBatch.vue), the same either way.

const t = useT();

// `quiet` drops the advice line, for a batch member whose batch already says the same advice once above it.
const { entry, canOperate, busy, quiet = false } = defineProps<{
    entry: EnvironmentRecurring;
    canOperate: boolean;
    busy: boolean;
    quiet?: boolean;
}>();

const advice = computed(() => (quiet ? undefined : entry.advice));

const emit = defineEmits<{ decide: [decision: `adopt` | `dismiss` | `restore`] }>();

const open = ref(false);

// Dismissing also closes the row, so revealing the fold later opens on headlines, not whatever was expanded.
const decide = (decision: `adopt` | `dismiss` | `restore`): void => {
    if (decision === `dismiss`) {
        open.value = false;
    }
    emit(`decide`, decision);
};

// Counts sessions, not install attempts: a session that retried an install several times still needed the tool once.
const sessionsLabel = computed(() => t(`sandbox.runtimeInstalls.sessions`, { count: entry.sessions }, entry.sessions));

// `live` isn't a badge: almost every row is currently present, so a badge for it would be a tick on every line.
const STATES = {
    drafted: { icon: `sparkles`, label: () => t(`sandbox.runtimeInstalls.proposed`), tone: `text-link` },
    declined: { icon: `eye-slash`, label: () => t(`sandbox.runtimeInstalls.dismissed`), tone: `text-subtle` },
} as const;
const state = computed(() => (entry.declined === true ? STATES.declined : entry.drafted === true ? STATES.drafted : undefined));

// The verbs a row answers with, on its headline: a step to add where one follows from the package name, an agent where
// it takes judgement (for whoever may start one), and the way out (or back) for each.
const canAdd = computed(() => canOperate && entry.step !== undefined && entry.drafted !== true && entry.declined !== true);
const { canDrive } = useTier();
const asksAgent = computed(() => canDrive.value && entry.step === undefined && entry.declined !== true);

// Explains per ecosystem, not with one shrug: the reason a step can't be templated differs each time, and the reader
// needs it to judge the agent's answer.
const noStep = (): string => {
    switch (entry.kind) {
        case `pip`:
            return t(`sandbox.runtimeInstalls.noStepPip`);
        case `pipx`:
            return t(`sandbox.runtimeInstalls.noStepPipx`);
        case `gem`:
            return t(`sandbox.runtimeInstalls.noStepGem`);
        case `go`:
            return t(`sandbox.runtimeInstalls.noStepGo`);
        case `other`:
            return t(`sandbox.runtimeInstalls.noStepOther`);
        default:
            return t(`sandbox.runtimeInstalls.noStepDefault`);
    }
};

// Only what the headline, the advice and the evidence don't already say: an answer already given, why no step follows,
// or that the container lacks the tool now, which reads as "it went somewhere else" beside the commands that installed
// it (unless the advice already said a rebuild cleared it).
const explanation = computed((): string | undefined => {
    if (entry.declined === true) {
        return t(`sandbox.runtimeInstalls.explainDismissed`);
    }
    if (entry.drafted === true) {
        return t(`sandbox.runtimeInstalls.explainDrafted`);
    }
    const saysGone = entry.advice?.reason === `gone` || entry.advice?.reason === `unused`;
    const said = [entry.live || saysGone ? undefined : t(`sandbox.runtimeInstalls.notPresent`), entry.step === undefined ? noStep() : undefined].filter(
        (part) => part !== undefined,
    );
    return said.length > 0 ? said.join(` `) : undefined;
});

// Carries what the turn can't recover itself (tool, ecosystem, repeat count, the commands) and names the target file, so
// two agents converge on one draft. Doesn't presume an image step: the tool may belong elsewhere.
// The brief is the agent's prompt, so it stays English whatever the reader's language.
const brief = (): string =>
    `This sandbox has installed \`${entry.tool}\` (${entry.kind}) at runtime in ${entry.sessions === 1 ? `1 session` : `${entry.sessions} sessions`}, so it is lost on every container rebuild. ${
        entry.commands !== undefined && entry.commands.length > 0 ? `The sessions ran: ${entry.commands.map((command) => `\`${command}\``).join(`; `)}. ` : ``
    }Work out where it actually belongs. If it belongs in the sandbox image, load the \`environment\` skill and write the overlay step as ` +
    `\`.intentic/config/environment.d/${entry.tool.replace(/[^a-zA-Z0-9._-]+/g, `-`)}.Dockerfile\` for me to approve. ` +
    `If it belongs to a project instead — a virtualenv, a devDependency, a package script — set it up there and tell me that is what you did.`;
</script>

<template>
    <div data-runtime-install :class="entry.declined === true ? `opacity-70` : undefined">
        <!-- Wraps on a narrow card: the verbs drop under the name rather than squeezing it to an ellipsis. -->
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1.5" :class="advice === undefined ? `pb-1.5` : undefined">
            <button
                type="button"
                :aria-expanded="open"
                class="group flex min-w-40 flex-1 items-center gap-2.5 rounded-sm py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary-500"
                @click="open = !open"
            >
                <BrandMark
                    plain
                    :size="18"
                    :name="entry.tool"
                    :logo="runtimeInstallVisual(entry.tool, entry.kind).logo"
                    :icon="runtimeInstallVisual(entry.tool, entry.kind).icon"
                    :idle="entry.declined === true"
                />
                <!-- Two lines, as a row's title over its description: the name keeps the width, the mono facts sit under it,
                     and neither squeezes the other to an ellipsis beside the verbs. -->
                <span class="flex min-w-0 flex-col">
                    <span class="flex min-w-0 items-center gap-2">
                        <span v-tooltip.bottom.overflow="entry.tool" class="min-w-0 truncate text-sm font-medium text-content">{{ entry.tool }}</span>
                        <span v-if="state !== undefined" :class="state.tone" class="inline-flex shrink-0 items-center gap-1 text-2xs font-medium">
                            <Icon :name="state.icon" />{{ state.label() }}
                        </span>
                    </span>
                    <span class="truncate font-mono text-2xs tabular-nums text-subtle">
                        {{ entry.kind }} · {{ sessionsLabel }} · {{ timeAgo(entry.lastAt, { days: true }) }}
                    </span>
                </span>
                <!-- Rotation, not an icon swap, as a disclosure row's mark turns. -->
                <Icon name="chevron-right" class="shrink-0 text-xs text-subtle transition group-hover:text-muted" :class="open ? `rotate-90` : ``" aria-hidden="true" />
            </button>
            <!-- Repeated down every row, so the way out is quiet; adding is the one filled press, as on the mock-up the owner
                 chose and as the tier rule asks of a plus. -->
            <div class="ml-auto flex shrink-0 items-center gap-1">
                <Button v-if="canAdd" size="small" tier="boring" :label="t(`sandbox.runtimeInstalls.addToImage`)" :disabled="busy" @click="decide(`adopt`)">
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <StartAgentButton v-if="asksAgent" compact tier="quiet" :label="t(`sandbox.runtimeInstalls.askAgent`)" @run="(run) => startAgent(brief(), undefined, run)" />
                <Button
                    v-if="canOperate"
                    size="small"
                    tier="quiet"
                    :label="entry.declined === true ? t(`ui.action.undo`) : t(`ui.action.dismiss`)"
                    :disabled="busy"
                    @click="decide(entry.declined === true ? `restore` : `dismiss`)"
                />
            </div>
        </div>
        <!-- Under the headline, not behind the chevron: the advice is what the reader decides by. -->
        <RuntimeInstallAdvice v-if="advice !== undefined" :advice="advice" :sessions="entry.sessions" :last-at="entry.lastAt" class="pb-2 pl-7" />

        <!-- The evidence, indented to the name: who installed it and how, then what a press would add. -->
        <div v-if="open" class="flex flex-col gap-3 pb-3 pl-7">
            <p v-if="explanation !== undefined" class="text-xs leading-relaxed text-muted">{{ explanation }}</p>
            <dl v-if="entry.sessionIds?.length || entry.commands?.length" class="flex flex-col gap-1.5 text-2xs">
                <div v-if="entry.sessionIds?.length" class="flex gap-3">
                    <dt class="w-20 shrink-0 text-subtle">{{ t(`sandbox.runtimeInstalls.installedBy`) }}</dt>
                    <!-- Each session by what it was about, as the board names it; its handle where it has no title. -->
                    <dd class="flex min-w-0 flex-col gap-0.5">
                        <RouterLink
                            v-for="session in entry.sessionIds"
                            :key="session"
                            v-tooltip.top="entry.sessionTitles?.[session] === undefined ? undefined : session"
                            :to="here(page.agent(session))"
                            class="max-w-full truncate text-link hover:underline"
                            :class="entry.sessionTitles?.[session] === undefined ? `font-mono` : undefined"
                        >
                            {{ entry.sessionTitles?.[session] ?? session }}
                        </RouterLink>
                    </dd>
                </div>
                <div v-if="entry.commands?.length" class="flex gap-3">
                    <dt class="w-20 shrink-0 text-subtle">{{ t(`sandbox.runtimeInstalls.commands`) }}</dt>
                    <!-- Wrapped whole, not truncated: a `--prefix` at the end of a line is often the whole story. -->
                    <dd class="flex min-w-0 flex-col gap-1 font-mono text-muted">
                        <code v-for="command in entry.commands" :key="command" class="whitespace-pre-wrap break-words">{{ command }}</code>
                    </dd>
                </div>
            </dl>
            <!-- Show the exact install step so the action is inspectable. -->
            <Code
                v-if="entry.step !== undefined && entry.declined !== true"
                :code="entry.step"
                lang="docker"
                :label="entry.drafted === true ? t(`sandbox.runtimeInstalls.whatAddsToProposal`) : t(`sandbox.runtimeInstalls.whatWouldAdd`)"
                :clamp-lines="10"
            />
        </div>
    </div>
</template>
