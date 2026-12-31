import { demoMode, homeRecording } from "../../mode";
import { demoState } from "../../states";
import { HOME_SANDBOXES, type RecordedSandbox, recordedSandboxAt } from "./sandboxes";

// WHERE THE VISITOR'S ASSISTANT LIVES (_editor/web models/home/assistantSandbox.ts). The Home recording has it in the
// personal sandbox, which directs the other two; every other mode has had the question put away, so no page of theirs asks
// it. `?assistant=` serves the rest (states.ts): the question before anybody answered it, with three sandboxes or with two,
// and one said yes to while it was asleep.

const asked = demoState(`assistant`);

/** Nobody has said where it lives. */
export const assistantUnsaid = asked === `ask` || asked === `both`;
/** The visitor has the shop and the research alone, each with a project in it. */
export const twoSandboxes = homeRecording && asked === `both`;
/** The research was asleep as the visitor said yes. */
export const researchAsleep = homeRecording && asked === `waits`;

/** What the account's preferences say of it from the start. */
export const assistantPreferences: Readonly<Record<string, string>> = assistantUnsaid
    ? {}
    : {
          "ui-assistant-sandbox": demoMode.id === `home` ? HOME_SANDBOXES.personal.id : `none`,
          ...(researchAsleep ? { "ui-assistant-joins": HOME_SANDBOXES.research.id } : {}),
      };

/** The repositories in the sandbox a call was sent to: the `shop`'s, but for the recording's other two. */
export const reposAt = (url: URL, shop: readonly string[]): string[] => {
    const sandbox = homeRecording ? recordedSandboxAt(url) : undefined;
    if (sandbox === `personal`) {
        return [];
    }
    return sandbox === `research` ? [`price-watch`] : [...shop];
};

/** Whether anybody but the visitor works in the sandbox a call was sent to: the recording's shop alone is a team's. */
export const isShared = (url: URL): boolean => !homeRecording || (recordedSandboxAt(url) ?? `shop`) === `shop`;

/** What each says it is for, to the one that directs it. */
export const ABOUT = {
    shop: { description: `The acme shop: storefront, checkout and its API`, projects: [`acme/web`, `acme/api`] },
    research: { projects: [`price-watch`] },
    personal: { projects: [] },
} as const satisfies Record<RecordedSandbox, { readonly description?: string; readonly projects: readonly string[] }>;
