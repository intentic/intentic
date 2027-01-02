<script setup lang="ts">
import { PLATFORM_SITE_ORIGIN } from "@intentic/constants";
import { useT } from "@intentic/ui/i18n";
import { ui } from "@intentic/ui/recipes";
import type { Sender } from "../session";

// Who shared the link, as the platform knows the account (never as the content claims).
// Rendered with plain `t()` placeholders rather than `<i18n-t>` so it works anywhere without registering vue-i18n's component.
const { sender, strong = false } = defineProps<{
    sender?: Sender;
    // Stronger ink on the sender's name in the conversation margin, where it stands beside metadata.
    strong?: boolean;
}>();
const t = useT();
const MARK_NAME = `\u0000name\u0000`;
const MARK_LINK = `\u0000link\u0000`;
const pieces = () => {
    const hasName = Boolean(sender?.name);
    const key = hasName ? `viewer.bar.sharedBy` : `viewer.bar.sharedVia`;
    const rendered = t(key, { name: MARK_NAME, intentic: MARK_LINK });
    const out: ({ kind: `text`; text: string } | { kind: `name`; text: string } | { kind: `link` })[] = [];
    for (const part of rendered.split(/(\u0000name\u0000|\u0000link\u0000)/u)) {
        if (part === MARK_NAME && sender?.name) {
            out.push({ kind: `name`, text: sender.name });
        } else if (part === MARK_LINK) {
            out.push({ kind: `link` });
        } else if (part !== ``) {
            out.push({ kind: `text`, text: part });
        }
    }
    return out;
};
</script>

<template>
    <template v-for="(piece, index) in pieces()" :key="index">
        <span v-if="piece.kind === `name`" class="text-muted" :class="strong && `font-medium`">{{ piece.text }}</span>
        <a v-else-if="piece.kind === `link`" :href="PLATFORM_SITE_ORIGIN" target="_blank" rel="noopener" :class="ui.textButton({ inline: true })">Intentic</a>
        <template v-else>{{ piece.text }}</template>
    </template>
</template>
