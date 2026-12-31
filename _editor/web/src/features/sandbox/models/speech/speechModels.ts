import type { SpeechModelInfo, SpeechModelUse } from "@intentic/sandbox-contract/schemas/speech";
import { formatBytes, type IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { languageName } from "../../../../models/contacts/directory";

// What a row of a speech model says (SpeechModelRows.vue): what the model is for, in which languages, and how big it is or
// where its download stands.

export const USE_ICON: Record<SpeechModelUse, IconName> = { dictation: `microphone`, speakers: `users`, voice: `volume-up` };

// More than this many are counted: nobody reads twenty-five names to learn that theirs is among them.
const NAMED = 3;

const languagesOf = ({ use, languages }: SpeechModelInfo): string | undefined => {
    if (languages.length === 0) {
        // The dictation model tied to no list hears what the other one does not.
        return use === `dictation` ? t(`connect.speechModels.otherLanguages`) : undefined;
    }
    return languages.length > NAMED
        ? t(`connect.speechModels.languages`, { count: languages.length }, languages.length)
        : languages.map(languageName).join(`, `);
};

/** The line under a model's name. */
export const speechModelLine = (model: SpeechModelInfo): string =>
    [
        t(`connect.speechModels.use.${model.use}`),
        languagesOf(model),
        model.builtIn === true ? t(`connect.speechModels.builtIn`) : model.state === `absent` ? t(`connect.speechModels.whenUsed`) : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(` · `);

/** The figure at its row's end: its size, unless its download has something to say first. */
export const speechModelStatus = (model: SpeechModelInfo): { readonly status: string; readonly statusBusy?: boolean; readonly tone?: `warning` } => {
    if (model.state === `downloading`) {
        const percent = Math.floor(((model.received ?? 0) / Math.max(1, model.bytes)) * 100);
        return { status: t(`connect.localModelLane.downloading`, { percent }), statusBusy: true };
    }
    return model.state === `failed` ? { status: t(`connect.speechModels.failed`), tone: `warning` } : { status: formatBytes(model.bytes) };
};

/** Whether there is anything of it to give back. */
export const speechModelRemovable = (model: SpeechModelInfo): boolean => model.builtIn !== true && model.state !== `absent`;
