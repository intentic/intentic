import { charsOfTokens } from "@intentic/base/format";
import { LOCAL_DECISION_WINDOW } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { FILING_CHOICES } from "@intentic/sandbox-contract/schemas/filing";
import type { DownloadOrigin } from "@intentic/sandbox-contract/schemas/sends";
import { type DecisionAnswer, type DecisionAnswers, type DecisionQuestion, decisionPrompt, decisionReply, type DecisionRequest } from "../engines/decision.js";
import { type RoleAsk, UnusableAnswerError } from "../engines/role-answer.js";
import { DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { extOf, familyOf } from "./file-kinds.js";
import type { PlaceFolder } from "./folders.js";

/* WHICH FOLDER ONE FILE BELONGS IN, put to the sandbox's own decision model as one question whose answers are the folders,
   and `downloads` for none of them. Measured on d1 2B through this code (2026-12-29, 54 invented downloads, 31 of which had a
   folder): with a line on each folder it answered 22 of them at 0.8 or more and none of those wrongly, and 11 between 0.5 and
   0.8, 4 of them wrongly. So at SURE a file is moved; between LIKELY and SURE its folder is suggested. Without the page's
   title it was 21, one of them wrong. */

const SURE = 0.8;
const LIKELY = 0.5;

export interface JudgedFile {
    readonly name: string;
    readonly from?: DownloadOrigin | undefined;
    readonly page?: string | undefined;
    readonly opening?: string | undefined;
}

const QUESTION = "A file was just downloaded. Which folder of this person's does it belong in?";
const NOWHERE = "None of the other folders is clearly about this file: an installer, something personal or one-off, or anything uncertain";
// The folders' share of the window. Half, since names in Polish or German take a token for every two or three characters.
const OPTIONS_CHARS = Math.floor(charsOfTokens(LOCAL_DECISION_WINDOW) * 0.5);

const words = (text: string): ReadonlySet<string> =>
    new Set(
        text
            .normalize("NFD")
            .replace(/\p{M}/gu, "")
            .toLowerCase()
            .split(/[^\p{L}\p{N}]+/u)
            .filter((word) => word.length > 2),
    );

const hostOf = (from: DownloadOrigin | undefined): string => (from === undefined ? "" : from.kind === "web" ? (from.host ?? "") : (from.name ?? ""));

// How much there is for one folder before anything is asked: only what is asked about fits the window, and a folder of songs
// is no answer for a phone bill.
const closeness = (file: JudgedFile) => {
    const ext = extOf(file.name);
    const family = familyOf(ext);
    const said = words(`${file.name} ${hostOf(file.from)} ${file.page ?? ""} ${file.opening ?? ""}`);
    return (folder: PlaceFolder): number => {
        const shared = [...words(`${folder.path} ${folder.line ?? ""} ${folder.holds.join(" ")}`)].filter((word) => said.has(word)).length;
        const kind = folder.exts.has(ext) ? 2 : [...folder.exts].some((held) => familyOf(held) === family) ? 1 : 0;
        return shared * 2 + kind + (folder.line === undefined ? 0 : 1);
    };
};

const meaningOf = ({ line, holds }: PlaceFolder): string | null => {
    const parts = [...(line === undefined ? [] : [`${line.replace(/[.\s]+$/u, "")}.`]), ...(holds.length === 0 ? [] : [`Holds: ${holds.join(", ")}`])];
    return parts.length === 0 ? null : parts.join(" ");
};

const listed = (file: JudgedFile, folders: readonly PlaceFolder[]): readonly PlaceFolder[] => {
    const near = closeness(file);
    const ranked = folders.map((folder) => ({ folder, near: near(folder) })).toSorted((a, b) => b.near - a.near);
    let room = OPTIONS_CHARS;
    const kept = new Set<PlaceFolder>();
    for (const { folder } of ranked.slice(0, FILING_CHOICES)) {
        room -= folder.path.length + (meaningOf(folder)?.length ?? 0) + 8;
        if (room < 0) {
            break;
        }
        kept.add(folder);
    }
    return folders.filter((folder) => kept.has(folder));
};

const stateOf = ({ name, from, page, opening }: JudgedFile): string => {
    const host = hostOf(from);
    return [
        `FILE: ${name}`,
        ...(host === "" ? [] : [`FROM: ${host}`]),
        ...(page === undefined ? [] : [`PAGE: ${page}`]),
        ...(opening === undefined ? [] : [`IT BEGINS: ${opening}`]),
    ].join("\n");
};

/** The question for one file: the folders nearest to it, as many as the model can read at once. Pure. */
export const filingRequest = (file: JudgedFile, folders: readonly PlaceFolder[]): DecisionRequest => {
    const options: Record<string, string | null> = { [DOWNLOADS_FOLDER]: NOWHERE };
    for (const folder of listed(file, folders)) {
        options[folder.path] = meaningOf(folder);
    }
    return { state: stateOf(file), questions: { folder: { instructions: QUESTION, options } } };
};

const answerIn = (answers: DecisionAnswers): DecisionAnswer => {
    const answer = answers["folder"];
    if (answer === undefined) {
        throw new UnusableAnswerError("named no folder");
    }
    return answer;
};

/** The same question as the job's ask. Its words for a model that writes text are never sent: the job runs on none (contract `file-downloads`). */
export const filingAsk = (request: DecisionRequest): RoleAsk<DecisionAnswer> => {
    // SAFETY: filingRequest writes that one question.
    const question = request.questions["folder"] as DecisionQuestion;
    const reply = decisionReply(question);
    return {
        prompt: decisionPrompt(request.state, question),
        answer: {
            what: reply.what,
            read: (text) => ({ choice: reply.read(text) ?? DOWNLOADS_FOLDER, probability: 0 }),
            unusable: () => undefined,
        },
        decision: { request, read: answerIn },
    };
};

export interface Verdict {
    readonly folder: string;
    readonly sure: boolean;
}

/** What an answer comes to: a folder, sure or likely, or none. Pure. */
export const verdictOf = ({ choice, probability }: DecisionAnswer): Verdict | undefined =>
    choice === DOWNLOADS_FOLDER || probability < LIKELY ? undefined : { folder: choice, sure: probability >= SURE };
