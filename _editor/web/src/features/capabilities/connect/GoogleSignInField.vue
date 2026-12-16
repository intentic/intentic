<!-- A Google Workspace card's sign-in, in place of a refresh-token box: Google's own consent in a popup, through the
     platform's OAuth client, and the grant lands in the form for the ordinary Save to store. Nobody makes a Cloud
     project or pastes a token. A card with its own client ID (Advanced) gets the plain box back (googleConnect.ts). -->
<script setup lang="ts">
import { googleField, type SignInSubject } from "../../../models/capabilities/signIn/fieldSignIn";
import type { CapabilityField } from "@intentic/extension-manifest";
import { BrandMark, Button, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { accessOf, grantCovers } from "../../../models/capabilities/googleConnect";

const t = useT();

const { field, subject, values, stored = false, alarm, lead = false } = defineProps<{
    subject: SignInSubject;
    field: CapabilityField;
    /** The form's live answers: this row writes its own field (the refresh token) and the card's `email`, and reads `access`. */
    values: Record<string, string>;
    /** The connection being edited already holds a sign-in, which a blank answer keeps. */
    stored?: boolean;
    /** The red treatment, for a submit refused while nobody has signed in. */
    alarm?: string | undefined;
    /** The press the card is open for (a need's card, where the sign-in is the whole setup): the bright tier, and no label over it. */
    lead?: boolean;
}>();

const emit = defineEmits<{ left: [] }>();

const { phase, problem, fresh, begin, cancel } = googleField.use(subject, values, () => emit(`left`));
const connect = () => begin({ access: accessOf(values), email: values[`email`] ?? `` });
// A read-only grant on a card now asking for read & write: Google enforces the grant, so only a new consent fixes it.
const short = computed(() => fresh.value !== undefined && !grantCovers(fresh.value.access, accessOf(values)));

const status = computed(() => {
    if (phase.value === `waiting`) {
        return t(`capabilities.googleSignInField.waitingForGoogle`);
    }
    if (phase.value === `finishing`) {
        return t(`capabilities.googleSignInField.finishing`);
    }
    return stored ? t(`capabilities.googleSignInField.signedIn`) : t(`capabilities.googleSignInField.opensGoogle`);
});
</script>

<template>
    <!-- A div, not a label: a label forwards every click inside it to its first control, which here opens a popup. -->
    <div class="ui-field">
        <span v-if="!lead" class="ui-field-label">
            {{ field.label }}
            <Icon v-if="fresh || stored" name="check-circle" class="ml-1 text-2xs text-success" />
        </span>
        <div v-if="fresh && phase === `idle`" class="flex items-center gap-3 rounded-lg bg-card px-3 py-2 shadow-sm">
            <BrandMark :size="24" name="Google" logo="google" />
            <span class="min-w-0 flex-1">
                <span class="block truncate text-xs text-content">
                    {{
                        fresh.email === ``
                            ? t(`capabilities.googleSignInField.connected`)
                            : t(`capabilities.googleSignInField.connectedAs`, { email: fresh.email })
                    }}
                </span>
                <span class="block text-2xs text-muted">
                    {{
                        fresh.access === `write`
                            ? t(`capabilities.googleSignInField.grantedReadWrite`)
                            : t(`capabilities.googleSignInField.grantedReadOnly`)
                    }}
                </span>
            </span>
            <button type="button" :class="ui.textButton({ size: `xs`, tone: `quiet` })" @click="connect">
                {{ t(`capabilities.googleSignInField.reconnect`) }}
            </button>
        </div>
        <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button
                :label="stored ? t(`capabilities.googleSignInField.reconnect`) : t(`capabilities.googleSignInField.connectGoogle`)"
                size="small"
                :tier="lead ? `accent` : `boring`"
                :loading="phase !== `idle`"
                @click="connect"
            >
                <template #icon><BrandMark :size="14" name="Google" logo="google" :plain="!lead" /></template>
            </Button>
            <span class="min-w-0 flex-1 text-2xs text-muted">{{ status }}</span>
            <button v-if="phase === `waiting`" type="button" :class="ui.textButton({ size: `xs` })" @click="cancel">
                {{ t(`capabilities.googleSignInField.stopWaiting`) }}
            </button>
        </div>
        <!-- One severity-ordered line below the control, like every other field on this form. -->
        <span v-if="problem" class="ui-field-error">
            <Icon name="exclamation-triangle" class="text-2xs" />
            {{ problem }}
        </span>
        <span v-else-if="short" class="flex items-center gap-1 text-2xs text-warning">
            <Icon name="exclamation-triangle" class="text-2xs" />
            {{ t(`capabilities.googleSignInField.reconnectForWrite`) }}
        </span>
        <span v-else-if="alarm && !fresh && !stored" class="ui-field-error">
            <Icon name="exclamation-triangle" class="text-2xs" />
            {{ t(`capabilities.googleSignInField.connectFirst`) }}
        </span>
    </div>
</template>
