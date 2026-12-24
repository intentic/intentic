import type { HarnessCredential } from "../agent/providers/agent-request.js";
import type { PrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { opt } from "../opt.js";
import { tokenDigest } from "./gateway/current-credential.js";
import type { PrivacyShield } from "./privacy-shield.js";

// Puts a Claude Code harness credential behind the privacy shield's gateway: the harness then sends every model request,
// its own compaction, subagents and web-fetch summaries included, to the gateway, which forwards it where the credential
// would have sent it. A subscription token goes only to the gateway on this machine and from there only to Anthropic,
// pinned in the signed session, so the rule that it never reaches a foreign endpoint holds.
//
// A stored Claude account's turn goes through the same gateway with the shield off too (`relay`): the gateway sends the
// account's current token in place of the one the CLI was started with, so a rotation never reaches a running turn
// (gateway/current-credential.ts).

const ANTHROPIC_API = "https://api.anthropic.com";

// Where a native Claude request goes with no base URL of the turn's own: the container's, else Anthropic's.
export const anthropicUpstream = (): string => {
    const configured = process.env["ANTHROPIC_BASE_URL"]?.trim();
    return configured === undefined || configured === "" ? ANTHROPIC_API : configured;
};

// Whether a base URL is Anthropic's own API, which a CLI sending to the gateway in its place must be told it is
// (harness-credentials.ts), or it turns off what it offers only there.
export const isAnthropicApi = (url: string): boolean => URL.parse(url)?.host === new URL(ANTHROPIC_API).host;

export const upstreamOf = (credential: HarnessCredential): string =>
    credential.kind === "routed" ? credential.baseUrl : anthropicUpstream();

// The credential as the harness should spend it: unchanged while the shield is off, except a stored Claude account's
// token, which goes through the gateway either way. `account` names the stored account the token belongs to, absent for
// the container's own. A policy that can't be read throws, which refuses the turn rather than running it unshielded.
export const shieldHarnessCredential = async (
    shield: Pick<PrivacyShield, "baseUrlFor" | "gatewayUrl">,
    credential: HarnessCredential,
    session: { readonly provider: string; readonly conversationId?: string | undefined; readonly account?: string | undefined; readonly run?: string | undefined },
): Promise<HarnessCredential> => {
    const relay = credential.kind === "claude-oauth" && session.account !== undefined ? { account: session.account, held: tokenDigest(credential.token) } : undefined;
    const minted = { provider: session.provider, upstream: upstreamOf(credential), conversationId: session.conversationId, ...opt("relay", relay), ...opt("run", session.run) };
    const gateway = await shield.baseUrlFor(minted);
    if (gateway !== undefined) {
        return { ...credential, gateway };
    }
    return credential.kind === "claude-oauth" && relay !== undefined ? { ...credential, relay: await shield.gatewayUrl(minted) } : credential;
};

// OpenCode's one shared server fixes its providers' base URLs at spawn, so a shield turned on while it serves other
// conversations reaches it only once they finish: until then a turn on it would go past the gateway. Asked before every
// turn on it, which is also what restarts an idle server booted the old way.
export const sharedServerRefusal = async (
    shield: Pick<PrivacyShield, "refusal">,
    shielded: () => Promise<boolean>,
    provider: string,
    conversationId: string | undefined,
): Promise<PrivacyRefusal | undefined> => {
    // allow(silent-catch): a server whose standing can't be read is taken to be in front of no gateway, which refuses an
    // untrusted provider while the shield masks and nothing else.
    const behind = await shielded().catch(() => false);
    return shield.refusal({ provider, conversationId, route: behind ? "gateway" : "shared-server" });
};
