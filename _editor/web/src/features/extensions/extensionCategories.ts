import type { ExtensionEntry } from "./useExtensionList";
import { t } from "@intentic/ui/i18n";

// What an extension is FOR (manifest.category, copied into its registry listing), the one grouping the Extensions page
// has: Installed's built-in half and Browse head their tiles with the same words, so an extension is looked for in the
// same place before and after it is installed. By purpose rather than by contribution kind, which clusters most
// extensions under one heading. Order is fixed and editorial, not alphabetical or by size. An unknown or undeclared
// category lands in `Other`.

export interface PurposeSection<T> {
    readonly id: string;
    readonly label: string;
    readonly entries: readonly T[];
}
export type ExtensionSection = PurposeSection<ExtensionEntry>;

/** The section for what declares nothing, or a category this build doesn't know; a real section, not a silent drop. */
export const OTHER = `other`;

const purposes = (): readonly { readonly id: string; readonly label: string }[] => [
    { id: `work`, label: t(`extensions.extensionCategories.workDelivery`) },
    { id: `workspace`, label: t(`shared.workspace`) },
    { id: `connections`, label: t(`extensions.extensionCategories.connections`) },
    { id: `knowledge`, label: t(`extensions.extensionCategories.knowledge`) },
    { id: `sandbox`, label: t(`extensions.extensionCategories.sandbox`) },
    { id: OTHER, label: t(`shared.other`) },
];

/** `items` under what each is for, in render order; empty sections are omitted so a filter doesn't leave a bare heading. */
export const sectionsBy = <T>(items: readonly T[], categoryOf: (item: T) => string | undefined): PurposeSection<T>[] => {
    const known = purposes();
    const idOf = (item: T): string => {
        const declared = categoryOf(item);
        return known.some((purpose) => purpose.id === declared) ? (declared ?? OTHER) : OTHER;
    };
    return known
        .map((purpose) => ({ ...purpose, entries: items.filter((item) => idOf(item) === purpose.id) }))
        .filter((section) => section.entries.length > 0);
};

export const sectionsOf = (entries: readonly ExtensionEntry[]): ExtensionSection[] =>
    sectionsBy(entries, (entry) => entry.extension.manifest.category);
