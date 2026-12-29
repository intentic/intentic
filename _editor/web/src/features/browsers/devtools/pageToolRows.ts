import { foldRows } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { isApplePlatform } from "@intentic/ui/keys";
import type { MenuItem } from "primevue/menuitem";
import { streamStatsShown, toggleStreamStats } from "../../../models/browsers/media/streamStats";
import type { PageTools } from "./usePageTools";

// The browser menu's tools for whoever builds the page rather than reads it: DevTools, the source, a recording, and the
// stream's own numbers, behind one row. A recording under way is stopped from the menu itself. Each says its chord where
// one reaches it from the picture (keyIntent.ts): a Mac opens DevTools on ⌥⌘I where a PC has F12.

export const pageToolRows = (tools: PageTools, streams: boolean): MenuItem[] => {
    const mac = isApplePlatform();
    const records = tools.recording.value !== undefined;
    return [
        ...(records ? [{ label: t(`browsers.tools.stopRecording`), icon: `stop`, command: () => void tools.toggleRecording() }] : []),
        ...foldRows({ label: t(`browsers.tools.more`), icon: `wrench` }, [
            { label: t(`browsers.tools.devtools`), icon: `wrench`, shortcut: mac ? `⌥⌘I` : `F12`, command: tools.toggleDevtools },
            { label: t(`browsers.tools.viewSource`), icon: `code`, command: () => void tools.viewSource() },
            ...(records ? [] : [{ label: t(`browsers.tools.record`), icon: `circle-fill`, command: () => void tools.toggleRecording() }]),
            ...(streams
                ? [{ label: streamStatsShown.value ? t(`browsers.media.hideStats`) : t(`browsers.media.showStats`), icon: `wave-pulse`, command: toggleStreamStats }]
                : []),
        ]),
    ];
};
