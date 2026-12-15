import type { PopupState } from "../background/messages.js";
import { byId, show } from "./dom.js";

// The popup's tabs (2026-12-15): Sites, Sandboxes, Scripts while there are any, Activity and Settings, under what waits
// on the person, which stays above them whichever is open. Each tab button names its panel by id (popup.html).

const TABS = ["sites", "sandboxes", "scripts", "activity", "settings"] as const;
type Tab = (typeof TABS)[number];
const TAB_KEY = "intentic.popup.tab";

// The tab last opened, kept in this popup's own storage so the next opening starts where the person left it.
const rememberedTab = (): Tab => {
    const kept = localStorage.getItem(TAB_KEY);
    return TABS.find((tab) => tab === kept) ?? "sites";
};
let chosen: Tab = rememberedTab();
// Which tabs this state has: Scripts only while there are scripts, or a sandbox lets its agent write them.
let offered: ReadonlySet<Tab> = new Set(TABS);

const applyTab = (): void => {
    const open: Tab = offered.has(chosen) ? chosen : "sites";
    for (const name of TABS) {
        const control = byId<HTMLButtonElement>(`tab-${name}`);
        show(control, offered.has(name));
        control.setAttribute("aria-selected", String(name === open));
        control.tabIndex = name === open ? 0 : -1;
        show(byId(name), byId("tabs").hidden === false && name === open);
    }
};

const openTab = (next: Tab, focus = false): void => {
    chosen = next;
    localStorage.setItem(TAB_KEY, next);
    applyTab();
    byId("scroller").scrollTop = Math.min(byId("scroller").scrollTop, byId("tabs").offsetTop);
    if (focus) {
        byId(`tab-${next}`).focus();
    }
};

const count = (id: string, value: number, from = 1): void => {
    byId(id).textContent = value >= from ? String(value) : "";
};

export const renderTabs = (state: PopupState, scripts: boolean): void => {
    const tabbed = state.sandboxes.length > 0 || state.grants.length > 0;
    show(byId("tabs"), tabbed);
    byId("root").classList.toggle("tabbed", tabbed);
    offered = new Set(TABS.filter((name) => name !== "scripts" || scripts));
    count("count-sites", state.grants.length);
    count("count-sandboxes", state.sandboxes.length, 2);
    count("count-scripts", state.scripts.rows.length);
    show(byId("alarm-sandboxes"), !state.paused && state.sandboxes.some((sandbox) => sandbox.link === "closed"));
    show(
        byId("alarm-scripts"),
        state.scripts.rows.some((row) => row.stopped !== undefined || row.errors > 0),
    );
    applyTab();
};

export const wireTabs = (): void => {
    const bar = byId("tabs");
    bar.addEventListener("click", (event) => {
        const pressed = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tab]") : null;
        const name = TABS.find((each) => each === pressed?.dataset["tab"]);
        if (name !== undefined) {
            openTab(name);
        }
    });
    // The tablist's own keys: the arrows step through the tabs there are, Home and End go to either end.
    bar.addEventListener("keydown", (event) => {
        const there = TABS.filter((name) => offered.has(name));
        const at = there.indexOf(offered.has(chosen) ? chosen : "sites");
        const step = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: there.length - 1 }[event.key];
        if (step === undefined) {
            return;
        }
        event.preventDefault();
        openTab(there[(step + there.length) % there.length] ?? "sites", true);
    });
};
