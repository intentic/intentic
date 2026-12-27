// One line of a mount table, as fstab(5) spells it; `mount -a --fstab` makes them in order.
export interface MountEntry {
    readonly source: string;
    readonly target: string;
    readonly type: "none" | "overlay";
    readonly options: string;
}

// fstab(5) separates fields by whitespace and reads octal escapes in each, so a path holding a space, tab, newline or
// backslash is spelled with them.
const fstabField = (value: string): string => value.replace(/[\\ \t\n]/gu, (char) => `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`);

export const fstabOf = (entries: readonly MountEntry[]): string =>
    `${entries.map((entry) => [fstabField(entry.source), fstabField(entry.target), entry.type, fstabField(entry.options), "0", "0"].join(" ")).join("\n")}\n`;
