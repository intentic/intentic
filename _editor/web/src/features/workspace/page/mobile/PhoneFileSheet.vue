<!-- What can be done with one file or folder on a phone, under the facts a desktop shows on hover: its size, when it last changed, where a link leads, and why it cannot be changed. -->
<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type ActionItem, ActionSheet, formatBytes, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { fileAge } from "../../home/homeDates";

const { entry, actions, held, from } = defineProps<{
    entry: WorkspaceTreeEntry | undefined;
    actions: readonly ActionItem[];
    /** Why Rename and Delete are not among them, where they are not. */
    held?: { readonly icon: IconName; readonly words: string } | undefined;
    from?: HTMLElement | undefined;
}>();
const open = defineModel<boolean>({ required: true });

const t = useT();

const facts = computed(() =>
    entry?.type !== `file`
        ? ``
        : [entry.size === undefined ? undefined : formatBytes(entry.size), fileAge(entry.mtime)].filter((fact) => fact !== undefined).join(` · `),
);
const link = computed(() => entry?.link);
</script>

<template>
    <ActionSheet v-model="open" :header="entry?.name" :actions="actions" :from="from">
        <p v-if="facts" class="-mt-1 px-2 pb-2 text-xs text-muted">{{ facts }}</p>
        <p v-if="link" class="flex items-start gap-3 px-3 pb-2 text-xs text-muted">
            <Icon :name="link.state === undefined ? `link` : `link-broken`" class="w-5 shrink-0 text-sm text-subtle" />
            <span class="min-w-0 break-all"
                >{{ t(`workspace.workspaceMobile.linkTo`) }} {{ link.to
                }}<template v-if="link.state === `broken`">{{ t(`workspace.workspaceMobile.nothing`) }}</template
                ><template v-else-if="link.state === `outside`">{{ t(`workspace.workspaceMobile.outsideWorkspaceSandboxWont`) }}</template>
            </span>
        </p>
        <p v-if="held" class="flex items-center gap-3 px-3 pb-2 text-xs text-muted">
            <Icon :name="held.icon" class="w-5 shrink-0 text-sm text-subtle" /> {{ held.words }}
        </p>
    </ActionSheet>
</template>
