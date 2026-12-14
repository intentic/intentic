import type { GroupSamples } from "./context.ts";

// A file shared to two invited addresses; the recording's conversation link is taken again, changed and stopped.
export const shareLinksSamples: GroupSamples<`shareLinks`> = () => ({
    list: undefined,
    create: {
        source: { kind: `file`, path: `drop/handover.docx` },
        title: `Smoke handover`,
        access: { kind: `invite`, emails: [`maria@example.com`, `tom@example.com`] },
        expiry: `30d`,
        notify: false,
    },
    update: { id: `c5TzR8mQwY1nE4kVb0XsLg` },
    settings: { id: `c5TzR8mQwY1nE4kVb0XsLg`, access: { kind: `password`, password: `smoke-pass` }, expiry: `7d` },
    remove: { id: `c5TzR8mQwY1nE4kVb0XsLg` },
});
