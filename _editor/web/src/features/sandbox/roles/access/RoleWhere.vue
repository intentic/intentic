<script setup lang="ts">
import { Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useMembers } from "../../../../client/sandbox/useMembers";
import { useAccessProfiles } from "../../../../models/sandbox/access/useAccessProfiles";
import { useAreas } from "../../../../models/sandbox/access/useAreas";
import FolderPicker from "../../../../parts/sandbox/FolderPicker.vue";
import { areaName } from "../../access/folders/useFolderAreas";
import HolderFaces, { type Holder } from "./HolderFaces.vue";
import { areasReaching, talksTo } from "./roleTalkers";

// WHERE A ROLE WORKS: the folder its conversations open in, and, since that folder is all that decides it, who may talk
// to it: the people themselves, by face, moving as the folder is picked. The folder is the card's, so it saves with it.

const { roleId, startIn } = defineProps<{ roleId: string; startIn: string[] }>();
const emit = defineEmits<{ "update:startIn": [folders: string[]] }>();
const t = useT();

const { areas } = useAreas();
const { available } = useAccessProfiles();
const { owner, members } = useMembers({ enabled: available });

const handedBy = computed(() => areasReaching(startIn[0], areas.value).map(areaName));
const line = computed(() =>
    handedBy.value.length === 0 ? t(`sandbox.roleAccess.talksWhole`) : t(`sandbox.roleAccess.talksAreas`, { areas: handedBy.value.join(`, `) }),
);
const talkers = computed<Holder[]>(() => {
    const role = { id: roleId, startIn: startIn[0] };
    const people = members.value.filter((person) => person.email !== owner.value && talksTo(person, role, areas.value)).map((person) => person.email);
    return [...(typeof owner.value === `string` ? [owner.value] : []), ...people].map((email) => ({ kind: `person`, key: email, name: email }));
});
</script>

<template>
    <RowGroup :label="t(`sandbox.roleAccess.where`)">
        <Row icon="folder-open" :title="t(`sandbox.roleForm.startsIn`)">
            <template #control>
                <FolderPicker
                    :model-value="startIn"
                    variant="value"
                    :label="t(`sandbox.roleForm.startsIn`)"
                    :placeholder="t(`sandbox.roleForm.wholeWorkspace`)"
                    @update:model-value="(folders: string[]) => emit(`update:startIn`, folders)"
                />
            </template>
        </Row>
        <Row icon="comments" :title="t(`sandbox.roleAccess.talks`)" :description="line" data-talks>
            <template v-if="talkers.length > 0" #meta><HolderFaces :holders="talkers" /></template>
        </Row>
    </RowGroup>
</template>
