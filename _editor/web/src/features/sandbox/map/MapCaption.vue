<script setup lang="ts">
import { Avatar, BrandMark, Icon, RoleFace, ui } from "@intentic/ui";
import { formatList } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import ProviderLogo from "../../../parts/providers/ProviderLogo.vue";
import { identityHue } from "../../../lib/identityHue";
import { editPath, editWords, GROUP_ICONS, groupLabel, nodeDetail, nodeLabel, type RoleName, principalLine, principalPath } from "./mapWords";
import { bundleId, type Focus, type Lighting } from "./reachLighting";
import { isGround, type MapNode, type Principal, type ReachMap } from "./reachModel";
import MapHint from "./MapHint.vue";

// WHAT THE MAP IS SAYING RIGHT NOW, IN ONE LINE. Lines and edges show a reach; this says it, so nobody has to count them
// to know that Jo sees the whole workspace and acts only through Maya, or that nothing that gets in reaches the VPN. With
// nothing in focus it says how to read the map (MapHint). Drawn in the map's bar (MapBar.vue), one line high whatever it
// says; what does not fit is in its tooltip, and the group blocks carry the counts. On a phone it is a card at the screen's
// foot instead (`foot`, SandboxMap.vue), which says all of it over as many lines as that takes.

const t = useT();

const {
    map,
    focus,
    lighting,
    pinned,
    roleName,
    foot = false,
} = defineProps<{
    map: ReachMap;
    focus: Focus | undefined;
    lighting: Lighting | undefined;
    pinned: boolean;
    roleName: RoleName;
    /** Who or what and the close on the first line, then the reach in full, then the way to change it. */
    foot?: boolean;
}>();
defineEmits<{ clear: [] }>();

const split = computed(() => map.ground.length > 1);
const principal = computed(() => (focus?.kind === `principal` ? map.principals.find((entry) => entry.id === focus.id) : undefined));
const node = computed(() => (focus?.kind === `node` ? map.nodes.get(focus.id) : undefined));
// A folded block in focus: a group, or the box's secrets.
const bundle = computed(() => {
    if (focus?.kind !== `node` || !focus.id.startsWith(`bundle:`)) {
        return undefined;
    }
    if (focus.id === bundleId(`secrets`)) {
        return { label: t(`sandbox.sandboxMap.secrets`), icon: `key` as const, count: map.secrets.length };
    }
    const group = map.groups.find((entry) => bundleId(entry.key) === focus.id);
    return group === undefined ? undefined : { label: groupLabel(group.key), icon: GROUP_ICONS[group.key], count: group.nodes.length };
});

const wholeWorkspace = (who: Principal, how: `edit` | `see`): boolean =>
    map.ground.every((ground) => who.reach.get(ground.id) === how || (how === `see` && who.reach.get(ground.id) === `edit`));

// Where a principal works: the whole workspace, the folders they edit and the ones they only read, or none.
const workspaceLine = (who: Principal): string => {
    if (wholeWorkspace(who, `edit`)) {
        return t(`sandbox.sandboxMap.editsAll`);
    }
    if (wholeWorkspace(who, `see`) && !map.ground.some((ground) => who.reach.get(ground.id) === `edit`)) {
        return t(`sandbox.sandboxMap.seesAll`);
    }
    const names = (how: `edit` | `see`): string[] =>
        map.ground.filter((ground) => who.reach.get(ground.id) === how).map((ground) => nodeLabel(ground, split.value));
    const parts = [
        ...(names(`edit`).length > 0 ? [t(`sandbox.sandboxMap.editsFolders`, { folders: formatList(names(`edit`)) })] : []),
        ...(names(`see`).length > 0 ? [t(`sandbox.sandboxMap.seesFolders`, { folders: formatList(names(`see`)) })] : []),
    ];
    return parts.length === 0 ? t(`sandbox.sandboxMap.seesNothing`) : parts.join(`. `);
};

// The narrowing a principal's outward reach comes with, if any.
const throughLine = (who: Principal): string | undefined => {
    const outward = [...who.reach.entries()].filter(([id]) => !isGround(id) && !id.startsWith(`role:`));
    if (who.status === `inert`) {
        return undefined;
    }
    if (outward.length === 0) {
        return t(`sandbox.sandboxMap.noAgents`);
    }
    if (who.kind === `token` && who.scope === `editor`) {
        return t(`sandbox.sandboxMap.oneConversation`);
    }
    if (who.kind === `contact` && who.grants?.task !== undefined && who.grants.task.actsAs === undefined) {
        return t(`sandbox.sandboxMap.noAccounts`);
    }
    if (!outward.some(([, how]) => how === `through`)) {
        return undefined;
    }
    const worn = map.roles.filter((card) => who.reach.has(card.id)).map((card) => card.label);
    return t(`sandbox.sandboxMap.onlyThrough`, { roles: formatList(worn) });
};

const summary = computed(() => {
    const who = principal.value;
    if (who === undefined) {
        return ``;
    }
    const through = throughLine(who);
    return through === undefined ? workspaceLine(who) : `${workspaceLine(who)}. ${through}`;
});

// Who reaches the focused thing, as the lighting already worked it out.
const holders = computed(() => map.principals.filter((entry) => lighting?.principals.has(entry.id) === true));
const holderLine = computed(() => {
    if (holders.value.length === 0) {
        return t(`sandbox.sandboxMap.reachedByNobody`);
    }
    const names = formatList(holders.value.map((who) => (who.self === true ? t(`sandbox.sandboxMap.you`) : who.label)));
    const counts = { count: holders.value.length, total: map.principals.length, names };
    return bundle.value === undefined ? t(`sandbox.sandboxMap.reachedBy`, counts) : t(`sandbox.sandboxMap.reachedInBundle`, counts);
});
const nodePath = computed(() => (node.value === undefined ? undefined : editPath(node.value)));
// The reach itself: cut on the bar's one line, whole on a line of its own in the card.
const reachLook = computed(() => [`text-xs text-subtle`, foot ? `order-1 basis-full` : `min-w-0 truncate`]);
const nameLook = computed(() => [`text-sm font-medium text-content`, foot ? `min-w-0 flex-1 wrap-anywhere` : `max-w-64 shrink-0 truncate`]);
const changeLook = computed(() => [`shrink-0`, foot ? `order-2` : `ml-auto`]);
const markOf = (entry: MapNode): string => entry.icon ?? `folder`;
</script>

<template>
    <template v-if="principal !== undefined">
        <Avatar v-if="principal.kind === `person`" :size="20" :name="principal.label" :hue="identityHue(principal.label)" />
        <span v-else class="flex size-5 shrink-0 items-center justify-center rounded-md bg-overlay text-2xs text-muted"
            ><Icon :name="principal.kind === `token` ? `key` : `link`"
        /></span>
        <span :class="nameLook">{{ principal.label }}</span>
        <span class="text-xs text-muted" :class="foot ? `order-1 basis-full` : `shrink-0`">{{ principalLine(principal, roleName) }}</span>
        <span v-if="summary" :class="reachLook" :title="summary">{{ summary }}</span>
        <RouterLink :to="principalPath(principal)" :class="[ui.textButton(), changeLook]">{{ t(`sandbox.sandboxMap.changeAccess`) }}</RouterLink>
    </template>

    <template v-else-if="bundle !== undefined">
        <span class="flex size-5 shrink-0 items-center justify-center rounded-md bg-overlay text-2xs text-muted"><Icon :name="bundle.icon" /></span>
        <span class="shrink-0 text-sm font-medium text-content">{{ bundle.label }}</span>
        <span class="text-xs tabular-nums text-muted" :class="foot ? `flex-1` : `shrink-0`">{{ bundle.count }}</span>
        <span :class="reachLook" :title="holderLine">{{ holderLine }}</span>
    </template>

    <template v-else-if="node !== undefined">
        <RoleFace v-if="node.kind === `role`" :role="{ id: node.ref ?? node.id, label: node.label }" :size="20" />
        <span v-else-if="node.kind === `model` && node.provider !== undefined" class="flex size-5 shrink-0 items-center justify-center text-sm text-content">
            <ProviderLogo :provider="node.provider" />
        </span>
        <BrandMark v-else :size="20" :name="nodeLabel(node, split)" :logo="node.logo" :icon="markOf(node)" />
        <span :class="nameLook">{{ nodeLabel(node, split) }}</span>
        <span v-if="node.state ?? nodeDetail(node)" class="text-xs text-muted" :class="foot ? `order-1 basis-full` : `max-w-48 shrink-0 truncate`">{{ node.state ?? nodeDetail(node) }}</span>
        <span :class="reachLook" :title="holderLine">{{ holderLine }}</span>
        <RouterLink v-if="nodePath !== undefined" :to="nodePath" :class="[ui.textButton(), changeLook]">{{ editWords(node) }}</RouterLink>
    </template>

    <MapHint v-else />

    <button
        v-if="pinned"
        type="button"
        :class="ui.iconButton()"
        class="shrink-0"
        :aria-label="t(`sandbox.sandboxMap.clear`)"
        :title="t(`sandbox.sandboxMap.clear`)"
        @click="$emit(`clear`)"
    >
        <Icon name="times" />
    </button>
</template>
