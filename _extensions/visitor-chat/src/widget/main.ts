import { embedEndpointOf, type EmbedEndpoint, embedScript } from "@intentic/sandbox-contract/embed";
import type { WidgetConfig } from "../widget-wire.js";
import type { CreatePanel, PanelScript } from "./host.js";
import { VisitorChatElement } from "./launcher.js";
import { DOOR, fetchConfig } from "./transport.js";

// Embed entry point, loaded via a single <script data-automation> tag on the customer's page; origin comes from the
// script's own src, `data-base` overrides it behind a proxy.

const TAG = "intentic-visitor-chat";

// Read at module scope, while this script's body is still executing: the extension's door, or the path a snippet
// pasted before 2026-11-26 names, which the sandbox forwards there.
const ownScript = embedScript("/visitor-chat/widget.js") ?? embedScript("/webchat/widget.js");

// The panel's script, from beside this one and by the build the chat's settings name, so a browser that has it asks nobody. It
// carries the page's own nonce where this tag had one, since a policy that let this script in is asked about that one too.
const panelLoader = ({ base }: EmbedEndpoint, { panel }: WidgetConfig, nonce: string) => (): Promise<CreatePanel> =>
    new Promise((resolve, reject) => {
        const script: PanelScript = document.createElement("script");
        const fail = (): void => {
            script.remove();
            reject(new Error("its panel did not load"));
        };
        script.addEventListener("load", () => (script.intenticPanel === undefined ? fail() : resolve(script.intenticPanel)));
        script.addEventListener("error", fail);
        script.async = true;
        script.nonce = nonce;
        script.src = `${base}/${DOOR}/panel.js${panel === undefined ? "" : `?v=${panel}`}`;
        document.head.append(script);
    });

const boot = async (script: HTMLScriptElement): Promise<void> => {
    const endpoint = embedEndpointOf(script);
    if (endpoint === undefined) {
        // Only failure logged to console; every other failure surfaces inside the panel instead.
        console.error(`[intentic] the Visitor chat embed needs data-automation="<automation id>"`);
        return;
    }

    // Doubles as the reachability probe: a sleeping sandbox or disallowed origin lands here, rendering nothing.
    const config = await fetchConfig(endpoint).catch((error: unknown) => {
        console.error(`[intentic] Visitor chat is unavailable:`, error);
        return undefined;
    });
    if (config === undefined) {
        return;
    }

    if (customElements.get(TAG) === undefined) {
        customElements.define(TAG, VisitorChatElement);
    }
    const element = document.createElement(TAG) as VisitorChatElement;
    element.configure(config, endpoint, panelLoader(endpoint, config, script.nonce));
    document.body.append(element);
};

if (ownScript === null) {
    console.error(`[intentic] the Visitor chat embed could not find its own <script> tag`);
} else {
    void boot(ownScript);
}
