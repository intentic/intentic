import type { LocalBrowserSide, LocalBrowserTab } from "@intentic/web/local-host";

/* TABS SIDE BY SIDE, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/tabs.rs): which stand together, as the app keeps
   them. Pure. */

type Tabs = readonly LocalBrowserTab[];

export const splitOf = (tabs: Tabs, id: number | null): Tabs => {
    const tab = tabs.find((one) => one.id === id);
    if (tab === undefined) {
        return [];
    }
    return tab.split === undefined ? [tab] : tabs.filter((one) => one.split === tab.split);
};

// Equal again whenever another comes to it or leaves, and none of one that is left alone.
const evened = (tabs: Tabs, split: number): Tabs => {
    const count = tabs.filter((tab) => tab.split === split).length;
    return tabs.map((tab) => {
        if (tab.split !== split) {
            return tab;
        }
        const { split: _split, share: _share, ...rest } = tab;
        return count < 2 ? rest : { ...rest, split };
    });
};

/** Out of its split, to place `to` of the strip without it, or on the side of the ones that stay in it that it was on. */
export const parted = (tabs: Tabs, id: number, to?: number): Tabs => {
    const tab = tabs.find((one) => one.id === id);
    if (tab?.split === undefined) {
        return tabs;
    }
    const { split, share: _share, ...alone } = tab;
    const others = tabs.filter((one) => one.id !== id);
    const isFirst = tabs.find((one) => one.split === split)?.id === id;
    const beside = isFirst ? others.findIndex((one) => one.split === split) : others.findLastIndex((one) => one.split === split) + 1;
    return evened(others.toSpliced(to ?? beside, 0, alone), split);
};

/** Its split undone, or with a number for them, only the ones from it on are a split of their own. */
export const separated = (tabs: Tabs, id: number, own?: number): Tabs => {
    const its = splitOf(tabs, id);
    const split = its[0]?.split;
    if (split === undefined) {
        return tabs;
    }
    const goes = own === undefined ? its : its.slice(its.findIndex((one) => one.id === id));
    const next = tabs.map((tab, at): LocalBrowserTab => (goes.includes(tab) ? { ...tab, split: own ?? -1 - at } : tab));
    return [split, ...new Set(next.map((tab) => tab.split))].reduce<Tabs>((now, one) => (one === undefined ? now : evened(now, one)), next);
};

export const broughtBeside = (tabs: Tabs, id: number, by: number, side: LocalBrowserSide, next: () => number): Tabs => {
    const there = splitOf(tabs, by);
    const isIn = there.some((tab) => tab.id === id);
    if (id === by || there.length === 0 || (!isIn && there.length === 3)) {
        return tabs;
    }
    const split = there[0]?.split ?? next();
    const own = (isIn ? tabs : parted(tabs, id)).find((tab) => tab.id === id);
    const others = (isIn ? tabs : parted(tabs, id)).filter((tab) => tab.id !== id).map((tab) => (tab.id === by ? { ...tab, split } : tab));
    const at = others.findIndex((tab) => tab.id === by) + (side === `left` ? 0 : 1);
    return own === undefined ? tabs : evened(others.toSpliced(at, 0, { ...own, split }), split);
};

/** The pinned ones first, with whatever stands beside one of them. */
export const led = (tabs: Tabs): Tabs => {
    const leads = (tab: LocalBrowserTab): boolean => splitOf(tabs, tab.id).some((one) => one.pinned === true);
    return [...tabs.filter(leads), ...tabs.filter((tab) => !leads(tab))];
};

/** With all that stand with it, after `to` of the others. */
export const moved = (tabs: Tabs, id: number, to: number): Tabs => {
    const own = splitOf(tabs, id);
    return tabs.filter((tab) => !own.includes(tab)).toSpliced(to, 0, ...own);
};

export const gone = (tabs: Tabs, id: number): Tabs => parted(tabs, id).filter((tab) => tab.id !== id);
