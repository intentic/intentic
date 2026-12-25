import { t } from "@intentic/ui/i18n";
import type { ReopenPress } from "../../composer/composerIntent";
import { atReopenPhrase } from "../../../../models/conversations/endings/pickUp";

// What Enter does on the empty box, said under it: continue now, or at the reopen the button beside it names.
export const continueKeyHintOf = (offered: boolean, until: number | undefined, press: ReopenPress | undefined, now: number): string | undefined => {
    if (offered) {
        return t(`chat.chatPane.enterToContinue`);
    }
    if (until === undefined || press === undefined) {
        return undefined;
    }
    return atReopenPhrase(
        press === `book`
            ? { at: (when) => t(`chat.chatPane.enterToContinueAt`, { when }), in: (when) => t(`chat.chatPane.enterToContinueIn`, { when }) }
            : { at: (when) => t(`chat.chatPane.enterToSendAgainAt`, { when }), in: (when) => t(`chat.chatPane.enterToSendAgainIn`, { when }) },
        until,
        now,
    );
};

// The time-labelled button's own name while it books the stopped turn's Continue: its label is the time alone, and "Send"
// would be the wrong word for a press that sends nothing of the reader's.
export const continueNameOf = (until: number | undefined, press: ReopenPress | undefined, now: number): string | undefined =>
    until === undefined || press !== `book`
        ? undefined
        : atReopenPhrase(
              { at: (when) => t(`chat.composerIntent.continueAt`, { when }), in: (when) => t(`chat.composerIntent.continueIn`, { when }) },
              until,
              now,
          );
