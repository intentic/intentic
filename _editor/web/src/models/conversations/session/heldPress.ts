import { computed, effectScope, type EffectScope, shallowRef, watch } from "vue";
import { awayAt } from "../../../client/sandbox/wake/sandboxAway";
import type { Conversation } from "./conversation";

// A PRESS THE SANDBOX HAS TO BE THERE FOR, HELD UNTIL IT IS. An ordinary message leaves the box at the press and waits in the
// outbox (turnOutbox.ts). An answer to the card above, an edit, a Continue, words to say as the agent, a send whose files
// are not up yet: each acts on something only the sandbox has, so it cannot leave first. It is held here instead of refused,
// its words still in the box (where a reload keeps them), and goes by itself once the sandbox answers.

type HeldHost = Pick<Conversation, "box" | "draft" | "attachments"> & { readonly transcript: Pick<Conversation["transcript"], "editing"> };

export class HeldPress {
    private readonly press = shallowRef<(() => void) | undefined>();
    private scope: EffectScope | undefined;

    /** Whether a press waits here. */
    readonly standing = computed(() => this.press.value !== undefined);

    constructor(private readonly host: HeldHost) {}

    /**
     * Holds `go` until the sandbox answers and every staged file is up, in place of any press held before. It goes for what
     * was in the box when it was pressed: words typed since, a file added or one that failed, an edit put away or a switch to
     * another sandbox lets it go unmade, since the person is no longer looking at what they pressed. `goesUp`: whether a file
     * it takes from elsewhere than the box still is.
     */
    hold(go: () => void, goesUp: () => boolean = () => false): void {
        this.drop();
        this.press.value = go;
        const { box, draft, attachments, transcript } = this.host;
        // Detached: it goes whether or not the pane it was pressed in still stands.
        this.scope = effectScope(true);
        this.scope.run(() => {
            watch([box, draft, attachments, transcript.editing], () => this.drop(), { flush: `sync` });
            watch(
                () => (attachments.value.some(({ status }) => status === `failed`) ? `failed` : awayAt(box.value) || goesUp() || attachments.value.some(({ status }) => status === `uploading`) ? `waits` : `goes`),
                (standing) => {
                    if (standing === `failed`) {
                        this.drop();
                    } else if (standing === `goes`) {
                        this.drop();
                        go();
                    }
                },
                { immediate: true },
            );
        });
    }

    /** Lets the held press go unmade; its words are still in the box. */
    drop(): void {
        this.press.value = undefined;
        this.scope?.stop();
        this.scope = undefined;
    }
}
