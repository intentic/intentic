import type { StripTab } from "../../../features/browsers/stripTab";

/** Those of `tabs` every word of `text` is said of, by their names or where they are. Pure. */
export const foundTabs = (tabs: readonly StripTab[], text: string): readonly StripTab[] => {
    const words = text.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
    return tabs.filter((tab) => {
        const said = `${tab.label} ${tab.note ?? ``}`.toLocaleLowerCase();
        return words.every((word) => said.includes(word));
    });
};
