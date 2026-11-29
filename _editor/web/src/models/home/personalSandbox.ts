import type { SandboxSummary } from "@intentic/api-contract";
import { definePreference } from "@intentic/ui/preference";
import type { Ref } from "vue";
import { PERSONAL_SANDBOX_KEY } from "../../app/storage/browserStorage";

// THE READER'S OWN SANDBOX: the one whose apps stand in the middle of Intentic OS's bar on every sandbox's screen
// (shell/os/OsPersonal.vue), and the one the bar's avatar opens. Chosen in the account's menu there; until it is, the
// first sandbox of the reader's own in their order, never one somebody else shares with them. An id the account no
// longer has falls back the same way, so a removed sandbox never leaves the bar without the reader's apps.

// allow(module-state): one choice per account on this browser, shared by every window through the preference channel
export const chosenPersonalSandbox: Ref<string | undefined> = definePreference<string | undefined>({
    key: PERSONAL_SANDBOX_KEY,
    read: (raw) => (raw === null || raw === `` ? undefined : raw),
    write: (id) => id ?? null,
});

/** The personal sandbox among `boxes` (in the reader's order): the chosen one while it is there, else the first they own. Pure. */
export const personalSandboxOf = (boxes: readonly SandboxSummary[], chosen: string | undefined): SandboxSummary | undefined =>
    (chosen === undefined ? undefined : boxes.find((box) => box.id === chosen)) ?? boxes.find((box) => box.tier === `owner`);
