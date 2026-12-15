<!-- One person's card (PersonCard.vue) before the roster is read: the avatar and two lines, each bar in a box of its line's height so the card stands as tall as one with an address and a line. Drawn by the roster's own wait and by People's outline (AccessPeopleOutline.vue). -->
<template>
    <div class="flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5" aria-hidden="true">
        <span class="skeleton block size-8 shrink-0 rounded-full" />
        <span class="flex min-w-0 flex-1 flex-col">
            <span class="flex h-[1lh] items-center text-sm"><span class="skeleton block h-3.5 w-32 max-w-full" /></span>
            <span class="flex h-[1lh] items-center text-xs"><span class="skeleton block h-2.5 w-16 max-w-full" /></span>
        </span>
    </div>
</template>
