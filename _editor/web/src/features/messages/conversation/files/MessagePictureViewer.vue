<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import PictureViewer, { type PictureOnStage, type ViewerPicture } from "../../../chat/transcript/attachments/PictureViewer.vue";

// A message's pictures one at a time over the whole window, each to download from there: the frame the agent chat's
// pictures open in (PictureViewer), for the ones over a message's words and the ones in them alike.

defineProps<{
    pictures: readonly ViewerPicture[];
    /** The picture on the stage, once there is something of it to draw, at the size its file is. */
    drawn: PictureOnStage | undefined;
}>();
const emit = defineEmits<{ download: [] }>();
const open = defineModel<boolean>("open", { required: true });
const at = defineModel<string | undefined>("at", { required: true });

const t = useT();
</script>

<template>
    <PictureViewer v-model:open="open" v-model:at="at" :pictures="pictures" :drawn="drawn" :filmstrip="t(`sandbox.messages.thread.pictures`)">
        <template #actions>
            <button
                v-if="drawn"
                type="button"
                :class="ui.iconButton()"
                :aria-label="t(`chat.pictureViewer.download`)"
                v-tooltip.bottom="t(`chat.pictureViewer.download`)"
                data-picture-download
                @click="emit(`download`)"
            >
                <Icon name="download" class="text-xs" />
            </button>
        </template>
    </PictureViewer>
</template>
