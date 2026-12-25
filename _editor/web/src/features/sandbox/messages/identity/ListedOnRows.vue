<script setup lang="ts">
import { sandboxScopeGuard } from "@intentic/extension-api";
import type { S2sListedOn } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { Button, Notice, Row, RowNote, StatusBadge } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { S2S_LISTED_ON } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import {
    listHere,
    listHereNotice,
    listHereServed,
    listedOnWords,
    type ListedOnWords,
    platformHost,
    platformName,
    thisPlatform,
    useListedOn,
    usePinIdentity,
} from "../../../../models/messages/listedOn";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import { useIdentityWrite } from "./useIdentityWrite";

// THE OTHER PLATFORMS THIS SANDBOX IS LISTED ON, under the Directory switch (contract: schemas/s2s-listing.ts): each by
// name, where its card stands there and what went wrong, with Remove, which withdraws the card. Where this app's platform
// is not the sandbox's home and is not both pinned to it and on its list, its row offers List here
// (models/messages/listedOn.ts), the way a sandbox attached before the attach lane listed it by itself gets here. The
// page's Simple side draws only what asks for something: a platform whose card failed or is hidden, and List here while
// the sandbox is listed, since the switch above then says it can be found and this app's own search would not find it.

const { listed } = defineProps<{ listed: boolean }>();

const t = useT();
const api = useMessagesApi();
const { active, activeSandboxId } = useSandbox();
const pin = usePinIdentity();
const { view } = useListedOn(true);
const { busy, notice, run } = useIdentityWrite(`platforms`);
const here = thisPlatform();
const advanced = usePageAdvanced();

interface Shown extends ListedOnWords {
    readonly platform: string;
    readonly name: string;
    readonly entry?: S2sListedOn;
}
const shownOf = (platform: string, entry: S2sListedOn | undefined): Shown => {
    const name = platformName(platform);
    return entry === undefined ? { platform, name } : { platform, name, entry, ...listedOnWords(entry) };
};

const home = computed(() => view.value?.home.platformId !== undefined && view.value.home.platformId === activeSandboxId.value);
const hereEntry = computed(() => view.value?.platforms.find((entry) => entry.platform === here));
const hereRow = computed((): Shown | undefined => {
    if (here === undefined || view.value === undefined || home.value || !listHereServed()) {
        return undefined;
    }
    return active.value?.identityPinned === true && hereEntry.value !== undefined ? undefined : shownOf(here, hereEntry.value);
});
const others = computed((): readonly Shown[] =>
    (view.value?.platforms ?? []).filter((entry) => hereRow.value === undefined || entry.platform !== here).map((entry) => shownOf(entry.platform, entry)),
);

const troubled = ({ badge }: Shown): boolean => badge?.tone === `danger` || badge?.tone === `warning`;
const shownOthers = computed(() => (advanced.value ? others.value : others.value.filter(troubled)));
const offersHere = computed(() => advanced.value || listed);

const listOnHere = (): void => {
    const id = activeSandboxId.value;
    if (here === undefined || id === undefined || busy.value !== undefined) {
        return;
    }
    const current = sandboxScopeGuard();
    const failed = t(`sandbox.messages.listing.platforms.listHereFailed`, { platform: platformName(here) });
    let outcome: Awaited<ReturnType<typeof listHere>> | undefined;
    void run(
        `here`,
        async () => {
            outcome = await listHere(id, here, {
                platforms: api.listingPlatforms,
                consent: (platform) => current() ? api.listingConsent(platform) : Promise.reject(new Error(failed)),
                remove: (host) => current() ? api.removeListingPlatform(host) : Promise.reject(new Error(failed)),
                pin,
            });
            if (current()) {
                await queryClient.invalidateQueries({ queryKey: S2S_LISTED_ON.of() });
            }
            if (outcome.kind !== `pinned` && outcome.kind !== `home`) {
                throw new Error(failed);
            }
            return undefined;
        },
        (error) => (outcome && listHereNotice(outcome, here)) ?? noticeFrom(error, failed),
        S2S_LISTED_ON,
        t(`sandbox.messages.listing.platforms.listHere`),
    );
};
// A card on its way to a directory or out of it is a wait, and its tag spins.
const moving = (shown: Shown): boolean => shown.entry?.state === `announcing` || shown.entry?.state === `withdrawing`;
const remove = (shown: Shown): Promise<boolean> =>
    run(`remove:${shown.platform}`, () => api.removeListingPlatform(platformHost(shown.platform)), t(`sandbox.messages.listing.platforms.removeFailed`, { platform: shown.name }), S2S_LISTED_ON);
</script>

<template>
    <Row
        v-for="shown in shownOthers"
        :key="shown.platform"
        icon="globe"
        :title="shown.name"
        :description="shown.problem"
        :data-listed-on="shown.platform"
        :data-listed-on-state="shown.entry?.state"
    >
        <template v-if="shown.badge" #meta>
            <StatusBadge
                :variant="shown.badge.tone"
                :icon="moving(shown) ? `spinner` : undefined"
                :spin="moving(shown)"
                :label="shown.badge.label"
                size="xs"
                data-listed-on-badge
            />
        </template>
        <template #control>
            <Button
                :label="t(`ui.action.remove`)"
                size="small"
                tier="quiet"
                tone="danger"
                :loading="busy === `remove:${shown.platform}`"
                :disabled="busy !== undefined || shown.entry?.state === `withdrawing`"
                data-listed-on-remove
                @click="remove(shown)"
            />
        </template>
    </Row>
    <Row
        v-if="hereRow && offersHere"
        icon="globe"
        :title="hereRow.name"
        :description="hereRow.problem ?? (hereRow.entry === undefined ? t(`sandbox.messages.listing.platforms.notHere`) : undefined)"
        :data-listed-on="hereRow.platform"
        :data-listed-on-state="hereRow.entry?.state"
        data-list-here
    >
        <template v-if="hereRow.badge" #meta>
            <StatusBadge
                :variant="hereRow.badge.tone"
                :icon="moving(hereRow) ? `spinner` : undefined"
                :spin="moving(hereRow)"
                :label="hereRow.badge.label"
                size="xs"
                data-listed-on-badge
            />
        </template>
        <template #control>
            <Button
                v-if="hereRow.entry"
                :label="t(`ui.action.remove`)"
                size="small"
                tier="quiet"
                tone="danger"
                :loading="busy === `remove:${hereRow.platform}`"
                :disabled="busy !== undefined || hereRow.entry.state === `withdrawing`"
                data-listed-on-remove
                @click="remove(hereRow)"
            />
            <Button
                :label="t(`sandbox.messages.listing.platforms.listHere`)"
                size="small"
                tier="accent"
                :loading="busy === `here`"
                :disabled="busy !== undefined"
                data-list-here-press
                @click="listOnHere"
            />
        </template>
    </Row>
    <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
</template>
