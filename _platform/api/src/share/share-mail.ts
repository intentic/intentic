import type { ShareReportBody } from "@intentic/api-contract/ingress";
import { escapeHtml, linkEmail } from "../mail.js";
import type { ShareDeps } from "./share-context.js";

/* WHAT THE SHARED LINKS MAIL, on mail.ts's frame: a sign-in code to an invited address, "<label> was opened" to an owner
 * who asked for it, and a report to the platform's operators (ADMIN_EMAILS, who get the admin digest). None carries a
 * byte of a share's content; the report carries the link's secret only when its reporter chose to give it. */

const CODE_FRAME = (mail: { code: string; sender: string; minutes: number }): string => `
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 30rem; margin: 0 auto; color: #1a1a1a;">
        <h2 style="font-size: 1.25rem; font-weight: 600;">Your code to open a shared link</h2>
        <p style="color: #555; line-height: 1.5;">${escapeHtml(mail.sender)} shared something with you on intentic. Type this code on the page where you asked for it:</p>
        <p style="font-size: 2rem; font-weight: 700; letter-spacing: 0.3rem; margin: 1rem 0;">${escapeHtml(mail.code)}</p>
        <p style="color: #888; font-size: 0.8rem;">The code works once and for ${mail.minutes} minutes. If you did not ask for it, ignore this mail: nothing opens without the code and the link.</p>
    </div>
`;

export const mailShareCode = async (deps: ShareDeps, share: { id: string; senderName: string }, to: string, code: string, origin: string, minutes: number) => {
    await deps.mail({
        to,
        subject: `Your code to open ${share.senderName}'s shared link`,
        // The page the code is typed into; the mail carries no link to press, since the link's key is not the platform's.
        link: `${origin}/s/${share.id}`,
        html: CODE_FRAME({ code, sender: share.senderName, minutes }),
        forThisMachine: true,
    });
};

export const mailShareOpened = async (deps: ShareDeps, owner: { email: string }, opened: { label: string; at: Date; by: string | null }) => {
    const when = opened.at.toUTCString();
    const who = opened.by === null ? `` : ` by ${escapeHtml(opened.by)}`;
    await deps.mail({
        to: owner.email,
        subject: `${opened.label} was opened`,
        link: deps.config.webOrigin,
        html: linkEmail({
            heading: `${escapeHtml(opened.label)} was opened`,
            body: `Your shared link was opened${who} on ${escapeHtml(when)}. You asked to be told; turn it off from the link's Share settings in your sandbox. At most one such mail an hour per link.`,
            action: `Open intentic`,
            link: deps.config.webOrigin,
        }),
    });
};

export interface ReportedShare {
    readonly id: string;
    readonly ownerEmail: string;
    readonly sandboxName: string;
    readonly bytes: bigint;
    readonly createdAt: Date;
}

const operatorsOf = (deps: ShareDeps): string[] =>
    deps.config.admin.emails
        .split(`,`)
        .map((email) => email.trim())
        .filter((email) => email !== ``);

export const mailShareReport = async (deps: ShareDeps, share: ReportedShare, report: ShareReportBody, origin: string) => {
    const link = report.secret === undefined ? `${origin}/s/${share.id}` : `${origin}/s/${share.id}#${report.secret}`;
    const rows = [
        [`Reason`, report.reason],
        [`Details`, report.details ?? `none given`],
        [`Reporter`, report.email ?? `anonymous`],
        [`Owner`, `${share.ownerEmail} (“${share.sandboxName}”)`],
        [`Share`, `${share.id}, ${share.bytes} bytes, shared ${share.createdAt.toISOString()}`],
        [`Link`, report.secret === undefined ? `the reporter did not include the link's key, so it cannot be opened from here` : `included below`],
    ]
        .map(([name, value]) => `<li><b>${escapeHtml(name ?? ``)}</b>: ${escapeHtml(value ?? ``)}</li>`)
        .join(``);
    for (const to of operatorsOf(deps)) {
        await deps.mail({
            to,
            subject: `intentic: a shared link was reported (${report.reason})`,
            // sendMail logs this field when delivery is unavailable. Only the operator's mail may carry the key.
            link: report.secret === undefined ? deps.config.webOrigin : `${origin}/s/${share.id}`,
            html: linkEmail({
                heading: `A shared link was reported`,
                body: `Hold it from the admin panel's shared links (admin.shareHold) while you look; the owner is not told who reported it.`,
                details: `<ul style="color: #333; line-height: 1.5;">${rows}</ul>`,
                action: report.secret === undefined ? `Open the admin panel` : `Open the reported link`,
                link: report.secret === undefined ? deps.config.webOrigin : link,
            }),
        });
    }
};
