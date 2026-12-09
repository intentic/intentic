<script setup lang="ts">
import { Icon, InfoHint, tonePlate } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside "Documents": what the three documents are, drawn. The sandbox's settings (where data goes, its
// protections, how long records are kept) pour into a miniature page of the record at the moment of download: what the
// settings answer as lines of ink, what only the office can answer as the yellow ✎ blanks the drafts leave
// (compliance-text.ts `blank`, highlighted in the Word file by docx.ts), never a guess. One sample page, said so.

const t = useT();

const SOURCES = computed(
    () =>
        [
            { key: `places`, icon: `globe`, label: t(`sandbox.dataProtection.step.places`) },
            { key: `protections`, icon: `shield`, label: t(`sandbox.dataProtection.step.protections`) },
            { key: `retention`, icon: `history`, label: t(`sandbox.sandboxNav.retention`) },
        ] as const,
);

// The page's lines, in the record's order: filled from the settings (a bar of ink, its width a sketch) or left blank.
const LINES = computed(() => [
    { key: `controller`, label: t(`sandbox.dataProtection.explainer.documents.controller`), blank: true },
    { key: `legalBasis`, label: t(`sandbox.dataProtection.explainer.documents.legalBasis`), blank: true },
    { key: `recipients`, label: t(`sandbox.dataProtection.explainer.documents.recipients`), ink: `w-4/5` },
    { key: `transfers`, label: t(`sandbox.dataProtection.explainer.documents.transfers`), ink: `w-1/2` },
    { key: `deletion`, label: t(`sandbox.dataProtection.explainer.documents.deletion`), ink: `w-2/3` },
]);

const INK = `h-1.5 rounded-full bg-muted/60`;
// The office's blank: the Word file's yellow highlight, painted as the tone's plate so it reads in either look, its
// mark knocked out of it.
const BLANK = tonePlate(`warning`, `flex h-3 items-center rounded-sm px-1 text-[0.5625rem] leading-none`);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.dataProtection.step.documents`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.dataProtection.explainer.documents.title`) }}</p>

            <figure :class="FIGURE">
                <div class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)] items-center gap-2">
                    <!-- What the draft is read from: this sandbox's settings, under the step names the page uses. -->
                    <div class="flex min-w-0 flex-col gap-1">
                        <span v-for="source in SOURCES" :key="source.key" :class="BOX" class="max-w-full">
                            <Icon :name="source.icon" class="shrink-0 text-subtle" /><span class="truncate">{{ source.label }}</span>
                        </span>
                    </div>
                    <!-- The moment it is read: the download. -->
                    <div class="flex flex-col items-center gap-0.5 text-subtle">
                        <Icon name="download" class="text-xs" />
                        <span class="flex items-center"><span class="h-px w-3 bg-line-strong" /><Icon name="arrow-right" :class="ARROW" /></span>
                    </div>
                    <!-- One page of the record, dog-eared, its article in the corner and a draft's stamp. -->
                    <div class="relative flex min-w-0 flex-col gap-1.5 rounded-sm border border-line bg-card p-2 shadow-sm">
                        <span
                            class="absolute -right-px -top-px size-2.5 rounded-bl-sm border-b border-l border-line bg-line-subtle"
                            aria-hidden="true"
                        />
                        <span class="flex items-center gap-1.5 pe-2 text-[0.625rem] leading-none">
                            <Icon name="file" class="shrink-0 text-subtle" />
                            <span class="truncate font-medium text-content">{{ t(`sandbox.dataProtection.document.ropaRef`) }}</span>
                        </span>
                        <!-- Stamped across its foot, as a draft is. -->
                        <span
                            class="absolute bottom-1.5 end-1.5 -rotate-6 rounded-sm border border-dashed border-line-strong bg-card/85 px-1 py-px text-[0.625rem] leading-none text-muted"
                            >{{ t(`sandbox.dataProtection.explainer.documents.draft`) }}</span
                        >
                        <span class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1">
                            <template v-for="line in LINES" :key="line.key">
                                <span class="text-[0.5625rem] leading-none text-subtle">{{ line.label }}</span>
                                <span v-if="line.blank" :class="BLANK" class="w-full">✎</span>
                                <span v-else :class="[INK, line.ink]" />
                            </template>
                        </span>
                    </div>
                </div>
                <!-- The page's two inks, named. -->
                <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted">
                    <span class="flex items-center gap-1.5"
                        ><span :class="INK" class="w-4 shrink-0" />{{ t(`sandbox.dataProtection.explainer.documents.fromSettings`) }}</span
                    >
                    <span class="flex items-center gap-1.5"
                        ><span :class="BLANK" class="w-4 shrink-0 justify-center px-0">✎</span
                        >{{ t(`sandbox.dataProtection.explainer.documents.office`) }}</span
                    >
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.dataProtection.explainer.documents.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
