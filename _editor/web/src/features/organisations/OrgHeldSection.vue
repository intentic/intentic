<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";
import { computed } from "vue";
import type { AccessReason } from "../../client/sandbox/access/accessReason";
import { orgSectionOf, useOrgPolicy } from "../../client/sandbox/access/useOrgPolicy";
import AccessNote from "../../components/access/AccessNote.vue";

// One sandbox-hub section as an organisation holds it. Open (every personal sandbox): the section, untouched. Locked
// or hidden: a line naming who holds it, with the way to ask for it, and the section inside a disabled fieldset, so
// every control in it is inert at once rather than each page learning about organisations. The daemon refuses the change
// anyway; this is so nobody is offered one. An admin of the organisation works in the section as it is, and is told
// it is held from everyone else; one opened for a while says until when. In one box throughout, so a section that
// closes under somebody keeps what they had typed.
const { slug } = defineProps<{ slug: string }>();

const t = useT();
const { policy, admin, modeOf, heldFor, openUntil } = useOrgPolicy();
const held = computed(() => modeOf(slug) !== `open`);
const until = computed(() => openUntil(slug));
const reason = computed((): AccessReason | undefined => {
    const section = orgSectionOf(slug);
    return held.value && policy.value !== undefined && section !== undefined ? { kind: `org`, org: policy.value.orgName, section } : undefined;
});
const remark = computed(() => {
    const org = policy.value?.orgName ?? ``;
    if (until.value !== undefined) {
        return t(`organisations.held.until`, { org, until: formatUntil(Date.parse(until.value)) });
    }
    return admin.value && heldFor(slug) !== `open` ? t(`organisations.held.${heldFor(slug) === `hidden` ? `adminHidden` : `adminLocked`}`, { org }) : undefined;
});
</script>

<template>
    <div v-if="reason !== undefined || remark !== undefined" class="flex flex-col gap-4">
        <AccessNote v-if="reason !== undefined" :reason="reason" :place="slug" />
        <p v-else class="flex items-center gap-2 text-xs text-muted">
            <Icon :name="admin ? `shield` : `unlock`" aria-hidden="true" class="shrink-0" />{{ remark }}
        </p>
        <fieldset :disabled="held" class="contents">
            <slot />
        </fieldset>
    </div>
    <slot v-else />
</template>
