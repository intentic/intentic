<!-- The cards of one group of a lane, each in the transition it comes and goes by; how a card looks is the slot's. -->
<script setup lang="ts" generic="Card extends { readonly agent: FleetAgent; readonly moving: boolean }">
import { cardKey } from "../../../models/fleet/board/childFold";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { CardComings } from "./view/cardComings";

// A COMPONENT FOR ITS `v-memo`. Vue keeps a list's memo in one place per spot in a template, so in the board's own
// template, whose lists lie inside its lanes and their groups, each group's cards were compared with the group's drawn
// before it, never matched, and every card was drawn again whenever anything on the board moved: a word typed into a
// chat, a tick of one running turn (2026-12-26). Each of these is one list, with a memo of its own.
//
// THE SLOT DRAWS FROM ITS `card` ALONE, and that is what the memo compares. Whatever else it read would be watched by
// every card's own render, and redraw them all.
defineProps<{
    cards: readonly Card[];
    /** Whether a card new to the lane plays its entrance. No part of the memo: one already in has no more use for it. */
    appear: boolean;
    /** How a card comes and goes (cardComings.ts), the same two hooks for as long as the board stands. */
    comings: CardComings;
}>();
defineSlots<{ default(props: { card: Card }): unknown }>();
</script>

<template>
    <!-- Keyed by box and id, since across sandboxes an id is not a card (a person's home conversation is named alike in every
         one). A card the lanes' own motion carries plays no transition. -->
    <Transition
        v-for="card in cards"
        :key="cardKey(card.agent)"
        v-memo="Object.values(card)"
        :css="false"
        :appear="appear && !card.moving"
        @enter="comings.enter"
        @leave="comings.leave"
    >
        <slot :card="card" />
    </Transition>
</template>
