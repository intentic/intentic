<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { opensPasswords, passwordsLink, passwordsRequestsLink } from "../../capabilities/connect/secrets/keyringWords";

// The quiet way from a keyring row in the Secrets view to Passwords in the Intentic app on the reader's computer, where
// the owner's passwords are kept, shared and answered for. A link the app hears rather than a page here: Passwords is the
// computer's, and the sandbox only lists the pointers it was given (and the wants it waits on) as secrets. A want opens it
// on its Requests, where that ask is answered.

const t = useT();
const { entry, requests = false } = defineProps<{ entry?: string | undefined; requests?: boolean }>();
</script>

<template>
    <a
        v-if="opensPasswords()"
        :href="requests ? passwordsRequestsLink : passwordsLink(entry)"
        :class="ui.textButton({ size: `xs`, flush: true })"
        data-open-passwords
        >{{ t(`sandbox.sandboxSecrets.openInPasswords`) }}</a
    >
</template>
