<!-- Where a held command would run, whenever the call named an environment (`in`) or a folder (`cwd`). Drawn on the
     live permission card and its board peek, since the owner's yes is kept for both; renders nothing when neither is set. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { commandEnvironment } from "./commandPlace";

const t = useT();
const props = defineProps<{
    cwd?: string | undefined;
    environment?: string | undefined;
}>();

const environmentLine = computed((): string | undefined => {
    if (props.environment === undefined || props.environment === ``) {
        return undefined;
    }
    const named = commandEnvironment(props.environment);
    if (named.kind === `wsl`) {
        return named.distro === undefined ? t(`needs.queued.inWslDefault`) : t(`needs.queued.inWsl`, { distro: named.distro });
    }
    return named.kind === `windows` ? t(`needs.queued.inWindows`) : t(`needs.queued.inNamed`, { environment: named.name });
});

const folder = computed((): string | undefined => (props.cwd === undefined || props.cwd === `` ? undefined : props.cwd));
</script>

<template>
    <div v-if="environmentLine || folder" class="flex min-w-0 flex-col gap-1" data-command-place>
        <p v-if="environmentLine" class="text-xs leading-snug text-content/85" data-command-environment>{{ environmentLine }}</p>
        <p v-if="folder" class="min-w-0 text-xs leading-snug text-content/85" data-command-folder>
            {{ t(`needs.queued.inFolder`) }} <code class="font-mono break-all">{{ folder }}</code>
        </p>
    </div>
</template>
