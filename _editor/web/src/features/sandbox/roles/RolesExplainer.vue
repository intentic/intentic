<script setup lang="ts">
import { Icon, InfoHint, RoleFace } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../components/explainerAtoms";

// The (i) beside "Your roles": what a role is, drawn rather than told. Who wears one (a chat, an automation, the
// people granted the folder it starts in) converges on one sample card holding the four things the editor below asks,
// under the same tab names, so the picture is a map of the form. Then what a turn gets with none, which is the reason
// to make one: a chat reaches every account, an automation nobody watches reaches none (roles.ts, turnRole).
// Drawn with the Tools explainers' atoms, so every diagram card in the sandbox speaks one visual language.

const t = useT();

// A sample, labelled as one on the card. The writer's mark also appears in the role picker.
const sample = computed(() => ({ id: `writer`, label: t(`sandbox.sandboxRoles.explainer.sampleName`) }));

const WEARERS = computed(
    () =>
        [
            { key: `chat`, icon: `comments`, label: t(`sandbox.sandboxRoles.explainer.chat`) },
            { key: `automation`, icon: `automations`, label: t(`sandbox.sandboxRoles.explainer.automation`) },
            { key: `area`, icon: `users`, label: t(`sandbox.sandboxRoles.explainer.area`) },
        ] as const,
);

// Brand glyphs from the app's own set, not fetched logos: a hover card shouldn't tell a CDN who's looking.
const ACCOUNTS = [`discord`, `slack`, `github`, `envelope`] as const;

// One facet tile's frame and its heading, shared by the four.
const TILE = `flex min-w-0 flex-col gap-1.5 rounded-md border border-line-subtle bg-canvas/60 p-1.5`;
const TILE_HEAD = `flex items-center gap-1 text-[0.625rem] font-medium leading-none text-subtle`;
// An account's glyph on a plate, the size a chip's mark is.
const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border border-line-subtle bg-card text-2xs text-muted`;
</script>

<template>
    <InfoHint :label="t(`sandbox.sandboxRoles.explainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 text-content">{{ t(`sandbox.accessProfiles.posture`) }}</p>
            <p class="m-0 font-medium text-content">{{ t(`sandbox.sandboxRoles.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Who wears it: three columns, so each box's centre is where its line leaves from. -->
                <span :class="LANE">{{ t(`sandbox.sandboxRoles.explainer.wornBy`) }}</span>
                <div class="grid grid-cols-3 gap-1.5">
                    <span
                        v-for="wearer in WEARERS"
                        :key="wearer.key"
                        class="flex min-w-0 flex-col items-center gap-1 rounded-md border border-line bg-card px-1 py-1.5 text-center text-2xs leading-tight text-content"
                    >
                        <Icon :name="wearer.icon" class="text-subtle" />
                        {{ wearer.label }}
                    </span>
                </div>
                <!-- The three converge on the one card. Stretched to the column; the stroke keeps its width. -->
                <svg viewBox="0 0 300 18" preserveAspectRatio="none" class="-my-1 block h-4.5 w-full text-line-strong" aria-hidden="true">
                    <path d="M50 0 L150 18 M150 0 L150 18 M250 0 L150 18" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" />
                </svg>

                <!-- The role itself: a card, its face on top, the editor's four questions inside. -->
                <div class="flex flex-col gap-2 rounded-lg border border-line bg-card p-2 shadow-sm">
                    <div class="flex flex-col items-center gap-0.5">
                        <RoleFace :role="sample" :size="32" />
                        <span class="text-xs font-medium text-content">{{ sample.label }}</span>
                    </div>
                    <div class="grid grid-cols-2 gap-1.5">
                        <div :class="TILE">
                            <span :class="TILE_HEAD"><Icon name="globe" />{{ t(`sandbox.roleForm.speaks`) }}</span>
                            <div class="flex flex-wrap gap-1">
                                <span v-for="glyph in ACCOUNTS" :key="glyph" :class="GLYPH"><Icon :name="glyph" /></span>
                            </div>
                        </div>
                        <div :class="TILE">
                            <span :class="TILE_HEAD"><Icon name="shield" />{{ t(`sandbox.roleAccess.tab`) }}</span>
                            <!-- Where it opens, and the access profile that holds it: what it may reach is access, not the card. -->
                            <div class="flex flex-wrap items-center gap-1">
                                <!-- A folder name, which no language translates. -->
                                <span :class="BOX"><Icon name="folder-open" />docs/</span>
                                <span :class="BOX"><Icon name="lock" />{{ t(`sandbox.roleBounds.readOnly`) }}</span>
                            </div>
                        </div>
                        <div :class="TILE">
                            <span :class="TILE_HEAD"><Icon name="cpu" />{{ t(`sandbox.roleForm.runsOn`) }}</span>
                            <!-- One rung of the model ladder, the middle one lit, under its own name. -->
                            <div class="flex items-center gap-1.5">
                                <span class="flex w-4 flex-col gap-0.5" aria-hidden="true">
                                    <span class="h-1 rounded-full bg-line-strong" />
                                    <span class="h-1 rounded-full bg-link" />
                                    <span class="h-1 rounded-full bg-line-strong" />
                                </span>
                                <span :class="BOX">{{ t(`sandbox.agentModels.presets.medium`) }}</span>
                            </div>
                        </div>
                        <div :class="TILE">
                            <span :class="TILE_HEAD"><Icon name="book" />{{ t(`sandbox.roleForm.whatTold`) }}</span>
                            <span class="line-clamp-2 text-[0.625rem] italic leading-snug text-muted">{{
                                t(`sandbox.sandboxRoles.explainer.sampleBrief`)
                            }}</span>
                        </div>
                    </div>
                </div>

                <!-- With none, read off turnRole: an attended chat reaches every account, an unattended automation none. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.sandboxRoles.explainer.withoutOne`) }}</span>
                    <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-1.5 gap-y-1">
                        <span :class="BOX"><Icon name="comments" />{{ t(`sandbox.sandboxRoles.explainer.chat`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                            <span v-for="glyph in ACCOUNTS" :key="glyph" :class="GLYPH"><Icon :name="glyph" /></span>
                            <span class="truncate">{{ t(`sandbox.sandboxRoles.explainer.everyAccount`) }}</span>
                        </span>
                        <span :class="BOX"><Icon name="automations" />{{ t(`sandbox.sandboxRoles.explainer.automation`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                            <span :class="BOX_FADED"><Icon name="times" /></span>
                            <span class="truncate">{{ t(`sandbox.sandboxRoles.explainer.noAccount`) }}</span>
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.sandboxRoles.explainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
