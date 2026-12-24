import type { SpeechModelInfo, SpeechModelUse } from "@intentic/sandbox-contract/schemas/speech";
import type { IconName, StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { languageName } from "../../../../models/messages/directory";

// What a row of the Voice group says (SpeechModelRows.vue): what the model is for, in which languages, and where its
// download stands.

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
    [t(`connect.speechModels.use.${model.use}`), languagesOf(model), model.state === `absent` ? t(`connect.speechModels.whenUsed`) : undefined]
        .filter((part) => part !== undefined)
        .join(` · `);

/** Where its download stands, as a tag; nothing for one that is simply here, or not here yet. */
export const speechModelStatus = (model: SpeechModelInfo): { readonly variant: StatusVariant; readonly label: string; readonly icon?: IconName } | undefined => {
    if (model.state === `downloading`) {
        const percent = Math.floor(((model.received ?? 0) / Math.max(1, model.bytes)) * 100);
        return { variant: `info`, label: t(`connect.speechModels.percent`, { percent }), icon: `spinner` };
    }
    if (model.state === `failed`) {
        return { variant: `danger`, label: t(`connect.speechModels.failed`) };
    }
    return model.builtIn === true ? { variant: `neutral`, label: t(`connect.speechModels.builtIn`) } : undefined;
};

/** Whether there is anything of it to give back. */
export const speechModelRemovable = (model: SpeechModelInfo): boolean => model.builtIn !== true && model.state !== `absent`;
