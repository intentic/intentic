<script lang="ts">
import { type Component, h } from "vue";
import { lazySection, useSectionWarmup } from "../../../workbench/hub/lazySection";
import SandboxAgentFallback from "./SandboxAgentFallback.vue";

// The tabs are this page's frame, the same whatever the settings say, so the hub imports this file as it is and the tabs
// are drawn for real while a category's code is on its way; each category is a chunk of its own (lazySection.ts), waited
// for under them with the outline its own first read draws. Module scope, as the hub's own sections are, so a category
// drawn once draws at once from then on.
const outlineOf = (section: AgentCategory): Component => () => h(SandboxAgentFallback, { section });
const FromAnswers = lazySection(`AgentFromAnswers`, () => import("../agent-settings/AgentFromAnswers.vue"), () => h(SandboxAgentFallback, { section: `simple` }));
const CATEGORIES = {
    jobs: lazySection(`AgentModels`, () => import("../agent-settings/models/AgentModels.vue"), outlineOf(`jobs`)),
    instructions: lazySection(`AgentInstructionsTab`, () => import("../agent-settings/AgentInstructionsTab.vue"), outlineOf(`instructions`)),
    tools: lazySection(`AgentToolsTab`, () => import("../agent-settings/AgentToolsTab.vue"), outlineOf(`tools`)),
    finishing: lazySection(`AgentFinishingTab`, () => import("../agent-settings/AgentFinishingTab.vue"), outlineOf(`finishing`)),
} satisfies Record<AgentCategory, Component>;

type AgentCategory = `jobs` | `instructions` | `tools` | `finishing`;
</script>

<script setup lang="ts">
import { Await, Notice, type NoticeModel, SegmentedControl, Stage } from "@intentic/ui";
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { modelsPath } from "../../../lib/routes/modelsPath";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";

// Agent tab: how the agent works in this sandbox. Each group reads and writes the same settings object via
// useSandboxSettings; only page-level state (which category, blocked/dropped notices) lives here. Categories are one
// axis, grouped by part of the agent rather than by subject and phase.
//
// What it runs on is not here: accounts, subscriptions, local models and endpoints are Sandbox ▸ Models, since they are
// what this box holds rather than how the agent behaves. Jobs, first, is the hinge between the two: which of those
// models does which job. Nor is what it may not do: the command judge, the privacy shield and how long records are kept
// are Privacy & safety's pages (Guardrails, Privacy shield, Retention), a Safety category here until 2026-10-16. This
// page is what the agent can do; those are what it may not, and what is kept about it.

const t = useT();

// SIMPLE IS WHAT THE THREE ANSWERS DECIDE (2026-12-19): finished work, a turn that breaks, an agent's questions by day
// and while its owner is away, each read off the answer that decides it (AgentFromAnswers.vue). Advanced is the page as it was, its
// categories and every group in them, behind the page's one switch beside its title (parts/sandbox/pageDetail.ts). A
// link naming a category (`?section=`) or a card in one (`#setting-…`) opens Advanced for that visit.
const detail = usePageDetail(`agent`, () => t(`shared.agent`), (id) => id !== `agent-from-answers`);

const SECTIONS = computed(
    () =>
        [
            { label: t(`sandbox.sandboxAgent.jobs`), value: `jobs` },
            { label: t(`sandbox.words.instructions`), value: `instructions` },
            { label: t(`sandbox.sandboxAgent.tools`), value: `tools` },
            { label: t(`sandbox.sandboxAgent.finishing`), value: `finishing` },
        ] as const,
);
type Section = (typeof SECTIONS.value)[number][`value`];
const DEFAULT: Section = `jobs`;
// The first category's address before it was named for what it holds; an older link still lands on it.
const aliasOf = (named: string): Section | undefined => (named === `models` ? `jobs` : undefined);

const route = useRoute();
const router = useRouter();

// Category lives in the query so external links land on the right one; the default writes no param.
const section = computed<Section>({
    get: () => {
        const named = String(route.query[`section`] ?? ``);
        return SECTIONS.value.find((entry) => entry.value === named)?.value ?? aliasOf(named) ?? DEFAULT;
    },
    // Pushed, not replaced, so Back returns to the prior category instead of leaving the page.
    set: (value) => void router.push({ query: { ...route.query, section: value === DEFAULT ? undefined : value } }),
});

// What is on the page: one of the categories, or what the answers decide.
const shown = computed(() => (detail.advanced.value ? section.value : `simple`));

watch(
    () => route.query[`section`],
    (named) => {
        if (typeof named === `string` && named !== ``) {
            detail.land();
        }
    },
    { immediate: true },
);

// The other categories, warmed at idle once the open one has drawn, so moving between tabs draws at once.
useSectionWarmup(() => SECTIONS.value.map((entry) => CATEGORIES[entry.value]));

// `?section=safety` was the command judge and the privacy shield, which are Privacy & safety's pages now; an older link
// lands on Guardrails, where the first of them, the judge, is.
watch(
    () => route.query[`section`],
    (named) => {
        if (named === `safety`) {
            void router.replace(here(page.sandboxSettings(`guardrails`)));
        }
    },
    { immediate: true },
);

// `?connect=<provider>` opened a provider's accounts here, back when they lived on this tab. They are Sandbox ▸ Models
// now, which reads the same request as `?provider=`, so the old link is forwarded there rather than broken.
watch(
    () => String(route.query[`connect`] ?? ``),
    (asked) => {
        if (asked !== ``) {
            void router.replace(modelsPath({ provider: asked }));
        }
    },
    { immediate: true },
);

const sandbox = useSandbox();
const { settings, loaded: settingsRead, dropped: settingsDropped } = useSandboxSettings();

// An offline sandbox is a fact about the world, so it's a warning, not a danger tone, said above the category's
// placeholder. A failed read is the category's own to say (the <Await> below), with a way to ask again; the first-load
// moment says nothing, so a notice doesn't flash in and shift the layout.
const settingsOffline = computed<NoticeModel | undefined>(() =>
    settings.value === undefined && settingsRead.value.state !== `failed` && !sandbox.reachable.value
        ? { tone: `warning`, title: t(`sandbox.sandboxAgent.sandboxOfflineSettingsCant`) }
        : undefined,
);
</script>

<template>
    <!-- `@container`: every category below thins against this pane, which the docked chat can leave a third of the window's width. -->
    <div class="@container flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="detail.level.value" page :label="t(`shared.agent`)" />
        </div>
        <!-- Tabs, as every page's parts are (Privacy & safety's, Activity's): as pills they read as one more setting beside the settings they open. -->
        <SegmentedControl
            v-if="detail.advanced.value"
            v-model="section"
            :options="SECTIONS"
            variant="underline"
            class="pointer-coarse:-mt-4"
            :aria-label="t(`sandbox.sandboxAgent.agentSettingsCategory`)"
        />

        <!-- Page-level so it sits above whichever category is showing. -->
        <Notice v-if="settingsOffline" :of="settingsOffline" />

        <!-- Daemon accepted the save but dropped a field; the control already reverted, so without this it looks like a rejected input. -->
        <Notice v-if="settingsDropped" tone="warning">{{ settingsDropped }}</Notice>

        <!-- Every category draws the sandbox's settings, never their defaults standing in for a read that has not
             answered (as Guardrails and Retention wait). Each category is remembered as itself and is a view of its own, so
             opening one waits again: under its own last look while the reads only it makes (instructions, memory, skills,
             repo checks) answer, rather than drawing an empty document and a "Reading…" line where they will be. -->
        <Stage :at="shown" by="section" view="flex flex-col gap-6 pointer-coarse:gap-4">
            <Await :of="settingsRead" :imprint="`sandbox.agent.${shown}`">
                <template #fallback><SandboxAgentFallback :section="shown" /></template>
                <template #failed="{ error, retry }">
                    <Notice
                        :of="{
                            tone: `danger`,
                            title: t(`sandbox.sandboxAgent.couldntReadSandboxsSettings`),
                            detail: error,
                            action: retry === undefined ? undefined : { label: t(`ui.action.tryAgain`), run: retry },
                        }"
                    />
                </template>

                <!-- Each category's order is its own file's (agent-settings/Agent*Tab.vue, AgentModels.vue). -->
                <component :is="detail.advanced.value ? CATEGORIES[section] : FromAnswers" />
            </Await>
        </Stage>
    </div>
</template>
