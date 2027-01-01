import { escapeRegExp } from "@intentic/base/escape";
import type { RunSettled } from "@intentic/extension-api";
import { isCiFixConversationId, latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import { CI_OWNER_STEP_MARK, CI_PUSHED_MARK, type CiFixPush, type CiOwnerStep } from "@intentic/sandbox-contract/schemas/ci";
import type { TranscriptRow } from "../daemon.js";
import { orElse, type Repair } from "../repair.js";
import type { OwnerStepKept } from "../repair-store.js";

/* WHAT A CI FIX AGENT'S CLOSING LINE SAYS: a step outside the repository, or (below) the commit it pushed itself.

   A STEP OUTSIDE THE REPOSITORY, the one ending of a CI fix that no commit is. A release publish refused for a field
   missing in a store's dashboard (v1.353.0, v1.401.0, v1.413.0) is fixed by a person in that dashboard and a re-run;
   asked to "fix it and commit", three agents each committed a docs line, the board read the landed docs as the fix,
   and the step itself sat in a transcript nobody was pointed at. The fix prompt (ci-fix.ts) asks an agent to open its
   final message with `Owner step: …` instead; this extension keeps that line per agent, heard as each of its fix agents'
   runs ends (`api.events.onRunSettled`), and the board shows it on the run. */

// Long enough for "where, what to paste, then re-run"; a paragraph past it is the transcript's. The fix prompt says it.
export const STEP_MAX = 600;

// Leading markdown an agent wraps a line in: emphasis, a list bullet, a quote.
const DECORATION = /^[\s>*_#-]*/;

/** The step a closing message names, or undefined when it names none: the line opening with the mark (any case,
 *  markdown around it allowed) and the lines after it up to the paragraph's end. */
export const ownerStepOf = (closing: string): string | undefined => {
    const lines = closing.split("\n");
    const mark = CI_OWNER_STEP_MARK.toLowerCase();
    const index = lines.findIndex((line) => line.replace(DECORATION, "").toLowerCase().startsWith(mark));
    if (index === -1) {
        return undefined;
    }
    const first = (lines[index] ?? "").replace(DECORATION, "").slice(CI_OWNER_STEP_MARK.length);
    const rest = lines.slice(index + 1);
    const end = rest.findIndex((line) => line.trim() === "");
    const paragraph = [first, ...(end === -1 ? rest : rest.slice(0, end))]
        .map((line) => line.replace(/\*\*/g, "").trim())
        .filter((line) => line !== "")
        .join(" ");
    if (paragraph === "") {
        return undefined;
    }
    return paragraph.length <= STEP_MAX ? paragraph : `${paragraph.slice(0, STEP_MAX - 1)}…`;
};

/* THE COMPUTERS A STEP WAITS ON (2026-12-09, device-return.ts): those it names, and those the turn that said it found
   not connected, each as it was away when the turn ended. One that comes back may make the step the agent's own. */

// What every peer door says of a computer holding no connection (the daemon's peers' `offline`), e.g. `"jurek" is not
// connected right now: the device is asleep, offline, or its agent isn't running.`
const UNREACHABLE = /"([^"\s]{1,128})" is not connected right now/gu;

/** Every computer `text` says is not connected, by the key the door named it by. */
const unreachableIn = (text: string): string[] => [...text.matchAll(UNREACHABLE)].flatMap(([, key]) => (key === undefined ? [] : [key]));

/** Whether `text` names the computer `key` as a word of its own, in any case: "on jurek," names jurek, and neither
 *  "jurek::wsl:Ubuntu" (a distro on it, another connection) nor "progress" (rog) does. */
const namesComputer = (text: string, key: string): boolean =>
    new RegExp(`(?<![\\w.-])${escapeRegExp(key)}(?![\\w-]|::)`, "iu").test(text);

// Every word a turn's rows hold: what was said, and what each call answered, a delegation's own calls included.
type Call = NonNullable<TranscriptRow["tools"]>[number];
const callTexts = (call: Call): string[] => [
    ...(call.content ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])),
    ...(call.children ?? []).flatMap(callTexts),
];
const rowTexts = (rows: readonly TranscriptRow[]): string[] => rows.flatMap((row) => [row.text, ...(row.tools ?? []).flatMap(callTexts)]);

/** The computers a step waits on that are away as the turn that said it ends, by connection key: each the step names,
 *  and each that turn found not connected (its rows, read from the daemon, else its closing alone), less every one the
 *  daemon's device list has connected now. A computer the step names that is connected is not what it waits on. */
const awayOf = async (
    repair: Pick<Repair, "daemon" | "logger">,
    settled: Pick<RunSettled, "conversationId" | "run" | "closing">,
    step: string,
): Promise<string[]> => {
    const where = { fixer: settled.conversationId };
    const rows = await orElse(repair, repair.daemon.latestTurn(settled.conversationId), [], "ci fix: the turn that ended on an owner step could not be read", where);
    const ran = rows.filter((row) => row.run === settled.run);
    const said = [settled.closing, ...rowTexts(ran.length > 0 ? ran : rows)].flatMap(unreachableIn);
    const devices = await orElse(repair, repair.daemon.devices(), [], "ci fix: the connected computers could not be listed for an owner step", where);
    const keys = devices.flatMap((device) => (device.hostId === undefined ? [] : [{ key: device.hostId, online: device.online === true }]));
    const connected = new Set(keys.filter(({ online }) => online).map(({ key }) => key.toLowerCase()));
    const named = keys.filter(({ key }) => namesComputer(step, key)).map(({ key }) => key);
    const away = new Map([...named, ...said].map((key) => [key.toLowerCase(), key]));
    return [...away].filter(([lower]) => !connected.has(lower)).map(([, key]) => key);
};

/** Whether a kept step waits on the computer `device`, by its connection key in any case. */
export const waitsOn = (kept: OwnerStepKept, device: string): boolean => (kept.away ?? []).some((key) => key.toLowerCase() === device.toLowerCase());

/** A CI fix agent's turn ended: keep the step it ended on, with the computers it waits on that are away now
 *  (device-return.ts), or let go of an earlier one when this turn names none. A turn stopped mid-way has not said its
 *  last word yet. (The event stream does not say a failed turn will run again by itself, which the daemon's own reading
 *  skipped; its re-run says its last word again.) */
export const ownerStepSettled = async (
    repair: Pick<Repair, "store" | "daemon" | "logger">,
    settled: Pick<RunSettled, "conversationId" | "run" | "closing" | "outcome">,
): Promise<void> => {
    if (settled.outcome === "stopped" || !isCiFixConversationId(settled.conversationId)) {
        return;
    }
    const step = ownerStepOf(settled.closing);
    await repair.store.ownerStep(settled.conversationId, step === undefined ? undefined : { step, at: Date.now(), away: await awayOf(repair, settled, step) });
};

/** Every step kept, as the board's runs read serves it. */
export const ownerSteps = async (repair: Pick<Repair, "store">): Promise<CiOwnerStep[]> =>
    Object.entries(await repair.store.ownerSteps()).map(([conversationId, { step, at }]) => ({ conversationId, step, at }));

/** The step standing on a failure, whose attempts share `base`: what its latest one's last turn ended on. */
export const stepStanding = async (repair: Pick<Repair, "store" | "daemon">, base: string): Promise<string | undefined> => {
    const latest = latestFixAttempt(base, await repair.daemon.roster());
    return latest === undefined ? undefined : (await repair.store.ownerSteps())[latest.agent.id]?.step;
};

/* A FIX ITS AGENT PUSHED ITSELF: main's (2026-12-04, the `pushFixes` setting), and any other branch's (2026-12-22, the
   `pushBranchFixes` setting). Its branch then holds nothing to land, so its card alone cannot tell a pushed fix from a
   turn that changed nothing; the fix prompt (ci-fix.ts) asks it to end its turn on `Pushed: <sha>`, and the backend keeps
   that commit, on main's failure and per agent, for the board, which says the run that commit sets off measures it. */

// A commit as git abbreviates or spells it whole, backticks allowed around it.
const SHA = /^[`'"]*([0-9a-f]{7,40})\b/i;

/** The commit a closing message says was pushed, or undefined when it names none: the last line opening with the mark
 *  (any case, markdown around it allowed) whose first word is a commit. */
export const pushedShaOf = (closing: string): string | undefined => {
    const mark = CI_PUSHED_MARK.toLowerCase();
    let found: string | undefined;
    for (const raw of closing.split("\n")) {
        const line = raw.replace(DECORATION, "").replace(/\*\*/g, "");
        if (!line.toLowerCase().startsWith(mark)) {
            continue;
        }
        const sha = SHA.exec(line.slice(CI_PUSHED_MARK.length).trim())?.[1];
        if (sha !== undefined) {
            found = sha.toLowerCase();
        }
    }
    return found;
};

/** A CI fix agent's turn ended: keep the commit it says it pushed, or let go of an earlier one when this turn names none. */
export const pushSettled = async (repair: Pick<Repair, "store">, settled: Pick<RunSettled, "conversationId" | "closing" | "outcome">): Promise<void> => {
    if (settled.outcome === "stopped" || !isCiFixConversationId(settled.conversationId)) {
        return;
    }
    const sha = pushedShaOf(settled.closing);
    await repair.store.push(settled.conversationId, sha === undefined ? undefined : { sha, at: Date.now() });
};

/** Every push kept, as the board's runs read serves it. */
export const fixPushes = async (repair: Pick<Repair, "store">): Promise<CiFixPush[]> =>
    Object.entries(await repair.store.pushes()).map(([conversationId, { sha, at }]) => ({ conversationId, sha, at }));
