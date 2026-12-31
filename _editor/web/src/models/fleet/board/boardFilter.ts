import type { Ref } from "vue";

/** What the board is narrowed by, for the cards that are no agent's: its archive, and its search. */
export interface BoardFilter {
    readonly archive: () => boolean;
    readonly filter: { readonly active: Readonly<Ref<boolean>>; readonly needle: Readonly<Ref<string>>; readonly matchCase: Readonly<Ref<boolean>> };
}
