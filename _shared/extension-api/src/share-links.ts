import type { sandboxContract } from "@intentic/sandbox-contract";
import type { ContractRouterClient } from "@orpc/contract";
import type { SandboxProcedureInput } from "./api.js";

// A shared link as the daemon answers it (`shareLinks.create`): what `api.shareLinks.open` closes on.
export type SharedLink = Awaited<ReturnType<ContractRouterClient<typeof sandboxContract>["shareLinks"]["create"]>>;

// What the Share dialog opens on: a new link to a file, folder or conversation, headed `title` (else the path's own
// name), or a link already made, by its id.
export type ShareLinkTarget =
    | { readonly source: SandboxProcedureInput<"shareLinks.create">["source"]; readonly title?: string | undefined }
    | { readonly id: string };

// The host's Share dialog (2.69.0): a file, folder or conversation shared as a link that keeps opening while the sandbox
// is off, from an encrypted copy the platform keeps and cannot read. A new link's form asks who may open it and until
// when; a link already made opens in the same form to change those. The same dialog also shares Live from the sandbox,
// the only way where the platform keeps no links: a conversation as a link the sandbox keeps itself, a file or folder as a
// copy in `public/`, which has no link record, so it answers undefined. The list itself is `api.sandbox.rpc.shareLinks.list()`, gated as any read.
export interface ShareLinksApi {
    /* Answers the link the dialog closed on, or undefined when it closed with nothing made or changed. */
    open(target: ShareLinkTarget): Promise<SharedLink | undefined>;
}
