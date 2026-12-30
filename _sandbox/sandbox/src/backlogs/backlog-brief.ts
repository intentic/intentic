import type { Backlog, BacklogItem } from "@intentic/sandbox-contract/schemas/backlogs";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { wrapOutsideContent } from "@intentic/base/outside-text";

// What one batch is asked: the backlog's own brief, the items, and the command that records what came of each. The items'
// words were written by whoever made them, so they go in as outside text.

const itemLines = ({ id, title, url, group, at, detail, note, tries }: BacklogItem): string =>
    [
        `- id: ${id}`,
        `  title: ${title}`,
        ...(group === undefined ? [] : [`  from: ${group}`]),
        `  date: ${utcDayOf(at)}`,
        ...(url === undefined ? [] : [`  link: ${url}`]),
        ...(detail === undefined ? [] : [`  detail: ${detail.replaceAll("\n", "\n    ")}`]),
        ...(note === undefined ? [] : [`  recorded before: ${note.replaceAll("\n", "\n    ")}`]),
        ...(tries > 0 ? ["  an earlier batch ended without recording it"] : []),
    ].join("\n");

export const batchBrief = ({ id, title, brief }: Pick<Backlog, "id" | "title" | "brief">, items: readonly BacklogItem[]): string => {
    // The owner's yes is the sandbox's own word, so it stands outside what others wrote.
    const approved = items.filter((item) => item.approved === true).map((item) => `\`${item.id}\``);
    return [
        brief,
        "",
        `## This batch: ${items.length} of "${title}"`,
        "",
        wrapOutsideContent(items.map(itemLines).join("\n"), { source: `backlog:${id}` }),
        ...(approved.length === 0 ? [] : ["", `The owner was asked about ${approved.join(", ")} and said yes: do what was asked.`]),
        "",
        "Record what came of each item as soon as you know it:",
        "",
        `    backlogs settle ${id} <item id> done|nothing|ask --why "<one line>"`,
        "",
        "`done`: it needed something, and that is finished. `nothing`: it needs nothing. `ask`: only the owner can decide, and the line is the question. An item left unrecorded comes back in a later batch.",
    ].join("\n");
};
