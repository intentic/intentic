<script setup lang="ts">
import { Button, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { RouterLink } from "vue-router";
import { messagesServed } from "../../../models/messages/useMessages";
import { messagesPath } from "../../../models/sandbox/sandboxNav";
import BlockedContacts from "./BlockedContacts.vue";
import MessagesIdentity from "./identity/MessagesIdentity.vue";

// SETTINGS ▸ MESSAGES (docs/architecture/messages.md, "The editor"): what is set once and seldom looked at, a maintainer's.
// The identity other sandboxes know this one by (its address, key, domains, vouches and recovery key), and the sandboxes it
// blocked. The conversations and the contacts are the Messages page on the rail since 2026-11-30, a messenger rather than
// a form, so an address from before that names the inbox or a contact is sent there (router/pageRoutes.ts).

const t = useT();
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowNote v-if="!messagesServed()" variant="empty">{{ t(`sandbox.messages.tooOld`) }}</RowNote>
        <template v-else>
            <RowNote icon="users">
                <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>{{ t(`sandbox.messages.settings.movedNote`) }}</span>
                    <Button :as="RouterLink" :to="messagesPath()" size="small" tier="boring" :label="t(`sandbox.messages.settings.open`)" />
                </span>
            </RowNote>
            <MessagesIdentity />
            <BlockedContacts />
        </template>
    </div>
</template>
