import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";

// TAKING A LOCAL MODEL BACK, wherever it is listed (a job of the lane, a download nothing uses): one run in the operations
// ledger, tagged by the model, so a refusal is still under its row when the reader comes back. The dialog is ModelDiscard.vue.

export const MODEL_DISCARD = `models/local/discard`;

export interface DiscardAsk {
    readonly model: string;
    readonly label: string;
    readonly size: string;
    /** The connection that runs it, which goes first; none for a download nothing runs on. */
    readonly entry: CapabilitySummary | undefined;
}
