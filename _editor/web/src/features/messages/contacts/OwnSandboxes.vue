<script setup lang="ts">
import { sandboxScopeGuard } from "@intentic/extension-api";
import { basePx, Button, Icon, Notice, Row, RowGroup, RowNote, Section, vTooltip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useTier } from "../../../client/sandbox/useTier";
import { farSandboxNote, pairableSandboxes } from "../../../components/ownSandboxes";
import { pairContact } from "../../../components/contactPairing";
import { directoryServed } from "../../../models/messages/directory";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { ownSandboxRows, ownToMeet } from "../../../models/messages/newContact";
import { useOperations } from "../../../workbench/operations/operations";
import { contactsChanged, useContacts } from "../../../models/messages/useMessages";
import OwnSandboxFace from "./OwnSandboxFace.vue";
import PairScopePick from "./PairScopePick.vue";

// THE READER'S OWN SANDBOXES, each a press from being a contact: the editor is signed in to both, so it carries each one's
// document to the other and both pin each other's key with no message crossing and no accept to wait for
// (contactPairing.ts). With nothing typed they are one line of faces, the ones not yet a contact and the last heard from
// first: known by sight, and most of the pane is for whom the reader does not know yet (DirectoryResults.vue). An
// account with a dozen filled the pane with rows of them until 2026-12-22. Typed, the ones the words name are rows, each
// with where it runs; one that already is a contact says so and opens the conversation instead. Who the pairing is for
// heads the list: the two sandboxes as themselves (a maintainer's, on both sides), or the reader's own route between the
// two, which anyone may make. Messages both ways to start; each side changes what the other may do on its own Contacts.

const props = defineProps<{
    /** What the pane's field holds: a name or an address keeps the rows that match it. */
    query: string;
}>();
const emit = defineEmits<{ open: [contact: string] }>();

const t = useT();
const api = useMessagesApi();
const { sandboxes, activeSandboxId } = useSandbox();
// The sandbox this list stands in, which is never offered as the other side.
const { canShip } = useTier();
const { contacts } = useContacts();

const pairable = computed(() => pairableSandboxes(sandboxes.value, activeSandboxId.value));
const rows = computed(() => ownSandboxRows(pairable.value, contacts.value, props.query));
const browsing = computed(() => props.query.trim() === ``);
const faces = computed(() => ownToMeet(pairable.value, contacts.value));
// One line where eight fit side by side: seven and the way to the rest, or all of them where they fit.
const LINE = 8;
const FACE = 40;
const all = ref(false);
const drawn = computed(() => (all.value || faces.value.length <= LINE ? faces.value : faces.value.slice(0, LINE - 1)));
const folded = computed(() => faces.value.length - drawn.value.length);
// Others the account holds that cannot be paired from here (one the reader does not manage, or with no address yet):
// what the empty list owes an explanation for.
const othersHeld = computed(() => sandboxes.value.some((sandbox) => sandbox.id !== activeSandboxId.value));

const scope = ref<`sandbox` | `person`>(canShip.value ? `sandbox` : `person`);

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
    <Section v-if="browsing && faces.length > 0" :label="t(`sandbox.messages.pair.yours`)" data-own-sandboxes="faces">
        <template v-if="canShip" #actions><PairScopePick v-model="scope" /></template>
        <Notice v-if="notice" class="mb-3" :of="notice" />
        <div class="grid grid-cols-4 gap-1 @lg:grid-cols-8">
            <button
                v-for="sandbox in drawn"
                :key="sandbox.id"
                type="button"
                class="ui-row-select flex min-w-0 flex-col items-center gap-2 rounded-lg px-1 py-2 disabled:cursor-default"
                :aria-label="t(`sandbox.messages.pair.connectTo`, { name: sandbox.name })"
                :aria-busy="pairing === sandbox.id"
                :disabled="pairing !== undefined"
                v-tooltip.bottom="[sandbox.name, farSandboxNote(sandbox)].filter((part) => part !== ``).join(` · `)"
                :data-own-sandbox="sandbox.id"
                @click="pair(sandbox)"
            >
                <span class="relative" :class="pairing !== undefined && pairing !== sandbox.id ? `opacity-50` : ``">
                    <OwnSandboxFace :sandbox="sandbox" :size="FACE" />
                    <!-- What the press does, on the face it does it to. -->
                    <span class="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-overlay text-3xs text-muted ring-2 ring-canvas">
                        <Icon :name="pairing === sandbox.id ? `spinner` : `plus`" :spin="pairing === sandbox.id" />
                    </span>
                </span>
                <span class="w-full truncate text-center text-2xs text-content">{{ sandbox.name }}</span>
            </button>
            <button v-if="folded > 0" type="button" class="ui-row-select flex min-w-0 flex-col items-center gap-2 rounded-lg px-1 py-2" data-own-all @click="all = true">
                <span class="flex items-center justify-center rounded-full bg-overlay text-xs font-medium text-muted tabular-nums" :style="{ width: basePx(FACE), height: basePx(FACE) }">+{{ folded }}</span>
                <span class="w-full truncate text-center text-2xs text-muted">{{ t(`sandbox.messages.pair.showAll`) }}</span>
            </button>
        </div>
    </Section>
    <RowGroup v-else-if="!browsing && pairable.length > 0 && (rows.length > 0 || !directoryServed())" :label="t(`sandbox.messages.pair.yours`)" data-own-sandboxes="rows">
        <template v-if="canShip" #actions><PairScopePick v-model="scope" /></template>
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
            <template #lead="{ mark }"><OwnSandboxFace :sandbox="sandbox" :size="mark" :contact="contact" /></template>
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
    <RowNote v-else-if="browsing && pairable.length === 0 && othersHeld" variant="empty">{{ t(`sandbox.messages.pair.noOthers`) }}</RowNote>
</template>
