import type { Disposable, IntenticApi } from "@intentic/extension-api";
import { registerAskSource } from "../features/asks/askSources";
import { registerInboxSource } from "../features/inbox/inboxSources";

// The two places of the host that draw what every extension hands them: the Inbox of findings (2.81.0) and the Agents
// board's Attention lane, for what waits on a person (2.82.0; a page of its own, Asks, until 2026-12-31). A source names
// one of this extension's own declared views as where its rows are handled in depth, which an Inbox source's then leaves
// the rail for (features/inbox/inboxSources.ts, features/asks/askSources.ts); one naming a view the manifest does not
// declare is refused.
export const pageSourcesApi = (
    extensionId: string,
    declaredViews: ReadonlyMap<string, unknown>,
    track: (disposable: Disposable) => Disposable,
): Required<Pick<IntenticApi, `inbox` | `asks`>> => {
    const ownView = <Source extends { readonly view: string }>(page: string, source: Source): Source => {
        if (!declaredViews.has(source.view)) {
            throw new Error(`${page} source's view "${source.view}" is not declared in the manifest's contributes.views`);
        }
        return source;
    };
    return {
        inbox: { register: (source) => track(registerInboxSource(extensionId, ownView(`inbox`, source))) },
        asks: { register: (source) => track(registerAskSource(extensionId, ownView(`asks`, source))) },
    };
};
