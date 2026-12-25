<script setup lang="ts">
import { AppBrand, Icon, type IconName, InfoHint, RoleFace } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, BOX_FADED } from "../../../components/explainerAtoms";

// The (i) beside a role's system prompt: everything a turn on it reads, drawn as the one sheet it is, top to bottom, with
// the reader's own message last. The three layers this tab sets carry a sample of what is in them; the one that is always
// there, whatever is written here, carries a lock.

const t = useT();

// The same sample role the Roles explainer draws.
const sample = computed(() => ({ id: `writer`, label: t(`sandbox.sandboxRoles.explainer.sampleName`) }));

interface Layer {
    readonly key: string;
    readonly icon: IconName;
    readonly name: string;
    readonly when: string;
}
const LAYERS = computed((): readonly Layer[] => [
    { key: `prompt`, icon: `pencil`, name: t(`sandbox.words.systemPrompt`), when: t(`sandbox.roleKitFields.explainer.always`) },
    { key: `rules`, icon: `lock`, name: `AGENTS.md`, when: t(`sandbox.roleKitFields.explainer.always`) },
    { key: `skills`, icon: `book`, name: t(`sandbox.roleKitFields.ownSkills`), when: t(`sandbox.roleKitFields.explainer.whenOneFits`) },
    { key: `notes`, icon: `align-left`, name: t(`sandbox.roleKitFields.explainer.notes`), when: t(`sandbox.roleKitFields.explainer.ahead`) },
]);
</script>

<template>
    <InfoHint :label="t(`sandbox.roleKitFields.explainer.label`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.roleKitFields.explainer.title`) }}</p>
            <figure class="m-0 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <div class="flex flex-col overflow-hidden rounded-lg border border-line bg-card">
                    <div v-for="layer in LAYERS" :key="layer.key" class="flex flex-col gap-1.5 border-b border-line-subtle px-2.5 py-2">
                        <div class="flex items-center gap-1.5">
                            <Icon :name="layer.icon" class="shrink-0 text-subtle" />
                            <span class="font-medium text-content">{{ layer.name }}</span>
                            <span class="ml-auto shrink-0 text-2xs text-subtle">{{ layer.when }}</span>
                        </div>
                        <!-- What Intentic's brings with it, which a role's own text goes without. -->
                        <div v-if="layer.key === `prompt`" class="flex flex-col items-start gap-1">
                            <span class="flex flex-wrap items-center gap-1">
                                <span :class="BOX"><AppBrand shape="mark" />Intentic</span>
                                <span class="text-2xs text-subtle">+</span>
                                <span :class="BOX">{{ t(`sandbox.roleKitFields.explainer.questionCards`) }}</span>
                                <span :class="BOX">{{ t(`sandbox.roleKitFields.explainer.checklist`) }}</span>
                            </span>
                            <span :class="BOX"><RoleFace :role="sample" :size="12" />{{ t(`sandbox.roleKitFields.explainer.orItsOwn`) }}</span>
                        </div>
                        <!-- The one that fits, opened; the one that does not, left shut. -->
                        <div v-else-if="layer.key === `skills`" class="flex flex-wrap gap-1 font-mono">
                            <span :class="BOX">release-notes</span>
                            <span :class="BOX_FADED">code-review</span>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 bg-primary-500/10 px-2.5 py-2">
                        <Icon name="comments" class="shrink-0 text-link" />
                        <span class="font-medium text-content">{{ t(`sandbox.roleKitFields.explainer.yourMessage`) }}</span>
                    </div>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
