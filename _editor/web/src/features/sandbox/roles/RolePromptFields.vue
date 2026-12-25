<script setup lang="ts">
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import { AppBrand, Icon, RoleFace, Row, RowGroup, RowNote, SegmentedControl, SkeletonRows, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { useSandboxSettings } from "../../../models/sandbox/useSandboxSettings";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import RolePromptDocument from "./RolePromptDocument.vue";
import RoleToldExplainer from "./RoleToldExplainer.vue";
import type { RoleKitReads } from "./useRoleKit";

// Whose instructions a role follows, as whose they are: Intentic's flower, Claude's mark, the owner's pencil or the
// role's own face, resolved through the sandbox's own choice for a role that follows it. Its own text is the one answer
// with something to read, so it stands under the row, on the same card. The mode rides the role's autosave; the text
// commits on its own (RolePromptDocument.vue).

const t = useT();

const { roleId, label, mode, reads } = defineProps<{
    roleId: string;
    /** What the role is called, which picks its face. */
    label: string;
    mode: SystemPromptMode | undefined;
    reads: RoleKitReads;
}>();
const emit = defineEmits<{ "update:mode": [SystemPromptMode | undefined] }>();

const { kit, loaded, savePrompt } = reads;
const { settings } = useSandboxSettings();

type Pick = SystemPromptMode | `inherit`;
// First option is the default: a role with nothing set runs on the sandbox's prompt.
const PICKS = computed((): { label: string; value: Pick }[] => [
    { label: t(`sandbox.roleKitFields.sandboxs`), value: `inherit` },
    { label: `Intentic`, value: `intentic` },
    { label: `Claude`, value: `claude` },
    { label: t(`sandbox.roleKitFields.own`), value: `custom` },
]);
const picked = computed<Pick>(() => mode ?? `inherit`);

// Asked for here, so a prompt with nothing in it yet opens on its caret; one a role came with does not take it.
const asked = ref(false);
const pick = (next: Pick): void => {
    asked.value = next === `custom`;
    emit(`update:mode`, next === `inherit` ? undefined : next);
};

const read = computed(() => loaded.value.state === `ready`);
const written = computed(() => kit.value.prompt.trim() !== ``);

// Whose words the role's turns run on now. The sandbox's own text is known by nobody's mark, so it wears the pencil its
// setting wears.
type Author = `intentic` | `claude` | `sandbox` | `role`;
const author = computed<Author>(() => {
    if (picked.value === `custom`) {
        return `role`;
    }
    const base = picked.value === `inherit` ? settings.value?.systemPromptMode : picked.value;
    return base === `custom` ? `sandbox` : (base ?? `intentic`);
});
const title = computed(
    () =>
        ({
            intentic: t(`sandbox.roleKitFields.promptIntentic`),
            claude: t(`sandbox.roleKitFields.promptClaude`),
            sandbox: t(`sandbox.roleKitFields.promptSandbox`),
            role: t(`sandbox.roleKitFields.promptOwn`),
        })[author.value],
);
const line = computed(() => {
    if (picked.value === `inherit`) {
        return undefined;
    }
    if (picked.value !== `custom`) {
        return t(`sandbox.roleKitFields.onlyThisRole`);
    }
    return read.value && !written.value ? t(`sandbox.roleKitFields.emptyFollows`) : t(`sandbox.roleKitFields.replacesWhole`);
});
const agentPrompt = computed(() => here(page.sandboxSettings(`agent`, { query: { section: `instructions` }, hash: `setting-agent-system-prompt` })));
</script>

<template>
    <RowGroup :label="t(`sandbox.words.systemPrompt`)">
        <template #info><RoleToldExplainer /></template>

        <Row :title="title" :description="line" data-role-prompt-of :data-author="author">
            <template #lead="{ mark, iconClass }">
                <span class="flex shrink-0 items-center justify-center text-muted" :class="iconClass" :style="{ width: `${mark}px` }">
                    <RoleFace v-if="author === `role`" :role="{ id: roleId, label }" :size="mark" />
                    <AppBrand v-else-if="author === `intentic`" shape="mark" />
                    <ProviderLogo v-else-if="author === `claude`" provider="claude" />
                    <Icon v-else name="pencil" />
                </span>
            </template>
            <!-- The one answer given somewhere else, so it goes there. -->
            <template v-if="picked === `inherit`" #description>
                <RouterLink :to="agentPrompt" :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true })">
                    {{ t(`sandbox.roleKitFields.sameAsSandbox`) }}<Icon name="arrow-up-right" class="text-3xs" />
                </RouterLink>
            </template>
            <template #control>
                <!-- `xs`, so the four stay on the row's own line at the pane's usual width in every language. -->
                <SegmentedControl
                    size="xs"
                    :model-value="picked"
                    :options="PICKS"
                    wrap
                    :aria-label="t(`sandbox.words.systemPrompt`)"
                    @update:model-value="pick"
                />
            </template>
        </Row>

        <template v-if="picked === `custom`">
            <SkeletonRows v-if="loaded.state === `waiting`" :rows="1" :lead="false" description />
            <RolePromptDocument
                v-else-if="read"
                :key="roleId"
                :role-id="roleId"
                :saved="kit.prompt"
                :write="savePrompt.mutateAsync"
                :fresh="asked && !written"
            />
        </template>
        <!-- A prompt somebody wrote and nothing runs on reads as followed until it says otherwise. -->
        <RowNote v-else-if="written">{{ t(`sandbox.roleKitFields.ownKept`) }}</RowNote>
    </RowGroup>
</template>
