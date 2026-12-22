import { createHash } from "node:crypto";
import { AI_LITERACY_TEXT } from "@intentic/sandbox-contract/schemas/ai-literacy";
import type { GroupSamples } from "./context.ts";

export const settingsSamples: GroupSamples<`settings`> = () => ({
    get: undefined,
    // The AI notice switched on with its built-in words, so the confirmation below confirms exactly those.
    set: { aiNotice: { show: true, text: `` } },
    patch: { timezone: `` },
    gettingStarted: undefined,
    setGettingStarted: { hidden: false },
    savings: {},
    firings: undefined,
    outwardActions: undefined,
    modelRoles: undefined,
    repoChecks: undefined,
    adoptRepoChecks: { repo: `web`, on: true },
    adoptTimezone: { timezone: `Europe/Warsaw` },
    audience: undefined,
    setAudience: { audience: `developer`, offer: true },
    commitIdentity: undefined,
    // Forgets an identity nobody set, so the read above and every later one find the fixture's suggestion unchanged.
    setCommitIdentity: { identity: null },
    aiLiteracy: { locale: `en` },
    aiLiteracyConfirmations: undefined,
    confirmAiLiteracy: { version: createHash(`sha256`).update(AI_LITERACY_TEXT.en).digest(`hex`), locale: `en` },
    builtinPrompt: { base: `claude` },
});
