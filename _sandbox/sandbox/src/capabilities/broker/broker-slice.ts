import { join } from "node:path";
import { BROKER_PORT } from "@intentic/constants";
import { envSuffix } from "@intentic/sandbox-contract/policy/capability-env";
import { contributionFor, contributionRegistry, type ResolvedContribution } from "../contributions.js";
import type { ExtensionHost } from "../extension-inventory/installed-extensions.js";
import { outwardActionsOf, type OutwardActions } from "./outward-actions.js";
import type { CardDeps } from "../../guard/card-offers.js";
import type { HoldDeps } from "../../guard/held-asks.js";
import { createOutwardGate, type OutwardGate, type OutwardGateDeps } from "../../guard/outbound-guard.js";
import type { ConversationGrants } from "../../roles/conversation-grants.js";
import type { CredentialGate } from "../../secrets/gates/credential-gate.js";
import type { SecretUsesStore } from "../../secrets/secret-uses.js";
import { fileSshKeyStore, SSH_KEYS_DIR, type SshKeyStore } from "../ssh-key-store.js";
import { brokerOf, brokerRoutes } from "./broker-routes.js";
import { type CredentialPolicyStore, credentialPolicyDocument, fileCredentialPolicy } from "./broker-policy.js";
import { createRulePrompts } from "./broker-prompts.js";
import { brokerSessions, type BrokerSessions } from "./broker-session.js";
import { daemonGitEnvOrNone } from "./daemon-git-env.js";
import type { RulePrompts } from "./broker-gateway.js";
import type { SshSignUse } from "./ssh-agent.js";
import { heldSshKeys } from "./ssh-agent-keys.js";
import { createSshAgentSockets, type SshAgentSockets } from "./ssh-agent-sockets.js";

// The credential broker's own state: the key the gateway's addresses are signed with and the owner's per-card policy,
// both beside the vault in the auth root, the card behind the `ask` rules (its passes kept with the conversation grants),
// and the SSH half: the private keys the sandbox holds (also in the auth root) and the ssh agent that signs with them.

// A registry name (`github/token`) whose credential the gateway holds, and the variables that reach its service instead.
export interface GatewayHeldSecret {
    readonly capability: string;
    readonly vars: readonly string[];
}

export interface BrokerSlice {
    // Whether a `{{secret:<capability>/<field>}}` reference names a credential the gateway holds, which no exit may then
    // resolve into a value: a command, a script or a page would hand the agent exactly what the gateway keeps from it.
    readonly gatewayHeld: (name: string) => Promise<GatewayHeldSecret | undefined>;
    readonly brokerSessions: BrokerSessions;
    readonly credentialPolicy: CredentialPolicyStore;
    readonly rulePrompts: RulePrompts & { readonly forget: (conversationId: string) => void };
    // Where the agent's shell reaches the gateway: loopback only, never relayed by netd.
    readonly gatewayOrigin: string;
    // Every private SSH key the sandbox holds; written by the ssh card and git access, read only by the ssh agent.
    readonly sshKeys: SshKeyStore;
    // The ssh agent's sockets: the owner's, and one per conversation (SSH_AUTH_SOCK in its turns).
    readonly sshAgent: SshAgentSockets;
    // The outward actions the enabled extensions declare (outward-actions.ts): what the guardrails are offered for, and
    // the commands the command guard and the turn's record recognise. Read off the cached inventory, so every turn may ask.
    readonly outwardActions: () => Promise<OutwardActions>;
    // The owner's guardrail on an outward action (guard/outbound-guard.ts), one for the daemon since it holds the cards a
    // call left up: what the command guard, the gateway and the messages door ask before something leaves.
    readonly outwardGate: OutwardGate;
    // The gateway's git rewrites for the git the daemon runs by itself (daemon-git-env.ts): a remote follow, the
    // turn-start sync, Fetch, Pull, Back up. Never throws; none when it cannot be read.
    readonly daemonGitEnv: () => Promise<Record<string, string>>;
}

export interface BrokerDeps {
    readonly authRoot: string;
    readonly cards: CardDeps;
    // Where a card whose request stopped waiting is held for the turn's close (guard/held-asks.ts).
    readonly hold: HoldDeps;
    // Where an `ask` rule's "allow requests like this in this conversation" is kept, listed and taken back.
    readonly conversationGrants: Pick<ConversationGrants, "all" | "of" | "allowRule" | "onChange">;
    // The installed connectors and connected cards, read live.
    readonly host: ExtensionHost;
    // Who may release a gated card's key for a signature: the gate every credential exit consults.
    readonly credentialGate: Pick<CredentialGate, "check">;
    readonly secretUses: Pick<SecretUsesStore, "record">;
    // The owner's guardrails and settings.json `actionRules` (tighten only), for the outward gate; read at each call.
    readonly outward: Pick<OutwardGateDeps, "guardrails" | "actionRules">;
    readonly warn: (message: string, error?: unknown) => void;
    // Where the ssh agent's sockets live; the container's own run directory unless a test moves it.
    readonly sshAgentDir?: string;
}

export const BROKER_KEY_FILE = "broker-session.key";

// The container's, so it dies with every process that could hold one of its socket paths; short, since a socket path
// must fit in 107 bytes with a 64-character conversation id in it. A daemon that is not root (one run on someone's own
// machine) cannot write /run, and gets a directory of its own user's under /tmp instead.
export const sshAgentDirFor = (uid: number | undefined): string => (uid === undefined || uid === 0 ? "/run/intentic/ssh" : `/tmp/intentic-ssh-${String(uid)}`);

// One ledger row per key and conversation a minute at most, as the gateway does: an rsync over many connections signs
// once per connection.
const SIGN_RECORD_EVERY_MS = 60_000;

const signRecorder = (secretUses: Pick<SecretUsesStore, "record">, warn: BrokerDeps["warn"]): ((use: SshSignUse) => void) => {
    const last = new Map<string, number>();
    return (use) => {
        const now = Date.now();
        const key = `${use.ledgerName}\u0000${use.conversationId ?? ""}`;
        if (use.approvedBy === undefined && now - (last.get(key) ?? 0) < SIGN_RECORD_EVERY_MS) {
            return;
        }
        last.set(key, now);
        void secretUses
            .record({
                name: use.ledgerName,
                lane: "ssh",
                detail: `ssh ${use.alias}`,
                ...(use.approvedBy !== undefined ? { approvedBy: use.approvedBy } : {}),
                at: now,
            })
            .catch((error: unknown) => warn(`ssh agent: the use of "${use.alias}" could not be recorded`, error));
    };
};

// The service an outward action's provider id names, as its card's catalog does (`slack` is Slack): what a person is
// asked about it reads that, never the id. The first card to declare the id, as for every other part of a card.
const serviceNameIn = (registry: ReadonlyMap<string, ResolvedContribution>, provider: string): string | undefined =>
    [...registry.values()].find(({ spec }) => spec.kind === "cli" && spec.id === provider)?.spec.catalog.name;

export const createBrokerSlice = ({ authRoot, cards, hold, conversationGrants, host, credentialGate, secretUses, outward, warn, sshAgentDir }: BrokerDeps): BrokerSlice => {
    const credentialPolicy = fileCredentialPolicy(join(authRoot, credentialPolicyDocument.path));
    const sessions = brokerSessions(join(authRoot, BROKER_KEY_FILE));
    const sshKeys = fileSshKeyStore(join(authRoot, SSH_KEYS_DIR));
    const gatewayHeld = async (name: string): Promise<GatewayHeldSecret | undefined> => {
        const slash = name.indexOf("/");
        if (slash === -1) {
            return undefined;
        }
        const id = name.slice(0, slash);
        const field = name.slice(slash + 1);
        const card = (await host.capabilities.list()).find((entry) => entry.id === id);
        if (card?.kind !== "cli") {
            return undefined;
        }
        const connector = contributionFor(await contributionRegistry(host), "cli", card.config);
        const broker = connector === undefined ? undefined : brokerOf(connector.spec);
        // allow(silent-catch): an unreadable policy reads as gateway delivery, which refuses the raw value rather than hands it over.
        const delivery = await credentialPolicy.of(id).then(
            (policy) => policy.delivery,
            () => "gateway" as const,
        );
        if (broker === undefined || delivery === "raw") {
            return undefined;
        }
        const routes = brokerRoutes(broker, card.config);
        if (!routes.some((route) => route.fields.includes(field))) {
            return undefined;
        }
        const suffix = envSuffix(id);
        return { capability: id, vars: routes.flatMap((route) => (route.env === undefined ? [] : [`${route.env}_${suffix}`])) };
    };
    const gatewayOrigin = `http://127.0.0.1:${String(BROKER_PORT)}`;
    return {
        gatewayHeld,
        daemonGitEnv: () => daemonGitEnvOrNone({
            workspace: host.workspace,
            files: host.files,
            capabilities: host.capabilities,
            config: host.config,
            brokerSessions: sessions,
            gatewayOrigin,
            credentialPolicy,
        }),
        brokerSessions: sessions,
        outwardActions: () => outwardActionsOf(host),
        outwardGate: createOutwardGate({ ...outward, cards, hold, serviceName: async (provider) => serviceNameIn(await contributionRegistry(host), provider) }),
        credentialPolicy,
        rulePrompts: createRulePrompts({ ...cards, grants: conversationGrants, hold, warn }),
        gatewayOrigin,
        sshKeys,
        sshAgent: createSshAgentSockets({
            dir: sshAgentDir ?? sshAgentDirFor(process.getuid?.()),
            tag: sessions.tag,
            keys: heldSshKeys({
                keys: sshKeys,
                capabilities: () => host.capabilities.list(),
                delivery: async (capability) => (await credentialPolicy.of(capability)).delivery ?? "gateway",
                warn,
            }),
            credentialGate,
            used: signRecorder(secretUses, warn),
            warn,
        }),
    };
};
