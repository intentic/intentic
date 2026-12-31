/** A contact's second line in the list: what about it needs a look, or the last thing said. */
export interface RowLine {
    /** What kind of line it is, said ahead of it. */
    readonly lead?: string;
    readonly text: string;
    readonly tone: `danger` | `warning` | `link` | ``;
}
