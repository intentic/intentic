import { operationKey } from "@intentic/extension-api";
import { host } from "./host";
import { t } from "./i18n.js";
import { send } from "./useNetwork";
import { CURATOR_TITLE, routes } from "./wire";

// CURATE NOW IS A RUN OF THE WINDOW'S LEDGER (`api.operations`), not the feed's: the start is a POST the backend answers
// once the curator's turn exists, and the reader may leave the feed before then. As a run it is busy on every feed, in
// this window and the others, a second press starts nothing, and a refusal stays on the feed until it has been read
// there. The agents board opens at the press, through its launch card, which hands over to the curator's own card and
// says a refusal there or, once the reader has left the board, as a toast: so the run itself raises no receipt.

export const CURATE = operationKey<void>()(() => `curate`);

export const curateNow = async (): Promise<void> => {
    await host().operations.start(CURATE(), {
        what: CURATOR_TITLE,
        failed: t(`view.pressFailed`),
        quiet: true,
        task: async () => {
            await host().chat.launchAgent({ title: CURATOR_TITLE }, () => send<{ conversationId: string }>(routes.curate, `POST`));
        },
    });
};
