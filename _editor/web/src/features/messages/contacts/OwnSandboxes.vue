<script setup lang="ts">
import { sandboxScopeGuard } from "@intentic/extension-api";
import { Avatar, basePx, Button, Notice, Picker, type PickerOption, Row, RowGroup, RowNote, SandboxLogo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { useTier } from "../../../client/sandbox/useTier";
import { farSandboxNote, pairableSandboxes } from "../../../components/linkPairing";
import { pairContact } from "../../../components/contactPairing";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { ownSandboxRows } from "../../../models/messages/newContact";
import { useOperations } from "../../../workbench/operations/operations";
import { contactsChanged, useContacts } from "../../../models/messages/useMessages";

// THE READER'S OWN SANDBOXES, each a press from being a contact: the editor is signed in to both, so it carries each one's
// document to the other and both pin each other's key with no message crossing and no accept to wait for
// (contactPairing.ts). Each row is the sandbox's face (its logo, or its initial), its name and where it runs; one that already is
// a contact says so and opens the conversation instead. Who the pairing is for heads the list: the two sandboxes as
// themselves (a maintainer's, on both sides), or the reader's own route between the two, which anyone may make. Messages
// both ways to start; each side changes what the other may do on its own Contacts.

const props = defineProps<{
    /** What the pane's field holds: a name or an address keeps the rows that match it. */
    query: string;
}>();
const emit = defineEmits<{ open: [contact: string] }>();

const t = useT();
const api = useMessagesApi();
const { sandboxes } = useSandbox();
// The sandbox this list stands in, which is never offered as the other side.
const here = useSandboxScope();
const { canShip } = useTier();
const { contacts } = useContacts();

const pairable = computed(() => pairableSandboxes(sandboxes.value, here.id.value));
const rows = computed(() => ownSandboxRows(pairable.value, contacts.value, props.query));
// Others the account holds that cannot be paired from here (one the reader does not manage, or with no address yet):
// what the empty list owes an explanation for.
const othersHeld = computed(() => sandboxes.value.some((sandbox) => sandbox.id !== here.id.value));

type Scope = `sandbox` | `person`;
const scope = ref<Scope>(canShip.value ? `sandbox` : `person`);
const scopes = computed((): readonly PickerOption<Scope>[] => [
    { value: `sandbox`, label: t(`sandbox.messages.pair.asSandbox`), hint: t(`sandbox.messages.pair.asSandboxHint`) },
    { value: `person`, label: t(`sandbox.messages.pair.forMe`), hint: t(`sandbox.messages.pair.forMeHint`) },
]);

// The sandbox being paired, whose row spins while the rest wait.
const pairs = useOperations<{ id: string }>(`messages/pair`);
const pairing = computed(() => pairs.all.value.find((run) => run.state === `running`)?.tag);
const notice = computed(() => pairs.all.value.at(-1)?.failure);
const pair = (far: { readonly id: string; readonly name: string }): void => {
    if (pairs.busy.value) {
        return;
    }
    const ask = { far: { id: far.id, name: far.name }, scope: scope.value, here: { message: true }, there: { message: true } };
    const manages = canShip.value;
    const tooOld = t(`sandbox.messages.pair.tooOld`, { name: far.name });
    const current = sandboxScopeGuard();
    const failed = t(`sandbox.messages.pair.failed`, { name: far.name });
    void pairs.run(far.id, {
        tag: far.id,
        what: t(`sandbox.messages.pair.connect`),
        failed,
        task: async () => {
            const paired = await pairContact({
                me: () => api.me(),
                identity: () => api.identity(),
                pairAt: (id, request) => current() ? api.pairAt(id, request) : Promise.reject(new Error(failed)),
                paired: (answer) => current() ? api.paired(answer) : Promise.reject(new Error(failed)),
            }, ask, manages, { tooOld });
            await contactsChanged();
            return { id: paired.id };
        },
    });
};
watch(() => pairs.all.value.at(-1)?.value?.id, (id) => {
    if (id !== undefined) {
        emit(`open`, id);
    }
});
</script>

<template>
    <RowGroup v-if="pairable.length > 0" :label="t(`sandbox.messages.pair.yours`)" data-own-sandboxes>
        <template v-if="canShip" #actions>
            <Picker
                v-model="scope"
                :options="scopes"
                variant="ghost"
                :aria-label="t(`sandbox.messages.pair.speaksAs`)"
                :header="t(`sandbox.messages.pair.speaksAs`)"
                data-pair-scope
            />
        </template>
        <template v-if="notice" #lead>
            <Notice :of="notice" />
        </template>
        <Row
            v-for="{ sandbox, contact } in rows"
            :key="sandbox.id"
            lead="face"
            :title="sandbox.name"
            :description="contact === undefined ? farSandboxNote(sandbox) : contact.state === `blocked` ? t(`sandbox.messages.pair.blocked`) : t(`sandbox.messages.pair.already`)"
            :data-own-sandbox="sandbox.id"
        >
            <template #lead="{ mark }">
                <!-- A logo brings its own colour, on the card as the rail sits one; a sandbox with none is a face in its own colour,
                     or in the one the contact list beside it draws it in once it is a contact. -->
                <span v-if="sandbox.image" class="flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-card" :style="{ width: basePx(mark), height: basePx(mark) }">
                    <SandboxLogo :image="sandbox.image" :name="sandbox.name" />
                </span>
                <Avatar v-else :size="mark" :name="sandbox.name" v-bind="contact === undefined ? {} : { src: sandboxFace(contact.fingerprint) }" />
            </template>
            <template #control>
                <Button
                    v-if="contact === undefined"
                    :label="t(`sandbox.messages.pair.connect`)"
                    size="small"
                    tier="quiet"
                    :loading="pairing === sandbox.id"
                    :disabled="pairing !== undefined"
                    data-pair
                    @click="pair(sandbox)"
                />
                <Button v-else-if="contact.state !== `blocked`" :label="t(`sandbox.messages.pair.open`)" size="small" tier="quiet" @click="emit(`open`, contact.id)" />
            </template>
        </Row>
        <RowNote v-if="rows.length === 0" variant="empty">{{ t(`sandbox.messages.pair.noMatch`, { query: query.trim() }) }}</RowNote>
    </RowGroup>
    <RowNote v-else-if="othersHeld" variant="empty">{{ t(`sandbox.messages.pair.noOthers`) }}</RowNote>
</template>
