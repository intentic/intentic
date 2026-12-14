<!-- Share on a file's own bar (the viewer's, beside Download and Print): opens the shell's Share dialog on that file. -->
<script setup lang="ts">
import { Button, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { askShareLink } from "../../models/share-links/shareLinkAsk";

const t = useT();

// `words` hides the label where the bar draws glyphs alone, as its neighbours do.
const { path, words = `` } = defineProps<{ path: string; words?: string }>();
const name = (): string => path.split(`/`).at(-1) ?? path;
</script>

<template>
    <Button
        size="small"
        tier="quiet"
        class="shrink-0"
        :aria-label="t(`workspace.results.shareNamed`, { name: name() })"
        v-tooltip.bottom="t(`workspace.results.share`)"
        @click="askShareLink({ source: { kind: `file`, path } })"
    >
        <Icon name="send" class="text-2xs" />
        <span :class="words">{{ t(`workspace.results.share`) }}</span>
    </Button>
</template>
