import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnFact } from "@intentic/sandbox-contract/events/agent-events";
import { failureCourseOf, failureTraitsOf } from "@intentic/sandbox-contract/policy/failure-codes";
import { t } from "@intentic/ui/i18n";
import { ref } from "vue";
import type { PickUp } from "./pickUp";
import type { ComposerSelection } from "../session/composerSelection";
import type { Conversation } from "../session/conversation";
import type { TranscriptView } from "../session/transcriptView";
import type { TurnClient } from "../session/turnClient";
import { importOrReload } from "../../../lib/staleChunk";
import { harnessRefusedTurn } from "../../providers/computer/computerHarnesses";
import { markNeedsReauth, providerAccounts } from "../../providers/providerAccounts";
import { keyedBeside } from "../../providers/providerCatalog";

// What a turn's failure asks of this window, by the course the contract's failure table gives its code (failure-codes.ts,
// the row the daemon's hold reads too): what it reloads, which account it marks, and whether the tab reads as failed. How
// the turn ended, what brings it back and which press goes on from it are the sandbox's to say, on the conversation's card
// (AgentSummary.chat), never this window's to work out from the frame it happened to watch. The daemon also owns the
// failure's transcript line, the one place a failure is said (failure-rows.ts: every failure leaves a coded row, drawn by
// failureView.ts), and keeps a refused message in the conversation's queue, held. The error line never repeats a failure's
// words: it says only what this window adds (where to install an engine, how to sign an agent in), in the reader's
// language. A frame's words copied onto it were the second rendering of the same failure, raw where the row was not
// (21e4260d93, 2026-10-19).

type TurnError = Extract<TurnFact, { kind: "error" }>;

// The subset of a conversation a failure can touch or act on.
export type FailureHost = Pick<Conversation, "session" | "error" | "recordedEnding"> & {
    readonly transcript: Pick<TranscriptView, "messages">;
    readonly selection: Pick<ComposerSelection, "provider">;
    readonly turn: Pick<TurnClient, "streaming">;
};

export class TurnFailures {
    // Whether this turn ended on a failure this window cannot fix itself and nothing brings back by itself: the tab reads
    // it as failed. A wait (a spent allowance, an outage being retried, a renewal, a fresh session) is not one, nor is a
    // failure the composer already offers the fix for. Its words are the transcript row's, never the error line's.
    // Cleared as a turn starts.
    readonly crashed = ref(false);

    // Whether this turn failed at all; a turn that ended on none proves the account it ran on still signs in.
    private failed = false;

    /** Whether the turn now ending failed, whatever it failed on: the transcript's row says what. */
    get failedTurn(): boolean {
        return this.failed;
    }

    constructor(private readonly host: FailureHost) {}

    // Routes a turn failure by its code's course to what this window does about it.
    apply(error: TurnError): void {
        this.failed = true;
        const course = failureCourseOf(error.code);
        switch (course) {
            case `door`:
                this.applyDoorRefusal(error);
                return;
            case `limit`:
                // A wait, not a crash: the card says the reset, the booking and the press.
                return;
            case `outage`:
                // Its attempts spent, nothing comes back by itself; until then the provider is being retried, or the turn
                // waits for the internet connection.
                this.crashed.value = error.outage === undefined && !(error.offline === true && error.autoResume === `scheduled`);
                return;
            case `remint`:
                // Almost always the daemon's own rotation, which it renews and re-runs by itself. No renewal booked means
                // the credential is dead: reconnect.
                if (error.autoResume !== `scheduled`) {
                    this.markReauth(error, error.message);
                }
                return;
            case `overflow`:
                // The daemon re-runs it once in a fresh session by itself; one that overflows too is over.
                this.crashed.value = error.autoResume !== `scheduled`;
                return;
            case `flagged`:
                // The card asks how to go on, and the transcript's own line carries the provider's words.
                return;
            case `carry`:
                // Stopped partway with nothing named to repair: the tab reads as failed until an answer or the next turn.
                this.crashed.value = true;
                return;
            case `bare`:
                this.applyBareError(error);
                return;
            case `note`:
                // The runtime warned but finished the turn; the daemon's muted line already covers it.
                return;
            default:
                return course satisfies never;
        }
    }

    // Nothing ran, and the daemon holds the message in the queue (or the sandbox that sent it keeps it): a dead credential
    // until the account is back, an unrecognized command until it is reworded, a model that cannot take it until
    // another is picked, the privacy shield until it is let through, low memory or disk until there is room. The held
    // words carry their own press (ChatHeldMessages) and the transcript's own row says why, so the tab is not failed and
    // no error line repeats it: this adds only what the window itself does about it.
    private applyDoorRefusal(error: TurnError): void {
        const { code } = error;
        switch (code) {
            case `claude-reauth`:
                // No error line: the composer already shows a reauth banner with the one-click fix.
                this.markReauth(error, error.message);
                return;
            case `endpoint-gone`:
            case `model-unavailable`:
                // The plan does not carry the pinned model, or its endpoint is gone: the reloaded catalog repoints the picker.
                this.reloadModels();
                return;
            case `key-refused`: {
                // The key, not the model: the way on is the same model on the sign-in the key is filed under, which the
                // daemon takes by itself where it has room (key-move.ts) and the press offers (sameModelElsewhere.ts). Its
                // catalog is what both read the model off, so it is read now rather than when the picker next opens.
                const signIn = keyedBeside(this.host.selection.provider.value);
                if (signIn !== undefined) {
                    importOrReload(
                        () => import(`../accounts/useChat-catalog`),
                        (chat) => chat.loadProviderModels(signIn),
                    );
                }
                return;
            }
            case `engine-version-floor`: {
                // The old engine refused it. Where to install a newer one is all this adds, since the daemon's row can't
                // say that; that the message is held is the row's to say.
                const floor = error.engine?.floor;
                this.host.error.value =
                    floor === undefined ? t(`chat.turnFailures.installNewerEngine`) : t(`chat.turnFailures.installNewerEngineFloor`, { floor });
                return;
            }
            default:
                return;
        }
    }

    // Failures nothing holds and this window cannot fix itself, said by the transcript's row: no Continue, since pressing
    // would only re-fail, and the tab reads as failed until the next turn.
    private applyBareError(error: TurnError): void {
        const { code } = error;
        if (code === `session-not-found`) {
            // Session vanished mid-turn: drop the dead id so the next send starts fresh. No error line.
            this.host.session.value = undefined;
            return;
        }
        // A kind the board calls held is a wait, never a failure (the conversation was busy with a turn of its own): the
        // tab reads as the board's corner does, not as failed.
        if (failureTraitsOf(code)?.kind === `held`) {
            return;
        }
        this.crashed.value = true;
        switch (code) {
            case `codex-reauth`:
                // Same badge as claude-reauth; the transcript's row says what happened. No held message replays it.
                this.markReauth(error, error.message);
                return;
            case `grok-model-invalid`:
            case `codex-model-invalid`:
                // The daemon refused the pinned model: the reloaded catalog repoints the picker.
                this.reloadModels();
                return;
            case `acp-auth-required`:
                // The agent refuses every turn until it is signed in, and only its own login command does that: say where.
                // On this computer the press that runs it stands above the composer from here on (providers/computer/computerHarnesses.ts).
                this.host.error.value = harnessRefusedTurn(this.host.selection.provider.value) ?? t(`chat.turnFailures.signAgentIn`);
                return;
            default:
                return;
        }
    }

    // The provider's catalog for the composer's provider, read again so the picker stops offering a model it refused.
    private reloadModels(): void {
        importOrReload(
            () => import(`../accounts/useChat-catalog`),
            (chat) => chat.loadProviderModels(this.host.selection.provider.value),
        );
    }

    // Lights the reauth badge at once, on the account the frame names as having served the turn: the daemon's word, never
    // a guess. A frame naming none (a turn on no stored account) lights nothing; the account list says it on its next read.
    private markReauth(error: Pick<TurnError, "account">, detail: string): void {
        if (error.account !== undefined) {
            markNeedsReauth(this.host.selection.provider.value, error.account, detail);
        }
    }

    // Called when a turn starts on this conversation: how the one before it ended is over.
    clear(): void {
        this.crashed.value = false;
        this.failed = false;
    }

    // Called as a turn's stream ends. One that ended on no failure ran on an account that signs in, so a reconnect this
    // provider's accounts were marked for is asked of the sandbox again rather than left standing until some later read:
    // the list's answer, not this window's, is what lights or clears the banner.
    settled(): void {
        const provider = this.host.selection.provider.value;
        if (this.failed || !(providerAccounts.value[provider] ?? []).some((account) => account.needsReauth === true)) {
            return;
        }
        rereadAccounts(provider);
    }

    // How the last turn ended, as the daemon's record has it (AgentTranscriptSchema.ending): what a chat with no card to
    // read goes by (Conversation.recordedEnding). Only a read of the conversation's record calls this: an SDK-session
    // fallback says nothing about its hold.
    adoptEnding(ending: PickUp | undefined): void {
        const { turn, recordedEnding, transcript } = this.host;
        if (turn.streaming.value || transcript.messages.value.length === 0) {
            return;
        }
        recordedEnding.value = ending;
        if (ending === undefined) {
            this.clear();
        }
    }
}

// The sandbox's own account list for a provider, which is what marks an account for reconnecting or clears it. Late
// imported, as the catalog is above: the accounts module reaches back into the conversation tabs.
const rereadAccounts = (provider: AgentProvider): void =>
    importOrReload(
        () => import(`../accounts/useChat-accounts`),
        (accounts) =>
            accounts.refreshAccounts(provider).catch((cause: unknown) => {
                console.warn("Could not refresh provider accounts", cause);
                return undefined;
            }),
    );
