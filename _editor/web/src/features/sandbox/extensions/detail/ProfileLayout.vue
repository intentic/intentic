<script setup lang="ts">
import { BrandMark, Card, toneInk, ui } from "@intentic/ui";

// One extension's page, installed or listed, opened where the list it was picked from stood. It reads as a profile: the
// way back, then one card, and in it one text column: who it is, what waits on the reader (a release on offer, an
// install's yes), and the few facts a reader opens the page with, every line starting under the name so nothing but the
// mark stands left of it. A fact wears no icon and no box, and one that is as it should be (it is on, it fits this app)
// is not said: the switch and the badge already are. What is wrong runs the full width under the card. Below, two
// columns: what the reader changes on one side, what it is on the other, stacked on a narrow pane with whichever the
// caller says leads.

export interface ProfileFact {
    /** Its key. */
    readonly id: string;
    readonly label: string;
    readonly value: string;
    /** The commit behind the value, in the code face. */
    readonly commit?: string | undefined;
    /** Only where the value is a verdict. */
    readonly tone?: `success` | `warning` | undefined;
    /** Passed out of total, drawn as a row of segments beside the value. */
    readonly meter?: { readonly passed: number; readonly total: number } | undefined;
    /** The id of the element a press brings into view. */
    readonly target?: string | undefined;
}

const {
    facts = [],
    idle = false,
    asideLeads = false,
} = defineProps<{
    /** The list this came from ("Installed", "Browse"). */
    back: string;
    name: string;
    /** What it does, as the list said it. */
    description?: string | undefined;
    /** Its full id (`publisher.name`), which its files, its commands and the registry know it by. */
    id: string;
    /** Where its code comes from, beside the id. */
    origin?: string | undefined;
    logo?: string | undefined;
    icon?: string | undefined;
    art?: string | undefined;
    idle?: boolean;
    facts?: readonly ProfileFact[];
    /** On a narrow pane, the side column comes before the main one. */
    asideLeads?: boolean;
}>();

const emit = defineEmits<{ back: [] }>();

const reveal = (target: string): void => {
    document.getElementById(target)?.scrollIntoView({ block: `start` });
};
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <div>
            <button type="button" :class="ui.textButton({ tone: `quiet` }, `mb-3 self-start`)" @click="emit(`back`)">
                <Icon name="arrow-left" class="text-2xs" /> {{ back }}
            </button>

            <Card class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 p-4">
                <BrandMark :size="44" :data-turn-as="`extension:${id}:mark`" :name="name" :art="art" :logo="logo" :icon="icon" :idle="idle" />
                <div class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
                    <div class="min-w-0 flex-1 basis-40">
                        <div class="flex flex-wrap items-center gap-2">
                            <h2 :data-turn-as="`extension:${id}:${name}`" class="min-w-0 break-words text-base font-medium" :class="idle ? `text-muted` : `text-content`">
                                {{ name }}
                            </h2>
                            <!-- The entry's state, which describes the whole page rather than one part of it. -->
                            <slot name="badge" />
                        </div>
                        <p v-if="description" class="mt-0.5 max-w-prose text-sm leading-relaxed text-muted">{{ description }}</p>
                        <p class="mt-1 flex flex-wrap items-baseline gap-x-3 text-2xs text-subtle">
                            <span class="font-mono">{{ id }}</span>
                            <span v-if="origin">{{ origin }}</span>
                        </p>
                    </div>
                    <!-- The verb for the whole entry: its switch, or the install. As tall as the name's line, so it sits level with it. -->
                    <div v-if="$slots[`actions`]" class="ml-auto flex min-h-6 shrink-0 flex-wrap items-center justify-end gap-2">
                        <slot name="actions" />
                    </div>
                </div>

                <!-- Under the name rather than the mark, except on a pane too narrow to give the gutter away. -->
                <div class="col-span-2 flex min-w-0 flex-col @md:col-span-1 @md:col-start-2">
                    <!-- What waits on the reader: a release on offer, a yes to an unaudited install, the install's own progress. -->
                    <div v-if="$slots[`hero`]" class="mt-4 border-t border-line pt-4"><slot name="hero" /></div>

                    <dl v-if="facts.length > 0" class="mt-4 flex flex-wrap gap-x-10 gap-y-3 border-t border-line pt-4">
                        <div v-for="fact in facts" :key="fact.id" class="flex min-w-0 flex-col gap-0.5">
                            <dt class="text-2xs text-subtle">{{ fact.label }}</dt>
                            <dd class="flex items-center gap-2 text-xs" :class="fact.tone === undefined ? `text-content` : toneInk(fact.tone)">
                                <button
                                    v-if="fact.target"
                                    type="button"
                                    class="cursor-pointer text-left underline-offset-2 hover:underline"
                                    @click="reveal(fact.target)"
                                >
                                    {{ fact.value }}
                                </button>
                                <span v-else>{{ fact.value }}</span>
                                <span v-if="fact.commit" class="font-mono text-muted">{{ fact.commit }}</span>
                                <span v-if="fact.meter" class="flex gap-0.5" aria-hidden="true">
                                    <span
                                        v-for="segment in fact.meter.total"
                                        :key="segment"
                                        class="h-1.5 w-2 rounded-sm"
                                        :class="segment <= fact.meter.passed ? `bg-success` : `bg-warning`"
                                    />
                                </span>
                            </dd>
                        </div>
                    </dl>
                </div>
            </Card>
        </div>

        <!-- Each line here is the whole page's business, so it spans both columns. Empty when nothing is wrong. -->
        <div v-if="$slots[`alerts`]" class="flex flex-col gap-2.5 empty:hidden"><slot name="alerts" /></div>

        <div class="flex flex-col gap-6 @3xl:flex-row @3xl:items-start">
            <div class="flex min-w-0 flex-col gap-6 @3xl:flex-1"><slot /></div>
            <aside
                v-if="$slots[`aside`]"
                class="flex min-w-0 flex-col gap-6 @3xl:order-last @3xl:w-1/3 @3xl:shrink-0"
                :class="asideLeads ? `order-first` : ``"
            >
                <slot name="aside" />
            </aside>
        </div>
    </div>
</template>
