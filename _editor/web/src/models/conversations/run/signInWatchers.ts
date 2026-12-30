import type { LoginStatus } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { SignInCatcher } from "@intentic/sandbox-contract/schemas/loopback-catch";

// Where a sign-in's landing stands, as each poll of the attempt says, written onto the attempt the panel draws
// (ConnectFlow). Two answers that must not be mistaken for each other:
// `landed`: the browser landed where somebody was watching and the sandbox is finishing the sign-in, so there is nothing
// left for the reader to do.
// a shorter list of watchers: a device whose link dropped or whose agent restarted no longer listens on the port, so the
// panel stops promising the sign-in finishes by itself and asks for the address instead. Only ever narrows; a daemon from
// before the field says nothing, and the list stands.
// Only the attempt it was read for.
type Waiting = Extract<LoginStatus, { readonly status: "wait" }>;
export const keepWatchers = <Flow extends { readonly catchers: readonly SignInCatcher[]; readonly landed: boolean }>(
    { catchers: live, landed = false }: Pick<Waiting, "catchers" | "landed">,
    flow: { value: Flow | undefined },
    same: (flow: Flow) => boolean,
): void => {
    const current = flow.value;
    if (current === undefined || !same(current)) {
        return;
    }
    const kept =
        live === undefined
            ? current.catchers
            : current.catchers.filter((catcher) => live.some((one) => one.kind === catcher.kind && one.label === catcher.label));
    if (kept.length !== current.catchers.length || landed !== current.landed) {
        flow.value = { ...current, catchers: kept, landed };
    }
};
