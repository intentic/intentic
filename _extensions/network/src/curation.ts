import { sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";
import { host } from "./host";
import { send } from "./useNetwork";
import { CURATOR_TITLE, routes } from "./wire";

// Curate now, held by the module rather than the feed that pressed it. The start is a POST the backend answers once the
// curator's turn exists, and the reader may leave the feed before then. When the press was the view's mutation, its
// busy state and its refusal went with the view: on the way back the button invited a second run and the refusal was
// lost, and on success the agents board was opened after the answer, wherever the reader had gone meanwhile. Here, per
// sandbox, the press stays busy for whichever feed is mounted and a second press runs nothing; a refusal stays until
// Curate now is pressed again; and the agents board opens at the press, through its launch card, which
// hands over to the curator's own card. Another window's press reaches the backend, which answers it with the run
// already started (service.curateNow).

const pressing = sandboxRef(() => false);
const failure = sandboxRef<string | undefined>(() => undefined);

// Whether this window has a Curate now in flight. Reactive.
export const isCurating = (): boolean => pressing.value;

// Why the last Curate now was refused, until it is pressed again. Reactive.
export const curateFailure = (): string | undefined => failure.value;

// Answers false, running nothing, while this window's press is still in flight; true once it is over, however it went.
export const curateNow = async (): Promise<boolean> => {
    if (pressing.value) {
        return false;
    }
    const sameSandbox = sandboxScopeGuard();
    pressing.value = true;
    failure.value = undefined;
    try {
        await host().chat.launchAgent({ title: CURATOR_TITLE }, () => send<{ conversationId: string }>(routes.curate, `POST`));
    } catch (cause) {
        if (sameSandbox()) {
            failure.value = cause instanceof Error ? cause.message : String(cause);
        }
    } finally {
        if (sameSandbox()) {
            pressing.value = false;
        }
    }
    return true;
};
