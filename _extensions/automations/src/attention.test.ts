import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { switchedOffBadge } from "./attention";
import { messages } from "./i18n";
import { manifest } from "./manifest";

// The host registers these before anything renders; without them the tooltip reads as its own dotted key.
await registerExtensionMessages(extensionIdOf(manifest), messages);

const automation = (id: string, extra: Partial<AutomationSummary> = {}): AutomationSummary => ({
    id,
    trigger: { kind: `schedule`, cron: `0 3 * * *` },
    prompt: `Do the thing.`,
    enabled: true,
    runs: [],
    ...extra,
});

const failed = { at: 1, outcome: `error` as const };

// The tile owes a person only what the sandbox stopped by itself: one still trying, or one switched off by hand over the
// same failures, is somebody's choice or still running, and lights nothing on the rail.
test(`the tile counts only the automations the sandbox switched off for failing`, () => {
    expect(switchedOffBadge([automation(`fine`), automation(`still-trying`, { runs: [failed] }), automation(`by-hand`, { enabled: false, runs: [failed] })])).toBeUndefined();
    expect(
        switchedOffBadge([
            automation(`by-hand`, { enabled: false, runs: [failed] }),
            automation(`nightly`, { enabled: false, runs: [failed], quarantined: { at: 2, failures: 3 } }),
            automation(`digest`, { enabled: false, runs: [failed], quarantined: { at: 3, failures: 5 } }),
        ]),
    ).toEqual({ count: 2, tone: `danger`, tooltip: `2 switched off after failing` });
});
