<script setup lang="ts">
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { changesUndelivered, useEdit } from "../../../models/messages/live/messageChanges";

// A CHANGE THAT DID NOT GET THERE, said under its message: the reader's screen and the contact's then differ, and nobody
// else can tell them. New words can be sent again; a reaction goes again with the next one pressed, since each carries all.

const props = defineProps<{ message: S2sThreadMessage; /** The contact still takes them. */ open: boolean }>();

const t = useT();
const lines = computed(() => changesUndelivered(props.message));
const { save, saving, failure } = useEdit(() => props.message.id);
</script>

<template>
    <p v-for="line in lines" :key="line.what" class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1 text-2xs text-danger" :data-change-undelivered="line.what">
        <span>{{ line.words }}</span>
        <button v-if="line.what === `edit` && open" type="button" :class="ui.textButton({ tone: `link`, size: `xs`, flush: true }, `items-baseline! font-medium`)" :disabled="saving" @click="save(message.text)">
            <Icon :name="saving ? `spinner` : `refresh`" :spin="saving" />{{ t(`sandbox.messages.chat.resend`) }}
        </button>
    </p>
    <Notice v-if="lines.length > 0 && failure" :of="failure" />
</template>
