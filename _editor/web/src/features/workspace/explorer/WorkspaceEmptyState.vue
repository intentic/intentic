<!-- Shown in the viewer pane when the workspace holds no files at all; with files, that pane is the home. -->
<script setup lang="ts">
import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { useAudience } from "../../../app/useAudience";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import TourMark from "../../tour/TourMark.vue";
import BringProjectChoices from "./BringProjectChoices.vue";
import { useT } from "@intentic/ui/i18n";

// An empty workspace spells out every way to get code in. Emptiness is read off the tree by the view that owns it
// (EditorPane's `empty`): this pane never fetches, and never renders once there is something to draw.
const t = useT();
const { maker } = useAudience();
const { activeSandboxId } = useSandbox();

const emit = defineEmits<{ pick: [] }>();
</script>

<template>
    <div class="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
        <!-- Every way in, most common first. -->
        <div class="flex max-w-md flex-col gap-1">
            <p class="inline-flex items-center justify-center gap-1.5 text-base font-semibold text-content">
                {{
                    maker ? t(`workspace.workspaceEmptyState.plain.title`) : t(`workspace.workspaceEmptyState.getCodeIn`)
                }}<!-- The getting-started mark for bringing work in: this page is where that step is done. --><TourMark
                    step="work"
                    place="workspace"
                    :priority="3"
                    side="bottom"
                />
            </p>
            <p class="text-xs text-muted">
                {{ maker ? t(`workspace.workspaceEmptyState.plain.line`) : t(`workspace.workspaceEmptyState.workspaceAgentsReadEdit`) }}
            </p>
        </div>

        <BringProjectChoices class="max-w-md" @pick="emit(`pick`)" />

        <span class="inline-flex items-center gap-1.5 rounded-full bg-subtle/10 px-2.5 py-1 text-2xs font-medium text-subtle">
            <Icon name="lock" class="text-[0.7rem]" />
            {{
                isOwnSandbox(activeSandboxId)
                    ? t(`workspace.workspaceEmptyState.plain.stayHere`)
                    : t(`workspace.workspaceEmptyState.filesStayOnSandbox`)
            }}
        </span>
    </div>
</template>
