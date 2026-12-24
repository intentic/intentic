import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { messageOr } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { ref } from "vue";
import { orRefusal, SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { type SandboxRpc, sandboxRpc } from "../../../../client/sandbox/sandboxRpc";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { accountsOutdated } from "../../../providers/accountsOutdated";
import type { Conversation } from "../conversation";
import { followPick } from "../queueCalls";

/* A PICK REACHES THE SANDBOX WHOLE, AND AT ONCE. Provider, model, effort and account went there three ways until
   2026-12-23: an account by `switchAccount`, refused while a turn ran and so asked again at its settle; waiting words by
   `queueReroute`; a provider or model only on the next message. In between, a turn the sandbox started by itself (a
   booked re-run, a wake) went on the old pick, and each window remembered what had not arrived yet. `agent.pick` takes
   all of it and never refuses for a running turn: the sandbox holds the pick, says it on the card (AgentSummary.picked)
   and spends it on the next turn, whoever starts that. */

type PickHost = Pick<Conversation, "conversationId" | "error" | "box" | "queue" | "registered" | "session">;

export class PickTeller {
    /** A pick is on its way, so the card's own `picked` is still the one before it (heardPicks.ts). */
    readonly telling = ref(false);
    // Picked again meanwhile: told once more, as the composer then stands, so several quick picks end on the last.
    private again = false;

    constructor(
        private readonly host: PickHost,
        private readonly routing: () => ResumeRouting,
        private readonly rpc: Pick<SandboxRpc, "agent"> = sandboxRpc,
    ) {}

    /** Tells the sandbox where the composer stands. A chat it does not hold yet carries the pick on its first turn. */
    tell(pickedAccount: string | undefined): void {
        const { host } = this;
        if (!host.registered.value) {
            return;
        }
        // compat(daemon<1.471.0): a sandbox without `agent.pick` is told in pieces; another box's version is not known here
        if (host.box.value !== undefined || !supportsRoute(`agent.pick`)) {
            void this.tellInPieces(pickedAccount);
            return;
        }
        if (this.telling.value) {
            this.again = true;
            return;
        }
        this.telling.value = true;
        void this.send().finally(() => {
            this.telling.value = false;
            if (this.again) {
                this.again = false;
                this.tell(pickedAccount);
            }
        });
    }

    // Whatever comes back, the pick stands on the selection and the next turn from here names it.
    private async send(): Promise<void> {
        const { host } = this;
        try {
            const held = await orRefusal(this.rpc.agent.pick({ conversationId: host.conversationId, ...this.routing() }, { context: { at: undefined } }));
            // Gone from the sandbox since: the board says so, and there is no turn left to pick for.
            if (held instanceof SandboxHttpError && held.status !== 404) {
                host.error.value = held.message;
            }
        } catch (error) {
            host.error.value = messageOr(error, t(`chat.turnClient.sandboxNoAnswer`));
        }
    }

    /**
     * compat(daemon<1.471.0): a turn settled under an account pick no turn has run on. An older sandbox refused to move the
     * conversation while that turn held it, so it is asked again, for what it then does by itself to go on the pick too.
     */
    settled(pickedAccount: string | undefined): void {
        const { host } = this;
        if (pickedAccount !== undefined && host.registered.value && host.box.value === undefined && !supportsRoute(`agent.pick`)) {
            void this.moveAccount(pickedAccount);
        }
    }

    private async tellInPieces(pickedAccount: string | undefined): Promise<void> {
        if (pickedAccount !== undefined) {
            await this.moveAccount(pickedAccount);
        }
        await followPick(this.host, this.routing(), undefined, this.rpc);
    }

    // Only among the accounts of the provider the sandbox holds the conversation on: `switchAccount` keeps the held turn's
    // provider, loop and model, so on 2026-12-17 conversations held on a spent Gemini allowance and moved in the picker to
    // a Claude account re-ran on Gemini's model with the Claude account pinned. Across providers the next turn names it.
    private async moveAccount(account: string): Promise<void> {
        const { host } = this;
        const provider = this.routing().agent;
        if (host.box.value !== undefined || accountsOutdated.value || (host.session.value?.provider ?? provider) !== provider) {
            return;
        }
        try {
            // A refusal leaves the pick on the selection: a running turn's is asked again as it settles.
            await orRefusal(this.rpc.agent.switchAccount({ conversationId: host.conversationId, account }, { context: { at: undefined } }));
        } catch (error) {
            host.error.value = messageOr(error, t(`chat.turnClient.sandboxNoAnswer`));
        }
    }
}
