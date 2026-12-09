<script setup lang="ts">
import { Button, Icon } from "@intentic/extension-ui";
import { t } from "../i18n.js";

/* A picture that neither this webview nor any converted copy of it could draw: said in place, over a Download button,
   as the media player says it of a recording. */

defineEmits<{ download: [] }>();
</script>

<template>
    <div class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <Icon name="exclamation-triangle" class="text-3xl text-subtle" />
        <p class="max-w-sm text-xs text-muted">{{ t(`pictureViewer.cannotShow`) }}</p>
        <Button tier="boring" @click="$emit(`download`)"> <Icon name="download" class="text-xs" /> {{ t(`pictureViewer.download`) }} </Button>
    </div>
</template>
