import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { PhoneFacts, PhoneScopes } from "@intentic/sandbox-contract/schemas/phone";
import type { PhonePolicy, PhoneSignalsAsk, PhoneSignalsBatch } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Logger } from "pino";
import type { Audience } from "../../push/push-audience.js";
import type { PhoneRulesStore } from "./phone-rules-store.js";
import type { PhoneSignalsStore } from "./phone-signals-store.js";

// The phone's half of its rules, as its JSON-RPC client answers it.
export interface RulesClient {
    setRules(policy: PhonePolicy, options?: { readonly signal?: AbortSignal }): Promise<unknown>;
    signals(ask: PhoneSignalsAsk, options?: { readonly signal?: AbortSignal }): Promise<PhoneSignalsBatch>;
    describe(input?: undefined, options?: { readonly signal?: AbortSignal }): Promise<Pick<PhoneFacts, "rules">>;
}

// What a phone's rules (phone-rules.ts) reach of the rest of the daemon.
export interface PhoneRulesDeps {
    readonly store: PhoneRulesStore;
    readonly signals: PhoneSignalsStore;
    // The phone cards of this sandbox, by id.
    readonly phones: () => Promise<readonly string[]>;
    readonly client: (id: string) => RulesClient | undefined;
    readonly whenOnline: (id: string, timeoutMs: number) => Promise<boolean>;
    readonly wake: (id: string) => Promise<boolean>;
    readonly orgPolicy: () => Promise<Pick<OrgPolicy, "phoneRules"> | undefined>;
    readonly ownerEmail: () => Promise<string | undefined>;
    readonly hasAccess: (email: string) => Promise<boolean>;
    // Whether somebody who does not manage this sandbox has agents here that run commands.
    readonly runsCommands: (email: string) => Promise<boolean>;
    // Sets what the phone's card lets this sandbox's agents do on it, and tells the phone. Never throws: the phone is
    // managed, or let go, whether or not its card could be written.
    readonly switches: (id: string, to: PhoneScopes) => Promise<void>;
    // Midnight of the day `at` falls in, on the sandbox's clock: what the agent's daily bound counts from.
    readonly dayStart: (at: number) => Promise<number>;
    readonly notify: (notification: PushNotification, to: Audience) => void;
    readonly withdraw: (notification: PushNotification & { readonly tag: string }) => void;
    // Hands one signal to whatever listens to phones. Never throws: by now the signal counts as read, and the rules must
    // still be told of the one after it.
    readonly report: (message: ListenerMessage) => void;
    readonly changed: () => void;
    readonly logger: Pick<Logger, "warn" | "info">;
    readonly now: () => number;
}

// How long a phone has to answer one call.
export const CALL_MS = 30_000;
