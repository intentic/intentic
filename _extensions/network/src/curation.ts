import { operationKey } from "@intentic/extension-api";
import type { AgentRunPicker } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import { host } from "./host";
import { t } from "./i18n.js";
import { send } from "./useNetwork";
import { type CuratePress, CURATOR_TITLE, routes } from "./wire";

// CURATE NOW IS A RUN OF THE WINDOW'S LEDGER (`api.operations`), not the feed's: the start is a POST the backend answers
// once the curator's turn exists, and the reader may leave the feed before then. As a run it is busy on every feed, in
// this window and the others, a second press starts nothing, and a refusal stays on the feed until it has been read
// there. The agents board opens at the press, through its launch card, which hands over to the curator's own card and
// says a refusal there or, once the reader has left the board, as a toast: so the run itself raises no receipt.

export const CURATE = operationKey<void>()(() => `curate`);

/** What the run button asks: the caret's model, only where the reader named one, and its booking. The button goes back to
 *  the job's own setup, so the next press inherits none of it. */
export const pressOf = (picker: AgentRunPicker): CuratePress => {
    const booking = picker.booking.value;
    const model = picker.model.value;
    const named = picker.overridden.value || (booking !== undefined && model.model !== ``);
    const press: CuratePress = { ...(named ? { pick: runPickOf(model) } : {}), ...booking };
    picker.clear();
    return press;
};

export const curateNow = async (press: CuratePress = {}): Promise<void> => {
    await host().operations.start(CURATE(), {
        what: CURATOR_TITLE,
        failed: t(`view.pressFailed`),
        quiet: true,
        task: async () => {
            await host().chat.launchAgent({ title: CURATOR_TITLE }, () => send<{ conversationId: string }>(routes.curate, `POST`, press));
        },
    });
};
