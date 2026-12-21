<!-- THIS COMPUTER'S RAIL, UNROLLED ONTO EVERY SANDBOX (models/home/masterRail.ts `localRailUnrolled`): what a desktop
     window on a folder of this computer holds in its rail then, drawn inside the shell's one `nav` (LocalShell.vue), which
     plays the change (shell/rail/railMorph.ts) as the workspace's rail plays its own. The same tiles the workspace's
     unrolled rail wears (features/home/HomeSandboxes.vue): This computer first, lit, being the place on screen, then the
     account's sandboxes in the order the workspace last told the app, then Add sandbox. A press on This computer folds the
     rail back onto it, as a press on the selected sandbox's tile does there; a press on a sandbox opens the workspace on
     it through the app, as Alt+1…9 do, since this window reaches no sandbox's daemon, its rail unrolled as this one is
     (switcherPlace.ts `openFromFolder`): the sandbox lit among the others, nothing folded away. Its menu opens one or its
     settings.
     Each wears what it wore on the workspace's rail a moment before (components/rail/SandboxTileFace.vue): awake, its
     agents at work, what waits for the reader, as the workspace goes on reading them behind this window
     (models/home/useSandboxPresence.ts). Until 2026-12-21 the tiles here were bare, so a press on This computer took it all.
     The sections went into the bookmark at the rail's foot (LocalSectionPicker.vue).
     Until this window has had the account's own list, the tiles are the app's own record of what the workspace last
     listed (features/sandbox/gates/localRoster.ts, read before the window mounts; switcherPlace.ts `recordedUntilListed`):
     the first press on This computer from the workspace builds this window and swaps it in once its first screen is
     drawn, and the rail came up bare until 2026-11-29, every sandbox the workspace's rail had just shown gone and back a
     moment later. -->
<script setup lang="ts">
import type { SandboxSummary } from "@intentic/api-contract";
import { ContextMenu, type TooltipValue, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { useSandbox } from "../client/sandbox/useSandbox";
import { rowPlacement } from "../features/sandbox/overview/useSandboxPlacement";
import { recordedUntilListed, useFolderPlace } from "../features/sandbox/gates/switcherPlace";
import { presenceWords } from "../features/sandbox/gates/switcherRows";
import { sleepingOn } from "../client/sandbox/wake/sandboxAnswer";
import type { SandboxPresence } from "../client/sandbox/wake/sandboxPresence";
import SandboxTileFace from "../components/rail/SandboxTileFace.vue";
import { heldLocalRoster } from "../features/sandbox/gates/localRoster";
import { placementOfKind, type SandboxPlacement } from "../features/sandbox/overview/placement";
import { localRailUnrolled } from "../models/home/masterRail";
import { arrangedSandboxes } from "../models/home/sandboxOrder";
import { useSandboxPresence } from "../models/home/useSandboxPresence";
import { sandboxHubPath } from "../models/sandbox/sandboxNav";
import ViewBadgeChip from "../workbench/views/ViewBadgeChip.vue";

const t = useT();
const sandbox = useSandbox();
// Mounted at each unrolling, so the account's sandboxes are asked for again each time (switcherPlace.ts).
const place = useFolderPlace();
const presence = useSandboxPresence();

// A tile as this rail draws it, from a row of the platform's list or, before that has answered, of the app's record.
interface RailBox {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    readonly presence: SandboxPresence | undefined;
    /** How many cards wait for the reader there. */
    readonly needsYou: number;
    /** How it stands, where it runs, and whose it is when not the reader's: what the tooltip says under the name. */
    readonly note: string;
}

const fold = (): void => {
    localRailUnrolled.value = false;
};
const thisComputerTip = computed<TooltipValue>(() => ({ title: t(`sandbox.sandboxSwitcher.thisComputer`), note: t(`home.clickToFold`) }));

const joined = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);
const sharedWord = (shared: boolean, where: SandboxPlacement): string | undefined =>
    shared && where.kind !== `shared` ? t(`shared.shared`).toLocaleLowerCase() : undefined;
// The tile's half that is the same whichever list its row came from: `where` it runs, by the row's own word.
const boxOf = (row: Pick<RailBox, `id` | `name` | `image`>, where: SandboxPlacement, shared: boolean, machine?: string): RailBox => {
    const stands = presence.value.get(row.id);
    return {
        ...row,
        presence: stands?.presence,
        needsYou: stands?.needsYou ?? 0,
        note: joined([presenceWords(stands?.presence, { working: stands?.working, machine }), where.label, sharedWord(shared, where)]),
    };
};

const boxes = computed<readonly RailBox[]>(() => {
    const recording = recordedUntilListed();
    if (recording !== undefined) {
        return recording.map(({ id, name, image, place: kind, shared }) => boxOf({ id, name, image: image ?? null }, placementOfKind(kind), shared));
    }
    // A logo the record already drew stays that picture when the list lands, rather than loading again from its address.
    const thumbnails = new Map((heldLocalRoster.value?.sandboxes ?? []).map((entry) => [entry.id, entry.image]));
    return arrangedSandboxes(sandbox.sandboxes.value, place.arranged.value).map((box: SandboxSummary) => {
        const image = box.image === null || box.image === undefined ? null : (thumbnails.get(box.id) ?? box.image);
        return boxOf({ id: box.id, name: box.name, image }, rowPlacement(box), box.tier !== `owner`, sleepingOn(box));
    });
});
const labelOf = (box: RailBox): string =>
    joined([box.name, box.needsYou > 0 ? t(`home.otherSandboxes.needing`, { count: box.needsYou }, box.needsYou) : undefined, box.note]);

const openBox = (box: RailBox): void => void place.openFromFolder(box.id);
// Its settings in the hub this reader may open, known by the platform's row; a guest's is found out there otherwise.
const openSettings = (box: RailBox): void => {
    const guest = sandbox.sandboxes.value.find((row) => row.id === box.id)?.tier === `guest`;
    void place.openSettingsFromFolder(box.id, sandboxHubPath(guest));
};

// A tile's own menu, beside the rail at the tile's height, as Home's tiles open theirs: open it, or its settings. Never
// a reorder: this window can only wear the workspace's order, with no way to hand one back.
const tileMenu = ref<{ show: (event: Event) => void }>();
const menuBox = ref<RailBox>();
const tileMenuItems = computed<MenuItem[]>(() => {
    const box = menuBox.value;
    return box === undefined
        ? []
        : [
              { label: t(`ui.action.open`), command: () => openBox(box) },
              { label: t(`shared.settings`), command: () => openSettings(box) },
          ];
});
const openTileMenu = (event: MouseEvent, box: RailBox): void => {
    event.preventDefault();
    menuBox.value = box;
    const tile = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const rail = (tile?.closest(`nav`) ?? tile)?.getBoundingClientRect();
    const top = tile?.getBoundingClientRect().top;
    tileMenu.value?.show(rail === undefined || top === undefined ? event : new MouseEvent(`click`, { clientX: rail.right, clientY: top }));
};

const addLabel = computed(() => (place.signedOut.value ? t(`local.placeSwitcher.putAgentsToWork`) : t(`sandbox.words.addSandbox`)));
const addTip = computed<TooltipValue>(() =>
    place.signedOut.value ? { title: t(`local.placeSwitcher.putAgentsToWork`), note: t(`local.placeSwitcher.signInLead`) } : t(`sandbox.words.addSandbox`),
);
</script>

<template>
    <div role="group" :aria-label="t(`home.sandboxes`)" class="icon-rail-nav scrollbar-none flex flex-col items-center overflow-y-auto overscroll-contain">
        <button
            type="button"
            data-rail-key="place:this-computer"
            class="icon-rail-tile ui-row-select ui-row-select-horizontal ui-row-select-on flex shrink-0 items-center justify-center rounded-lg text-link"
            :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
            aria-current="true"
            v-tooltip.right="thisComputerTip"
            @click="fold"
        >
            <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <button
            v-for="box in boxes"
            :key="box.id"
            type="button"
            :data-rail-key="`sandbox:${box.id}`"
            data-rail-into="sandboxes"
            class="icon-rail-tile ui-row-select ui-row-select-horizontal relative flex shrink-0 items-center justify-center rounded-lg"
            :aria-label="labelOf(box)"
            v-tooltip.right="{ title: box.name, note: box.note }"
            @click="openBox(box)"
            @contextmenu="openTileMenu($event, box)"
        >
            <SandboxTileFace :image="box.image" :name="box.name" :presence="box.presence">
                <template #count>
                    <ViewBadgeChip :badge="box.needsYou > 0 ? { count: box.needsYou } : undefined" class="icon-rail-mark absolute right-0.5 top-0.5" />
                </template>
            </SandboxTileFace>
        </button>
        <button
            type="button"
            :class="ui.addTile(`icon-rail-tile shrink-0 rounded-lg hover:bg-overlay`)"
            data-rail-key="rail:add-sandbox"
            :aria-label="addLabel"
            v-tooltip.right="addTip"
            @click="place.addSandbox()"
        >
            <Icon name="box-plus" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <ContextMenu ref="tileMenu" :model="tileMenuItems" :min-width="11" />
    </div>
</template>
