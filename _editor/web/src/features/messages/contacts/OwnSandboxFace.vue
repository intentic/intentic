<!-- One of the reader's own sandboxes as a face: a logo brings its own colour, on the card as the rail sits one; one with none is its initials, or, once it is a contact, the portrait the contact list beside it draws. -->
<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, basePx, SandboxLogo } from "@intentic/ui";
import { sandboxFace } from "../../../models/messages/sandboxFace";

defineProps<{
    sandbox: Pick<SandboxSummary, `name` | `image`>;
    size: number;
    /** The contact it already is here, if any. */
    contact?: S2sContact | undefined;
}>();
</script>

<template>
    <span v-if="sandbox.image" class="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-card" :style="{ width: basePx(size), height: basePx(size) }">
        <SandboxLogo :image="sandbox.image" :name="sandbox.name" />
    </span>
    <Avatar v-else :size="size" :name="sandbox.name" v-bind="contact === undefined ? {} : { src: sandboxFace(contact.fingerprint) }" />
</template>
