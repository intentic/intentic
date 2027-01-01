<!-- One view on a <Stage>, for as long as it is the one shown. -->
<script setup lang="ts">
import { inject, onMounted, provide, ref } from "vue";
import { SCENE, type Scene } from "../../motion/scene.js";

const { scene, drawn } = defineProps<{ scene: Scene; drawn: (view: HTMLElement, scene: Scene) => void }>();

const el = ref<HTMLElement>();
const round = inject(SCENE, undefined);
// The scene it was made for, whatever its stage goes on to. A stage on a view nobody has seen is unseen with it.
const mine = scene;
provide(SCENE, {
    get isUnseen() {
        return mine.isUnseen || round?.isUnseen === true;
    },
    get seenAt() {
        return Math.max(mine.seenAt, round?.seenAt ?? Number.NEGATIVE_INFINITY);
    },
});
onMounted(() => el.value !== undefined && drawn(el.value, mine));
</script>

<template>
    <div ref="el"><slot /></div>
</template>
