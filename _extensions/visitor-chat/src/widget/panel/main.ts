import { wear } from "../dom.js";
import type { CreatePanel, PanelScript } from "../host.js";
import { storedDisplayName } from "../identity.js";
import { panelStyles } from "./styles.js";
import { Talk } from "./talk.js";
import { createGate, createView, type PanelView } from "./view.js";
import { wordsFor } from "./words.js";

/* THE PANEL'S SCRIPT (dist/panel.js): what the launcher fetches once somebody goes for it. It leaves what makes a panel on its
   own tag, where the launcher that added that tag finds it. */

export const createPanel: CreatePanel = (host) => {
    const words = wordsFor(navigator.language);
    const gate = createGate(host, words);
    let view: PanelView | undefined;
    const talk = new Talk({
        config: host.config,
        endpoint: host.endpoint,
        words,
        gate: () => gate,
        changed: () => view?.draw(),
        streamed: () => view?.drawSoon(),
        news: (news) => host.news(news),
        reach: (offline) => host.reach(offline),
    });
    talk.displayName = storedDisplayName(host.config.automationId);
    talk.start();
    return {
        toggle: (open) => {
            if (view === undefined) {
                wear(host.root, panelStyles(host.config.position));
                view = createView(host, talk, words, gate);
            }
            view.toggle(open);
        },
        seen: () => talk.look(),
        attach: () => talk.start(),
        detach: () => {
            talk.stop();
            view?.dispose();
        },
    };
};

// Absent where a test takes this module by its name.
const tag = document.currentScript as PanelScript | null;
if (tag !== null) {
    tag.intenticPanel = createPanel;
}
