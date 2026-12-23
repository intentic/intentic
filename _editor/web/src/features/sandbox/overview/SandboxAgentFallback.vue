<!-- One Agent category before the sandbox's settings have answered, the first time it is opened: its sections under their real headings. -->
<script setup lang="ts">
import { Button, Icon, Row, RowGroup, SearchBar, Section, SkeletonRows, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ShelfSkeleton from "../agent-settings/skills/ShelfSkeleton.vue";

// SandboxAgent's <Await> draws this until a category has been seen once; afterwards its remembered look stands instead.
// Each category promises its first screen: the groups' titles and fixed buttons drawn for real (disabled, as
// nothing can be done before the settings are read), and only what the settings decide as bars. Every row in these
// groups is titled, described and ends in a control.

// `simple`: the page's Simple side, the four rows the answers decide (AgentFromAnswers.vue).
const { section } = defineProps<{ section: `jobs` | `instructions` | `tools` | `finishing` | `simple` }>();

const t = useT();

// The jobs a fresh sandbox has on no setup, and its three setups' cards: two models and a few jobs each.
const UNASSIGNED_CHIPS = [`w-28`, `w-24`, `w-24`, `w-32`, `w-28`, `w-24`, `w-32`, `w-36`, `w-28`, `w-28`];
const SETUP_JOBS = [`w-32`, `w-28`, `w-36`];
const PIN_NAMES = [`w-36`, `w-32`];
// A fresh sandbox's three suggested setups.
const SETUP_NAMES = [`w-10`, `w-16`, `w-12`];
</script>

<template>
    <!-- The category's own column (SandboxAgent's gap-6), so the wait is one region a reader is told about. -->
    <div role="status" aria-busy="true" :aria-label="t(`ui.status.loading`)" class="flex flex-col gap-6">
        <RowGroup v-if="section === `simple`" :label="t(`sandbox.agentFromAnswers.group`)"><SkeletonRows :rows="4" description control /></RowGroup>
        <div v-else-if="section === `jobs`" class="flex flex-col gap-4">
            <Section :label="t(`sandbox.agentModels.notAssigned`)" :heading="2">
                <template #actions>
                    <Button size="small" tier="boring" :label="t(`sandbox.agentModels.placeSuggested`)" disabled>
                        <template #icon><Icon name="sparkles" /></template>
                    </Button>
                </template>
                <div class="-mx-2 flex min-h-10 flex-wrap items-center gap-1.5 p-2" aria-hidden="true">
                    <span v-for="(width, index) in UNASSIGNED_CHIPS" :key="index" class="skeleton block h-6.5 rounded-full" :class="width" />
                </div>
            </Section>
            <Section :label="t(`sandbox.agentModels.setups`)" :heading="2">
                <template #actions>
                    <Button size="small" tier="quiet" :label="t(`sandbox.agentModels.modelsLink`)" disabled>
                        <template #icon><Icon name="arrow-up-right" /></template>
                    </Button>
                    <Button size="small" tier="boring" :label="t(`sandbox.agentModels.newSetup`)" disabled>
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>
                <!-- SetupCard's frame: its name and its Add model, its models in order as plain rows (ModelPinList, bare),
                     then the jobs it runs as chips on the card. -->
                <div class="flex flex-col gap-3" aria-hidden="true">
                    <section v-for="(width, card) in SETUP_NAMES" :key="card" class="flex flex-col gap-3 rounded-xl bg-card px-4 py-3 shadow-sm">
                        <header class="flex min-h-8 items-center gap-2">
                            <span class="flex h-[1lh] items-center text-sm"><span class="skeleton block h-3" :class="width" /></span>
                            <span class="ml-auto"><Button size="small" tier="boring" :label="t(`sandbox.agentModels.addModel`)" disabled><template #icon><Icon name="plus" /></template></Button></span>
                        </header>
                        <ol class="flex flex-col gap-0.5">
                            <li v-for="(width, pin) in PIN_NAMES" :key="pin" class="-mx-2 flex items-center gap-2 rounded-md px-2 py-1 text-xs">
                                <span class="w-3 shrink-0 text-2xs tabular-nums text-subtle">{{ pin + 1 }}</span>
                                <span class="skeleton block size-3 shrink-0 rounded-sm" />
                                <span class="flex h-[1lh] min-w-0 flex-1 items-center"><span class="skeleton block h-2.5" :class="width" /></span>
                                <span class="skeleton block h-2 w-16 shrink-0" />
                                <!-- The row's own two presses, the same on every row: up the order, and out of it. -->
                                <span :class="ui.iconButton({ size: `xs`, tone: `subtle` })"><Icon name="chevron-up" class="text-2xs" /></span>
                                <span class="shrink-0 rounded p-1 text-subtle"><Icon name="times" class="text-2xs" /></span>
                            </li>
                        </ol>
                        <div class="-mx-2 flex min-h-10 flex-wrap items-center gap-1.5 p-2">
                            <span v-for="(width, index) in SETUP_JOBS" :key="index" class="skeleton block h-6.5 rounded-full" :class="width" />
                        </div>
                    </section>
                </div>
            </Section>
        </div>

        <template v-else-if="section === `instructions`">
            <RowGroup :label="t(`sandbox.words.instructions`)"><SkeletonRows :rows="1" description control /></RowGroup>
            <Section :label="t(`sandbox.agentSkills.skills`)">
                <template #actions>
                    <!-- The filter shows from eight skills, which the built-in ones and a connection or two already make. -->
                    <SearchBar
                        model-value=""
                        variant="field"
                        :placeholder="t(`sandbox.agentSkills.nameTriggerOrigin`)"
                        :aria-label="t(`sandbox.agentSkills.filterSkills`)"
                        class="w-56 max-w-full"
                        disabled
                    />
                    <Button size="small" tier="boring" :label="t(`sandbox.words.writeSkill`)" disabled>
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>
                <ShelfSkeleton :shelves="[3, 1, 4, 2]" />
            </Section>
            <Section :label="t(`sandbox.agentMemory.memory`)">
                <template #actions>
                    <Button size="small" tier="quiet" :label="t(`sandbox.agentMemory.import`)" disabled>
                        <template #icon><Icon name="download" /></template>
                    </Button>
                </template>
                <ShelfSkeleton :shelves="[1, 2]" />
            </Section>
        </template>

        <template v-else-if="section === `tools`">
            <RowGroup :label="t(`sandbox.agentChatPages.group`)"><SkeletonRows :rows="1" description control /></RowGroup>
            <RowGroup :label="t(`sandbox.agentVoice.group`)">
                <SkeletonRows :rows="4" description control />
                <!-- The language and its voice, too wide for the row's end: on a line of their own. -->
                <Row
                    icon="globe"
                    :title="t(`sandbox.agentVoice.voiceFor`)"
                    :description="t(`sandbox.agentVoice.voiceForNote`)"
                    wide-control
                    indent
                    aria-hidden="true"
                >
                    <template #control>
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="skeleton block h-6.5 w-36 rounded-md" /><span class="skeleton block h-6.5 w-60 rounded-md" /><span
                                class="skeleton block h-2.5 w-10"
                            />
                        </div>
                    </template>
                </Row>
            </RowGroup>
            <RowGroup :label="t(`sandbox.agentVoice.providerGroup`)"><SkeletonRows :rows="1" description control /></RowGroup>
            <RowGroup :label="t(`sandbox.agentDocumentSearch.group`)"><SkeletonRows :rows="1" description control /></RowGroup>
            <RowGroup :label="t(`sandbox.agentCodeSearch.codeSearch`)"><SkeletonRows :rows="1" description control /></RowGroup>
            <RowGroup :label="t(`sandbox.agentCommandOutput.commandOutput`)"><SkeletonRows :rows="1" description control /></RowGroup>
        </template>

        <template v-else>
            <RowGroup :label="t(`sandbox.agentFinishedWork.finishedWork`)"><SkeletonRows :rows="5" description control /></RowGroup>
            <RowGroup :label="t(`sandbox.agentCommitAuthor.group`)"><SkeletonRows :rows="2" description control /></RowGroup>
        </template>
    </div>
</template>
