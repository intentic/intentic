<!-- NO PAGE IN THE APP'S OWN TAB (OwnTab.vue): the one there was is done with, so its tab goes. The window comes up on this too,
     out of sight, for work the app parks for it. -->
<script setup lang="ts">
import { localHost } from "../../app/environments/localHost";

localHost().tab?.done();
</script>

<template>
    <div></div>
</template>
