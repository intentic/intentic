<!-- THE GLASS THE DOCK IS MADE OF: what is behind it, blurred and brighter, with light along its upper edge. Its corners go
     with the ones of what stands in it. -->
<template>
    <div class="dock-glass"><slot /></div>
</template>

<style scoped>
.dock-glass {
    --dock-rim: rgb(255 255 255 / 0.55);
    border-radius: 21px;
    background: linear-gradient(rgb(255 255 255 / 0.34), rgb(255 255 255 / 0.16)), color-mix(in oklab, var(--color-canvas) 26%, transparent);
    -webkit-backdrop-filter: blur(26px) saturate(1.7);
    backdrop-filter: blur(26px) saturate(1.7);
    box-shadow:
        inset 0 1px 0 var(--dock-rim),
        inset 0 0 0 1px rgb(255 255 255 / 0.2),
        0 0 0 1px rgb(0 0 0 / 0.08),
        0 10px 26px -10px rgb(0 0 0 / 0.4);
}

:root[data-mode="dark"] .dock-glass {
    --dock-rim: rgb(255 255 255 / 0.24);
    background: linear-gradient(rgb(255 255 255 / 0.13), rgb(255 255 255 / 0.05)), color-mix(in oklab, var(--color-canvas) 34%, transparent);
    box-shadow:
        inset 0 1px 0 var(--dock-rim),
        inset 0 0 0 1px rgb(255 255 255 / 0.08),
        0 0 0 1px rgb(0 0 0 / 0.4),
        0 10px 26px -10px rgb(0 0 0 / 0.7);
}

/* With no picture under it, there is nothing for glass to show. */
:root:not([data-wallpaper]) .dock-glass {
    background: var(--color-card);
}

@media (prefers-reduced-transparency: reduce) {
    .dock-glass {
        background: var(--color-card) !important;
        -webkit-backdrop-filter: none;
        backdrop-filter: none;
    }
}
</style>
