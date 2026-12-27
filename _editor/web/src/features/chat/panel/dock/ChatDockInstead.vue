<!-- While the words in the box are an answer to the line over it: the press that makes them an ordinary message instead. -->
<script setup lang="ts">
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useDock } from "./dockSeats";

const t = useT();
const dock = useDock();
</script>

<template>
    <Button size="small" thumb tier="boring" data-dock-instead @click="dock?.letGo.value()">{{ t(`chat.dock.instead`) }}</Button>
</template>
