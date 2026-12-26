import type { StripTab } from "../../../features/browsers/stripTab";
import { foundTabs } from "./foundTabs";

const tab = (id: string, label: string, note?: string): StripTab => ({ id, label, note, icon: `globe`, closable: true, pinned: false });

it(`finds a tab by every word of what is typed, in its name or where it is`, () => {
    const tabs = [tab(`a`, `Pull requests`, `github.com`), tab(`b`, `Shop`, `Agents`), tab(`c`, `New tab`)];
    const found = (text: string): string[] => foundTabs(tabs, text).map(({ id }) => id);
    expect([found(``), found(`GITHUB pull`), found(`agents`), found(`pull shop`)]).toEqual([[`a`, `b`, `c`], [`a`], [`b`], []]);
});
