<!-- Repositories as ticks, the panel a settings row's value opens: every one of them on the first line, each on a line of
     its own under it, found by name past a screenful. What else a line says of a repository (its size) is `#note`, and what
     the ticks come to together is `#foot`. -->
<script setup lang="ts">
import { Checkbox, SearchBar } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";

const t = useT();

const {
    repos,
    held,
    every,
    everyNote,
    nameOf = (repo: string): string => repo,
} = defineProps<{
    repos: readonly string[];
    /** The ones ticked. */
    held: readonly string[];
    /** Whether the answer is every repository, which a caller may store apart from a list that names them all. */
    every: boolean;
    /** What "every" covers past the ones listed. */
    everyNote?: string;
    /** What a repository is called here, for a list with the workspace's own in it ("root"); its path otherwise. */
    nameOf?: (repo: string) => string;
}>();
const emit = defineEmits<{ every: [on: boolean]; set: [repo: string, on: boolean] }>();
defineSlots<{ note?: (props: { repo: string }) => unknown; foot?: () => unknown }>();

// A list that fits the panel is read, not searched.
const SEARCHED = 8;
const words = ref(``);
const searching = computed(() => words.value.trim() !== ``);

// The folder quiet and the repository's own name in full ink, so a list with seven under one folder reads by the names.
const lines = computed(() =>
    repos.map((repo) => {
        const name = nameOf(repo);
        const cut = name.lastIndexOf(`/`) + 1;
        return { repo, name, folder: name.slice(0, cut), own: name.slice(cut) };
    }),
);
const found = computed(() => {
    const needle = words.value.trim().toLowerCase();
    return needle === `` ? lines.value : lines.value.filter((line) => line.name.toLowerCase().includes(needle));
});
const ticked = computed(() => new Set(held));

const LINE = `ui-row-select flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-content max-md:min-h-11`;
</script>

<template>
    <div class="flex min-h-0 flex-col md:w-80">
        <SearchBar
            v-if="repos.length > SEARCHED"
            v-model="words"
            clearable
            :placeholder="t(`sandbox.roleRunsOn.findRepository`)"
            :aria-label="t(`sandbox.roleRunsOn.findRepository`)"
        />
        <div class="flex min-h-0 flex-col p-1">
            <label v-if="!searching" :class="LINE">
                <Checkbox
                    binary
                    size="small"
                    :model-value="every"
                    :indeterminate="!every && held.length > 0"
                    @update:model-value="(on: unknown) => emit(`every`, on === true)"
                />
                <span class="min-w-0 flex-1 truncate font-medium" data-select-title>{{ t(`sandbox.roleForm.everyRepository`) }}</span>
                <span v-if="everyNote !== undefined" class="shrink-0 text-2xs text-subtle">{{ everyNote }}</span>
            </label>
            <ul
                v-if="found.length > 0"
                class="flex min-h-0 flex-col overflow-y-auto md:max-h-72"
                :class="searching ? `` : `mt-1 border-t border-line-subtle pt-1`"
            >
                <li v-for="line in found" :key="line.repo">
                    <label :class="LINE">
                        <Checkbox
                            binary
                            size="small"
                            :model-value="ticked.has(line.repo)"
                            @update:model-value="(on: unknown) => emit(`set`, line.repo, on === true)"
                        />
                        <span class="min-w-0 flex-1 truncate" v-tooltip.top.overflow="line.name" data-select-title
                            ><span v-if="line.folder !== ``" class="text-subtle">{{ line.folder }}</span
                            >{{ line.own }}</span
                        >
                        <slot name="note" :repo="line.repo" />
                    </label>
                </li>
            </ul>
            <p v-else-if="repos.length > 0" class="px-2 py-3 text-center text-2xs text-subtle">{{ t(`ui.pickerPanel.noMatches`) }}</p>
        </div>
        <slot name="foot" />
    </div>
</template>
