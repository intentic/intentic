import type { HostReport } from "@intentic/api-contract";
import { escapeHtml } from "@intentic/base/escape";
import { homePath, insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Config } from "../../config.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../../durations.js";
import { linkEmail, type Mail } from "../../mail.js";
import type { SilentComputer } from "./silence-verdict.js";

/* WHAT AN OWNER IS TOLD of a sandbox that went silent and of its return: what is known, in plain words, and where to go.
 * Several sandboxes lost with one computer are one message. Pure. */

export interface SilentSandbox {
    readonly id: string;
    readonly name: string;
}

export interface SilenceNews {
    readonly tellId: string;
    readonly sandboxes: readonly SilentSandbox[];
    // The computer's own name; undefined for a machine of ours, and where no copy ever named one.
    readonly host: string | undefined;
    readonly computer: SilentComputer;
    readonly forMs: number;
    readonly was?: `restart` | `update`;
    // The computer that would take over, when its owner named one.
    readonly second?: string;
    // What `ic` on the computer last found of it, when it answers.
    readonly report?: HostReport;
}

export interface ReturnNews {
    readonly tellId: string;
    readonly sandboxes: readonly SilentSandbox[];
    readonly awayMs: number;
    // Named when it came back on another computer than the one it was lost on, with how long before the loss the backup was
    // taken that it runs from there.
    readonly nowOn?: { readonly host: string; readonly backupAgeMs?: number };
}

export interface Words {
    readonly title: string;
    readonly body: string;
    // Where it opens, inside the app.
    readonly path: string;
}

const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? `` : `s`}`;

/** A span as a person says it: minutes up to an hour, then hours and minutes, then days and hours. */
export const spanOf = (ms: number): string => {
    const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
    if (minutes < 60) {
        return plural(minutes, `minute`);
    }
    if (ms < DAY_MS) {
        const rest = minutes % 60;
        return `${plural(Math.floor(minutes / 60), `hour`)}${rest === 0 ? `` : ` ${plural(rest, `minute`)}`}`;
    }
    const hours = Math.round(ms / HOUR_MS);
    const rest = hours % 24;
    return `${plural(Math.floor(hours / 24), `day`)}${rest === 0 ? `` : ` ${plural(rest, `hour`)}`}`;
};

const namesOf = (sandboxes: readonly SilentSandbox[]): string => sandboxes.map((sandbox) => `"${sandbox.name}"`).join(`, `);

/** The sandbox's own page, which says how it stands while it cannot be reached. */
const pathOf = (sandboxId: string): string => insidePath(sandboxId, page.sandboxSettings());

const pageOf = (sandboxes: readonly SilentSandbox[]): string => (sandboxes.length === 1 && sandboxes[0] !== undefined ? pathOf(sandboxes[0].id) : homePath());

const sinceWords = (news: SilenceNews): string => {
    const span = spanOf(news.forMs);
    if (news.was === `update`) {
        return `It was updating ${span} ago and has not come back.`;
    }
    return news.was === `restart` ? `It was restarting ${span} ago and has not come back.` : `Nothing has reached it for ${span}.`;
};

const computerWords = (news: SilenceNews): string => {
    const it = news.host === undefined ? `Its computer` : `Its computer, ${news.host},`;
    switch (news.computer) {
        case `gone`:
            return `${it} is not answering either.`;
        case `answers`:
            return `${it} is on and answers, but the sandbox does not.`;
        case `ours`:
            return `It runs on our servers, which are up, so it may need a restart.`;
        default:
            news.computer satisfies never;
            return ``;
    }
};

export const silenceWords = (news: SilenceNews): Words => {
    const path = pageOf(news.sandboxes);
    const offer = news.second === undefined ? `` : ` ${news.second} can take over.`;
    if (news.sandboxes.length > 1) {
        const where = news.host === undefined ? `on one computer` : `on ${news.host}`;
        const them = news.computer === `answers` ? `The computer is on and answers.` : `The computer is not answering either.`;
        return {
            title: `${news.sandboxes.length} sandboxes ${where} cannot be reached`,
            body: `${namesOf(news.sandboxes)}. ${them}${offer}`,
            path,
        };
    }
    return { title: `${namesOf(news.sandboxes)} cannot be reached`, body: `${sinceWords(news)} ${computerWords(news)}${offer}`, path };
};

const fromBackup = (ageMs: number | undefined): string => (ageMs === undefined ? `` : `, from a backup made ${spanOf(ageMs)} before it was lost`);

export const returnWords = (news: ReturnNews): Words => {
    const many = news.sandboxes.length > 1;
    const where = news.nowOn === undefined ? `` : ` ${many ? `They run` : `It runs`} on ${news.nowOn.host} now${fromBackup(news.nowOn.backupAgeMs)}.`;
    return {
        title: many ? `${news.sandboxes.length} sandboxes are back` : `${namesOf(news.sandboxes)} is back`,
        body: `${many ? `${namesOf(news.sandboxes)}. They were` : `It was`} away for ${spanOf(news.awayMs)}.${where}`,
        path: pageOf(news.sandboxes),
    };
};

/** What one tell is called on every device, so its return takes its place there. The app asks for its words by it. */
export const SILENCE_TAG = `silence-`;
export const tagOf = (tellId: string): string => `${SILENCE_TAG}${tellId}`;

export const pushOf = (words: Words, tellId: string, returned: boolean): PushNotification => ({
    title: words.title,
    body: words.body,
    url: words.path,
    tag: tagOf(tellId),
    // Its return is there to be found; only the loss calls for somebody.
    ...(returned ? { quiet: true } : {}),
});

const TEXT = `color: #555; line-height: 1.5; margin: 0; white-space: pre-wrap;`;
const LABEL = `color: #1a1a1a; font-weight: 600; margin: 1.25rem 0 0.35rem;`;
const PROBLEM_CHARS = 600;
const clip = (text: string): string => {
    const chars = [...text.trim()];
    return chars.length <= PROBLEM_CHARS ? chars.join(``) : `${chars.slice(0, PROBLEM_CHARS - 1).join(``)}…`;
};

// What the computer itself found wrong, in `ic`'s words.
const foundOf = (report: HostReport | undefined): string => {
    const found = report?.checks.find((check) => check.state === `fail` && check.problem !== undefined);
    if (found?.problem === undefined) {
        return ``;
    }
    const remedy = found.remedy === undefined || found.remedy.trim() === `` ? `` : `
        <p style="${LABEL}">What to do</p>
        <p style="${TEXT}">${escapeHtml(clip(found.remedy))}</p>`;
    return `
        <p style="${LABEL}">What its computer found</p>
        <p style="${TEXT}">${escapeHtml(clip(found.problem))}</p>${remedy}`;
};

const OFF_LINE = `
        <p style="color: #888; font-size: 0.8rem; line-height: 1.5;">These messages have a switch in Settings, under Notifications.</p>`;

const mailOf = (config: Config, words: Words, action: string, details: string): Omit<Mail, `to`> => {
    const link = `${config.webOrigin}${words.path}`;
    return {
        subject: words.title.replaceAll(`"`, ``),
        link,
        html: linkEmail({ heading: escapeHtml(words.title), body: escapeHtml(words.body), details, action, link, aside: OFF_LINE }),
    };
};

export const silenceMail = (config: Config, news: SilenceNews): Omit<Mail, `to`> =>
    mailOf(config, silenceWords(news), news.second === undefined ? `See how it stands` : `Let ${escapeHtml(news.second)} take over`, foundOf(news.report));

export const returnMail = (config: Config, news: ReturnNews): Omit<Mail, `to`> => mailOf(config, returnWords(news), `Open it`, ``);
