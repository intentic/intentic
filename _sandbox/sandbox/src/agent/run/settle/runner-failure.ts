import { opt } from "../../../opt.js";
import type { Services } from "../../../composition.js";
import { lastLentToRunner } from "../../../runners/ownership/account-holds.js";
import { signInLends } from "../../../runners/sign-ins/reach.js";
import type { ErrorFrame } from "../frames/classify-failure.js";
import { classified, type FailedTurn, unbooked } from "../frames/failed-turn.js";

/* A RUNNER'S FAILED TURN IS THIS SANDBOX'S TO CARRY ON, never the runner's. The runner says what went wrong; what becomes
   of the turn is decided here by the very code that decides a local one's (frames/failed-turn.ts), on this sandbox's
   records and the conversation's own answers: a spent allowance is booked for its reset, a refused token re-minted, an
   outage retried, a death sent up the stop ladder, each dispatched to the runner again as any turn there is. The refusal
   is filed here too, against the account this sandbox lent, or the next pass would read that account as open and send
   the turn straight back into it.

   Whatever the runner would have done about it is left out. Its booking was relayed as this sandbox's word once: the card
   read "resuming" for good over a re-run nobody held (2026-11-11, guitar-fm9e), and the runner's own pass, re-minting
   against an account list it does not have, gave up with "reconnect the account". */

// The failure as the runner met it: what became of the turn there is dropped, a runner older than this one's included.
const metThere = ({ held: _held, autoResume: _resume, nextAt: _next, retries: _tries, outage: _outage, offline: _offline, ...met }: ErrorFrame): ErrorFrame => met;

/* Whether the turn itself failed on the runner, told by its code or by the runner having had a turn to hold. A sentence
   with neither is the relay's own (the runner offline, its link lost, its copy of the workspace not brought level) or a
   turn turned away before it ran: nothing says that turn is over there, so none of it is a death to send again. Nor is
   this sandbox's own refusal of the runner's build, which has a code and was sent nowhere (runner-dispatch.ts). */
const failedThere = (frame: ErrorFrame): boolean => frame.code !== "runner-unfit" && (frame.code !== undefined || frame.held !== undefined);

/** The turn a runner ran, as this sandbox has it when its failure arrives. */
export type RunnerFailedTurn = Omit<FailedTurn, "door" | "elsewhere" | "remint">;

/** A runner's failure frame as this sandbox relays it: decided here, or left for a press where nothing here can judge it. */
export const runnerFailure = async (services: Services, runner: string, frame: ErrorFrame, turn: RunnerFailedTurn): Promise<ErrorFrame> => {
    const { input, provider } = turn;
    const account = frame.account ?? turn.account;
    const lent = account === undefined ? undefined : lastLentToRunner(runner, account);
    // On a sign-in of the runner's own: one this sandbox cannot lend, or a Claude account it never lent it, which the
    // runner falls back to when the credential door is out of its reach.
    const itsOwn = !signInLends(provider, input.harness) || (provider === "claude" && account !== undefined && lent === undefined);
    if (itsOwn || !failedThere(frame)) {
        return unbooked(frame);
    }
    const decided = await classified(services, metThere(frame), {
        ...turn,
        account,
        attribution: { ...turn.attribution, ...opt("account", account) },
        door: false,
        elsewhere: { memoryKilled: frame.held?.memoryKill === true },
        remint: () => (account === undefined || lent === undefined ? undefined : { account, refusedToken: lent }),
    });
    // A run refused its token can do nothing more on it, and the re-run waits for it to be over. Left to end by itself, a
    // runner whose CLI held itself open for its background work kept the conversation busy for fifteen silent minutes
    // (2026-12-08, sub-noodle-tkpu on omen). Over a link that is up only: a stop owed for later could land on the re-run.
    if (turn.frames.readings().held?.reason === "auth") {
        // a runner that cannot take it still ends the turn by itself, only later, and the re-run waits.
        void services.runnerHub.client(runner)?.interrupt({ conversationId: input.conversationId }).catch(() => undefined);
    }
    return decided;
};
