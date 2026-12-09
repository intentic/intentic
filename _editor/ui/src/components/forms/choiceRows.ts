/** The size of the face a choice row leads with (`#lead`'s `mark`), one for every list of answers so their faces line up. */
export const CHOICE_MARK = 28;

/** One answer in a <ChoiceRows>: its title, and one line of what picking it means. */
export interface ChoiceRow<V extends string> {
    readonly value: V;
    readonly title: string;
    readonly note?: string | undefined;
    /** Who the answer suits, in a word or two beside the title ("Easiest", "Full control"): what a glance compares. */
    readonly tag?: string | undefined;
    readonly disabled?: boolean | undefined;
}
