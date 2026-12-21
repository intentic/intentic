import type { AppJob } from "@intentic/sandbox-contract/schemas/native-apps";

/* WHAT AN AGENT IS TOLD WHEN THE OWNER PRESSES "ASK AN AGENT TO FIX IT" (2026-12-21): the failure as the source saw it,
   with its log, as the conversation's first message. The owner pressed for it, so these are their words for the
   agent's task; nothing here says how to work. Pure. */

// What of a job's log goes in: its end, where apt says what went wrong.
const LOG_TAIL = 6_000;

const tail = (log: string): string => {
    const trimmed = log.trim();
    return trimmed.length <= LOG_TAIL ? trimmed : `…${trimmed.slice(-LOG_TAIL)}`;
};

/** The task for a failed install or removal, with what it tried to install and its log. */
export const jobFixPrompt = (job: AppJob, what: string, log: string): string =>
    [
        `${job.op === "install" ? "Installing" : "Removing"} ${job.name} in this sandbox from the Apps view failed: ${job.error ?? "no reason was recorded"}`,
        "",
        what,
        "",
        "Its log:",
        "```",
        tail(log),
        "```",
        "",
        job.op === "install"
            ? `Get ${job.name} installed here so it opens on the sandbox desktop, and say what was wrong.`
            : `Get ${job.name} removed from this sandbox, and say what was wrong.`,
    ].join("\n");

/** The task for an installed app whose last open failed. */
export const openFixPrompt = (app: { readonly name: string; readonly problem: string }, what: string, log: string): string =>
    [
        `${app.name} is installed in this sandbox but did not open from the Apps view: ${app.problem}`,
        "",
        what,
        ...(log.trim() === "" ? [] : ["", "What it printed:", "```", tail(log), "```"]),
        "",
        `Make ${app.name} open on the sandbox desktop, and say what was wrong.`,
    ].join("\n");
