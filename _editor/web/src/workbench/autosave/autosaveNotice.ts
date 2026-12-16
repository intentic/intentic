import { formatList, type NoticeModel } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import type { AutosaveRecord } from "./autosave";

/** The fields a key's last write landed over a change made elsewhere to, each called what its editor calls it (`named`). */
export const clashNotice = (written: AutosaveRecord | undefined, named: (field: string) => string): NoticeModel | undefined =>
    written?.state === `clashed` ? { tone: `info`, title: t(`sandbox.autosaveNotice.changedElsewhere`, { fields: formatList([...new Set(written.fields.map(named))]) }) } : undefined;

/**
 * What a key's last write says where its editor is drawn: a refusal under `failed`, or the fields it landed over a change
 * made elsewhere to (`clashNotice`); nothing once it landed quietly or while it is on its way.
 */
export const autosaveNotice = (written: AutosaveRecord | undefined, failed: string, named: (field: string) => string): NoticeModel | undefined =>
    written?.state === `failed` ? noticeFrom(written.error, failed) : clashNotice(written, named);
