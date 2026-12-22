<script setup lang="ts">
import { Button, Notice, type NoticeModel, Picker, Section, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { here, page } from "../../../../lib/routes/links";
import { usePhoneDoors } from "../../../../models/phone-rules/usePhoneRules";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import { createGuide } from "../../../../models/sandbox/roles/guideRole";
import { useRoles } from "../../../../models/sandbox/roles/useRoles";

// THE ROLE A HOME-ONLY PERSON'S ASSISTANT WEARS (sandbox-contract `assistantRoleOf`): an assistant of their own, or one
// role given to it by whoever sets their access, which then answers to them rather than to the person it talks with
// (docs/architecture/access.md, guided assistants). A role made for that is one press away (models/sandbox/roles/guideRole.ts),
// already reaching the phones this person carries.

const { assistants, person, disabled = false } = defineProps<{
    assistants: readonly string[] | undefined;
    /** Whose access this is; absent on an access several people may hold. */
    person?: string | undefined;
    disabled?: boolean;
}>();
const emit = defineEmits<{ change: [assistants: string[] | undefined] }>();
const t = useT();

const { roles } = useRoles();
const { profiles, save } = useAccessProfiles();
const { can } = useAccess();
const phones = usePhoneDoors(() => person !== undefined);

const OWN = ``;
const given = computed(() => assistants?.[0] ?? OWN);
const options = computed(() => {
    const known = roles.value.map((role) => ({ value: role.id, label: role.label ?? role.id }));
    const gone = given.value !== OWN && !roles.value.some((role) => role.id === given.value);
    return [{ value: OWN, label: t(`sandbox.assistantRole.own`) }, ...known, ...(gone ? [{ value: given.value, label: given.value }] : [])];
});
const pick = (id: string | undefined): void => emit(`change`, id === undefined || id === OWN ? undefined : [id]);

const mayCreate = computed(() => !disabled && given.value === OWN && can(`roles.save`) && can(`accessProfiles.save`));
const creating = ref(false);
const failure = ref<NoticeModel>();
const create = async (): Promise<void> => {
    creating.value = true;
    failure.value = undefined;
    const carried = phones.value.filter((phone) => phone.config.user?.toLowerCase() === person?.toLowerCase()).map((phone) => phone.phone);
    try {
        const words = { label: t(`sandbox.assistantRole.guide`), brief: t(`sandbox.assistantRole.guideBrief`) };
        // allow(view-lifetime): the role is whole once made and is in this picker from then on, so a pick lost to a closing panel leaves nothing half done; the emit only fills the open panel's draft, which closes with it. The button is held while it runs.
        pick(await createGuide(words, carried, profiles.value, (profile) => save.mutateAsync(profile)));
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.assistantRole.createFailed`));
    } finally {
        creating.value = false;
    }
};
</script>

<template>
    <Section :label="t(`sandbox.assistantRole.title`)">
        <div class="flex flex-col items-start gap-2">
            <div class="flex flex-wrap items-center gap-2">
                <Picker :model-value="given" :options="options" variant="input" :disabled="disabled || creating" :aria-label="t(`sandbox.assistantRole.title`)" @update:model-value="pick" />
                <Button v-if="mayCreate" size="small" tier="boring" :label="t(`sandbox.assistantRole.create`)" :loading="creating" @click="create">
                    <template #icon><Icon name="plus" /></template>
                </Button>
                <RouterLink v-else-if="given !== OWN" :to="here(page.sandboxSettings(`roles`, { query: { open: given } }))" :class="ui.textButton({ tone: `quiet` })">{{
                    t(`sandbox.assistantRole.edit`)
                }}</RouterLink>
            </div>
            <Notice v-if="failure" :of="failure" />
        </div>
    </Section>
</template>
