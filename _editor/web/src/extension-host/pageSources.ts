import type { Disposable, IntenticApi } from "@intentic/extension-api";
import { registerAskSource } from "../features/asks/askSources";
import { registerContactSource } from "../features/contacts/sources/contactSources";
import { registerInboxSource } from "../features/inbox/inboxSources";

// The three places of the host that draw what every extension hands them: the Inbox of findings (2.81.0), the Agents
// board's Attention lane, for what waits on a person (2.82.0; a page of its own, Asks, until 2026-12-31), and the Contacts
// page, for whom an extension talks with (2.112.0), whose rows open one of its side views. A source names
// one of this extension's own declared views as where its rows are handled in depth, which an Inbox source's then leaves
// the rail for (features/inbox/inboxSources.ts, features/asks/askSources.ts); one naming a view the manifest does not
// declare is refused. An ask's source may name none, where the board opens its asks in place (2.114.0).
export const pageSourcesApi = (
    extensionId: string,
    declaredViews: ReadonlyMap<string, unknown>,
    declaredSideViews: ReadonlyMap<string, unknown>,
    track: (disposable: Disposable) => Disposable,
): Required<Pick<IntenticApi, `inbox` | `asks` | `contacts`>> => {
    const ownView = <Source extends { readonly view?: string | undefined }>(page: string, source: Source, [declared, point]: readonly [ReadonlyMap<string, unknown>, string] = [declaredViews, `views`]): Source => {
        if (source.view !== undefined && !declared.has(source.view)) {
            throw new Error(`${page} source's view "${source.view}" is not declared in the manifest's contributes.${point}`);
        }
        return source;
    };
    return {
        inbox: { register: (source) => track(registerInboxSource(extensionId, ownView(`inbox`, source))) },
        asks: { register: (source) => track(registerAskSource(extensionId, ownView(`asks`, source))) },
        contacts: { register: (source) => track(registerContactSource(extensionId, ownView(`contacts`, source, [declaredSideViews, `sideViews`]))) },
    };
};
