import { channelId } from "@intentic/sandbox-contract/schemas/push";
import { pushContract } from "@intentic/sandbox-contract/contracts/push.contract";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { guestMayRegister } from "./guest-channel.js";

export type PushRoutesDeps = Pick<Services, "config" | "push" | "pushSender">;

// The device's half of push: read the VAPID public key and this device's registration state, register, unregister, send
// a test, and read back what a notification said. Every route identifies a device by channelId (a browser's endpoint or
// a native relay's deviceId); the daemon never invents that identity.
export const createPushRoutes = (services: PushRoutesDeps) => {
    const i = implement(pushContract).$context<OrpcContext>();
    return {
        config: i.config.handler(async ({ input, context }) => {
            const [keys, channels, reach] = await Promise.all([services.push.keys(), services.push.list(), services.push.reach(context.identity?.email)]);
            // A device registered before devices named their person hears only the sandbox's own news (push.ts): the
            // person whose editor asks after it, signed in, is whose it is, and from now on it hears what they do.
            const unnamed = channels.find((entry) => channelId(entry) === input.id && entry.member === undefined);
            if (unnamed !== undefined && context.identity !== undefined) {
                await services.push.add(unnamed, context.identity.email);
            }
            return {
                publicKey: keys.publicKey,
                // Answered for the asking device specifically, so the toggle can tell "no row" apart from "granted but
                // not notified".
                subscribed: input.id !== undefined && channels.some((entry) => channelId(entry) === input.id),
                reach,
            };
        }),
        // The caller's own, by their verified identity, so nobody turns down what reaches somebody else.
        reach: i.reach.handler(async ({ input, context }) => {
            if (context.identity === undefined) {
                throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to choose for" });
            }
            await services.push.setReach(context.identity.email, input.reach);
            return { ok: true } as const;
        }),
        // Filed under the caller's verified identity, never one the device names, so a notification skips only the
        // devices of the member who is looking.
        subscribe: i.subscribe.handler(async ({ input, context }) => {
            if (context.identity?.tier === "guest" && !guestMayRegister(input, services.config.platform.url)) {
                throw new ORPCError("BAD_REQUEST", { message: "That is not an address a browser or the Intentic app is notified at." });
            }
            await services.push.add(input, context.identity?.email);
            return { ok: true } as const;
        }),
        // A device is known by an id only it and this sandbox hold, so naming one is holding it; a guest is held to their
        // own all the same, and told no different about another's.
        unsubscribe: i.unsubscribe.handler(async ({ input, context }) => {
            const guest = context.identity?.tier === "guest" ? context.identity.email.toLowerCase() : undefined;
            if (guest !== undefined && !(await services.push.list()).some((channel) => channelId(channel) === input.id && channel.member?.toLowerCase() === guest)) {
                return { ok: true } as const;
            }
            await services.push.remove(input.id);
            return { ok: true } as const;
        }),
        // Only what was sent to the caller's own devices, and the same not-found for a tag that was never sent, one sent only
        // to someone else, one no longer kept and a caller with no member identity, so asking reveals nothing.
        notification: i.notification.handler(({ input, context }) => {
            const sent = context.identity === undefined ? undefined : services.pushSender.sent(input.tag, context.identity.email);
            if (sent === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "No notification under this tag was sent to your devices, or it is no longer kept." });
            }
            return sent;
        }),
        // To the presser's own devices whether or not they are at a screen, since pressing this test always sends and a
        // silent no-op would prove nothing; never anyone else's phone. Reports the delivered count and refuses OK on zero,
        // since "no row" and "every send refused" look identical otherwise.
        test: i.test.handler(async ({ context }) => {
            const { delivered, failed } = await services.pushSender.test(
                { title: "intentic", body: "Notifications are working.", tag: "intentic-test" },
                context.identity?.email,
            );
            if (delivered === 0) {
                throw new ORPCError("PRECONDITION_FAILED", {
                    message:
                        failed === 0
                            ? "No device is registered with this sandbox: turn the toggle off and on again to register this one."
                            : "Every registered device refused the send, so their registrations were dropped. Turn the toggle off and on again to re-register this device.",
                });
            }
            return { delivered };
        }),
    };
};
