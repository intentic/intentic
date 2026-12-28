import { isDeepStrictEqual } from "node:util";
import { errorMessage } from "@intentic/base/errors";
import type { RunnerRules } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { adoptDefinitionSettings } from "../definition/apply-definition.js";
import { emitDefinitionToml, parseDefinitionToml, settingsDefinition } from "../definition/definition.js";
import type { RunnerClient, RunnerHub } from "./runner-peer.js";

/* A RUNNER RUNS BY ITS PARENT'S RULES, NEVER BY ITS OWN (2026-12-28). Its settings were sent once, as it was made, and
   after that only by a press of Sync; its privacy shield and guardrails never, so it answered both with the defaults of a
   sandbox nobody has set up: the shield on, trusting no one, and Comfort. omen's runner turned Devin away for the shield
   while the owner's was off and trusted it, and would have run a Secure sandbox's turns in Comfort.

   All of them go together (RunnerRulesSchema): on every connect, whenever one is saved here, so a turn already running
   there follows too, and before every turn, which is not sent to a runner that did not take them (runner-dispatch.ts).
   A build from before this is still sent its settings, by the door it has. */

/** What the rules are read from. */
export interface RunnerRulesSource {
    readonly sandboxSettings: Pick<Services["sandboxSettings"], "get">;
    readonly privacyShield: Pick<Services["privacyShield"], "status">;
    readonly guardrails: Pick<Services["guardrails"], "read">;
}

export type RunnerRulesServices = RunnerRulesSource & {
    readonly runnerHub: Pick<RunnerHub, "client" | "state" | "announce">;
    readonly logger: Pick<Services["logger"], "info" | "warn">;
};

/** Whether a runner's build runs by the rules it is sent (`parent-rules`); one that does not keeps a shield and guardrails of its own. */
export const followsRules = (services: { readonly runnerHub: Pick<RunnerHub, "state"> }, runnerId: string): boolean =>
    services.runnerHub.state(runnerId).announced?.capabilities?.includes("parent-rules") === true;

const rulesOf = async (services: RunnerRulesSource): Promise<RunnerRules> => {
    const [definition, { policy, providers }, { guardrails }] = await Promise.all([
        settingsDefinition(services),
        services.privacyShield.status(),
        services.guardrails.read(),
    ]);
    // A model this sandbox serves is one whose words never leave it. The runner has none of its connections to tell that
    // by, so it is told as trust.
    const local = providers.filter((provider) => provider.local).map((provider) => provider.id);
    return {
        definitionToml: emitDefinitionToml(definition),
        privacy: { ...policy, trusted: [...new Set([...policy.trusted, ...local])] },
        guardrails,
    };
};

// The sends over one socket, one after another: each reads the rules as its own turn comes, so the last to arrive is
// never the older of two.
const sends = new WeakMap<RunnerClient, Promise<unknown>>();
const afterEarlier = <T>(client: RunnerClient, send: () => Promise<T>): Promise<T> => {
    const sent = (sends.get(client) ?? Promise.resolve()).then(send);
    sends.set(
        client,
        // its own caller hears the failure; the next send goes whatever this one came to
        sent.catch(() => undefined),
    );
    return sent;
};

const deliver = async (services: RunnerRulesServices, id: string, client: RunnerClient): Promise<void> => {
    const rules = await rulesOf(services);
    const { definitionToml } = rules;
    if (followsRules(services, id)) {
        await client.followRules(rules);
    } else if (services.runnerHub.state(id).announced?.definitionToml !== definitionToml) {
        await client.applyDefinition({ toml: definitionToml });
    }
    // It runs what was sent now, so its drift lines are measured against that rather than its hello.
    const { announced } = services.runnerHub.state(id);
    if (announced !== undefined && announced.definitionToml !== definitionToml && services.runnerHub.client(id) === client) {
        services.runnerHub.announce(id, { ...announced, definitionToml });
    }
};

/**
 * Sends a connected runner this sandbox's rules. Never throws: answers why a runner that should run by them did not take
 * them, undefined when it did, when it is not connected, and for an older build, which takes what it can.
 */
export const sendRunnerRules = async (services: RunnerRulesServices, id: string): Promise<string | undefined> => {
    const client = services.runnerHub.client(id);
    if (client === undefined) {
        return undefined;
    }
    try {
        await afterEarlier(client, () => deliver(services, id, client));
        return undefined;
    } catch (err) {
        const follows = followsRules(services, id);
        services.logger[follows ? "warn" : "info"]({ err, id }, "runners: this runner did not take this sandbox's rules");
        return follows ? errorMessage(err) : undefined;
    }
};

/**
 * Sends the rules to every connected runner whenever one of them is saved here; answers its stop. `onSettings` hears every
 * change of the settings, a hand edit of their file included (settings-store.ts onSettingsFileChange).
 */
export const shareRunnerRules = (
    services: RunnerRulesServices & Pick<Services, "privacyShield" | "guardrails" | "runnerHub">,
    onSettings: (listener: () => void) => () => void,
): (() => void) => {
    const send = (): void => {
        for (const id of services.runnerHub.connected()) {
            void sendRunnerRules(services, id);
        }
    };
    const stops = [onSettings(send), services.privacyShield.onPolicySet(send), services.guardrails.onSet(send)];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};

/** The runner's half: its parent's rules in place of its own. One already held is not written again, since every turn sends them. */
export const adoptRules = async (services: Pick<Services, "sandboxSettings" | "privacyShield" | "guardrails">, rules: RunnerRules): Promise<void> => {
    if (!isDeepStrictEqual(await services.privacyShield.policy(), rules.privacy)) {
        await services.privacyShield.setPolicy(rules.privacy);
    }
    const held = await services.guardrails.read();
    if (held.unreadable || !isDeepStrictEqual(held.guardrails, rules.guardrails)) {
        await services.guardrails.update(() => rules.guardrails);
    }
    if (emitDefinitionToml(await settingsDefinition(services)) !== rules.definitionToml) {
        await adoptDefinitionSettings(services, parseDefinitionToml(rules.definitionToml));
    }
};
