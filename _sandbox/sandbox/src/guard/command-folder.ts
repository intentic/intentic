import { resolve } from "node:path";
import { WORKTREES } from "../safety/shared-sandbox-hazards.js";
import type { CommandWhere, GuardSubject } from "./command-guard.js";

// THE FOLDER A COMMAND RUNS IN, one answer for everything the command gate (guard/command-guard.ts) does with it: what the
// judge is told, what the card shows, and what a yes is kept for.

// A command that starts by going somewhere absolute, which is what most agents write.
const GOES_FIRST = /^\s*cd\s+(?:"(\/[^"$`\\]*)"|'(\/[^']*)'|(\/[^\s;&|<>()$`"'\\*?[\]{}#]*))\s+&&/;
// What could still run where the shell stands after that `cd` failed. A redirect's `&` (`2>&1`) starts nothing.
const RUNS_ANYWAY = /[;\n]|\|\||(?<![&>])&(?![&>])/;

const goesTo = (program: string): string | undefined => {
    const match = GOES_FIRST.exec(program);
    return match === null || RUNS_ANYWAY.test(program.slice(match[0].length)) ? undefined : (match[1] ?? match[2] ?? match[3]);
};

/**
 * The folder one program runs in: the one a shell command goes to before anything else, else its call's own, read against
 * the turn's where relative, else the turn's; in one spelling, so `/work/a/` and `/work/a` are one yes. The first is what
 * keeps `cd /work/a && make deploy` one command to the shell that its first run left in /work/a. A script starts in the
 * turn's wherever the shell is, since the backend it runs on never follows a `cd` (execution/js-runtime.ts). Undefined
 * where none is known.
 */
export const commandFolder = (program: string, { language }: GuardSubject, where: CommandWhere | undefined, turn: string | undefined): string | undefined => {
    const named = language === "bash" ? (goesTo(program) ?? where?.cwd) : undefined;
    return turn === undefined ? named : resolve(turn, named ?? "");
};

/** The checkout a turn's folder is in, by its path under /history; undefined for one mounted at /work, or none. */
export const checkoutAt = (turn: string | undefined): string | undefined =>
    turn?.startsWith(`${WORKTREES}/`) === true ? turn.split("/", WORKTREES.split("/").length + 1).join("/") : undefined;
