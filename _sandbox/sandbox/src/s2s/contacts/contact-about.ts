import { serialLock } from "@intentic/base/async";
import { S2S_ABOUT_PROJECT_MAX, S2S_ABOUT_PROJECTS_MAX, S2S_CARD_DESCRIPTION_MAX, type S2sContactAbout } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import type { S2sOutbox } from "../messages/outbox.js";
import type { ContactRow, ContactsStore } from "./contacts-store.js";

// Profile text can span lines. A contact's words get one line in the terminal, including when
// the far side sends something its own Profile would never have accepted.
const line = (value: string, limit: number): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, limit).trimEnd();

export const contactAbout = (about: S2sContactAbout): S2sContactAbout => {
    const projects = new Set<string>();
    for (const project of about.projects) {
        const name = line(project, S2S_ABOUT_PROJECT_MAX);
        if (name !== "") {
            projects.add(name);
        }
        if (projects.size === S2S_ABOUT_PROJECTS_MAX) {
            break;
        }
    }
    return { ...opt("description", line(about.description ?? "", S2S_CARD_DESCRIPTION_MAX) || undefined), projects: [...projects] };
};

export const mayHearAbout = (row: ContactRow): boolean =>
    row.state === "accepted" && row.grants.task?.control === true && !row.notices.some((notice) => notice.kind === "removed");

export const createAboutUpdates = (
    contacts: ContactsStore,
    outbox: Pick<S2sOutbox, "enqueue" | "withdraw" | "onSettled">,
    read: () => Promise<S2sContactAbout>,
) => {
    const serialize = serialLock();
    // An update supersedes even one still waiting for a sleeping contact. The queue lives across
    // boots, so remember what went into it on the row, and forget a send that failed for good.
    outbox.onSettled(async (entry, settled) => {
        if (entry.payload.kind === "contact.update" && entry.payload.about !== undefined && settled.state === "undelivered") {
            const failed = JSON.stringify(entry.payload.about);
            await contacts.change(entry.contact, (row) => {
                const { toldAbout, ...rest } = row;
                return JSON.stringify(toldAbout) === failed ? rest : undefined;
            });
        }
    });
    return (id?: string): Promise<void> => serialize(async () => {
        const rows = (await contacts.list()).filter((row) => (id === undefined || row.id === id) && mayHearAbout(row));
        if (rows.length === 0) {
            return;
        }
        const about = contactAbout(await read());
        const words = JSON.stringify(about);
        for (const candidate of rows) {
            // Asking the platform for claims can take longer than withdrawing a grant.
            const row = await contacts.get(candidate.id);
            if (row === undefined || !mayHearAbout(row) || JSON.stringify(row.toldAbout) === words) {
                continue;
            }
            await outbox.withdraw(row.id, (payload) => payload.kind === "contact.update" && payload.about !== undefined);
            const queued = await outbox.enqueue({ contact: row, payload: { kind: "contact.update", about } });
            if ("id" in queued) {
                await contacts.change(row.id, (held) => mayHearAbout(held) ? { ...held, toldAbout: about } : undefined);
            }
        }
    });
};
