import { describeCall } from "../background/activity.js";
import type { PopupState } from "../background/messages.js";
import type { ActivityEntry } from "../background/store.js";
import { byId, h, icon, sandboxFace } from "./dom.js";
import { sandboxLabel } from "./sandboxes-section.js";
import { when } from "./times.js";

// The popup's Activity tab: what the agents did in this browser, a sentence per call, newest first.

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

// An entry as a sentence. Entries written before activity.ts hold the call's JSON and its failure in one string,
// `{"ref":"e9"} — refused: …`, cut at 300 characters; those are read back through the same sentences when they parse.
const sentence = (entry: ActivityEntry): { text: string; note: string | undefined; raw: boolean } => {
    if (entry.tool === "owner") {
        return { text: `You ${lowerFirst(entry.detail)}`, note: undefined, raw: false };
    }
    if (entry.note !== undefined || !entry.detail.startsWith("{")) {
        return { text: upperFirst(entry.detail), note: entry.note, raw: false };
    }
    const cut = entry.detail.indexOf("} — ");
    const json = cut === -1 ? entry.detail : entry.detail.slice(0, cut + 1);
    const note = cut === -1 ? undefined : entry.detail.slice(cut + 4);
    try {
        const args = JSON.parse(json) as Record<string, unknown>;
        // The old record kept a fill's length as "<86 characters>"; describeCall counts the text it is given.
        const typed = /^<(\d+) characters>$/.exec(String(args["text"] ?? ""));
        return { text: describeCall(entry.tool, typed === null ? args : { ...args, text: "x".repeat(Number(typed[1])) }), note, raw: false };
    } catch {
        // Cut mid-value at 300 characters, so it no longer parses: shown as it was written, which is what it said.
        return { text: `${entry.tool} ${json}`, note, raw: true };
    }
};

// The line's words, led by whose agent it was once several sandboxes share this browser: that sandbox's face, its name
// in the tooltip. A connection's line names its sandbox already.
const entryText = (state: PopupState, entry: ActivityEntry, text: string, raw: boolean): HTMLElement => {
    const line = h("span", { class: raw ? "text raw" : "text", title: text });
    if (state.sandboxes.length > 1 && entry.sandbox !== undefined && entry.tool !== "connection") {
        const from = sandboxLabel(state, entry.sandbox);
        const paired = state.sandboxes.find((each) => each.url === entry.sandbox);
        line.title = `${from}: ${text}`;
        line.append(sandboxFace(paired ?? { name: from }, { tiny: true }));
    }
    line.append(h("span", { text }));
    return line;
};

export const renderActivity = (state: PopupState): void => {
    // Every action kept (the last 200, store.ts): the tab is the history's own, so nothing is folded behind a "more".
    const rows = state.log.map((entry) => {
        const { text, note, raw } = sentence(entry);
        const kind = entry.tool === "owner" ? "you" : entry.tool === "connection" ? "sys" : entry.ok ? "ok" : "bad";
        // A tick for a call that worked, a cross for one that did not, and a dot for what you or the link did.
        const sign = kind === "ok" ? icon("done") : kind === "bad" ? icon("failed") : h("span", { class: "pip" });
        const row = h("li", { class: kind }, h("span", { class: "sign" }, sign), entryText(state, entry, text, raw), when(entry.at, true));
        if (!entry.ok && note !== undefined && note !== "") {
            // The refusal's first sentence is the fact ("Not allowed on mail.google.com."); the rest is advice written
            // for the agent, kept in the tooltip.
            row.append(h("span", { class: "note-line", text: upperFirst(note.split(/(?<=\.)\s/)[0] ?? note), title: note }));
        }
        return row;
    });
    if (rows.length === 0) {
        rows.push(
            h(
                "li",
                { class: "sys" },
                h("span", { class: "sign" }, h("span", { class: "pip" })),
                h("span", { class: "text", text: "Nothing yet. What the agent does here shows up as it happens." }),
            ),
        );
    }
    byId("log").replaceChildren(...rows);
};
