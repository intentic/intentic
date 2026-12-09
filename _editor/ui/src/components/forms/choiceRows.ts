/** One answer in a <ChoiceRows>: its title, and one line of what picking it means. */
export interface ChoiceRow<V extends string> {
    readonly value: V;
    readonly title: string;
    readonly note?: string | undefined;
    readonly disabled?: boolean | undefined;
}
