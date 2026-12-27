import { oc } from "@orpc/contract";
import { z } from "zod";
import { RemoteStartInputSchema, RemoteStartResultSchema } from "../schemas/device-remote.js";
import { PhoneFactsSchema, PhoneScopesSchema } from "../schemas/phone.js";
import { PhonePolicySchema, PhoneSignalsAskSchema, PhoneSignalsBatchSchema } from "../schemas/phone-rules.js";
import { OkSchema } from "../schemas/shared.js";

// What a connected phone can be asked, over the socket its app opened; the phone answers, the daemon asks, inverted
// as every peer door is, since a phone cannot be dialled. Carried as JSON-RPC rather than oRPC frames
// (protocol/doors/phone-protocol.ts says why); each key here is a JSON-RPC method name.
// `mcp` stays one opaque procedure so the app can gain a tool without a matching daemon release.
export const phoneContract = {
    // Refetched on connect and each card read: the person changes the app's access in Android's settings, not here.
    describe: oc.output(PhoneFactsSchema),
    // Pushed on connect and on every card edit; enforced by the app, never checked here. The daemon sends the card's
    // whole config, so its `platform` is accepted and ignored. Not strict, unlike a computer's: the app ships on its own
    // schedule, and it reads a switch it does not know as off rather than refusing the grant and dropping the link.
    setScopes: oc.input(PhoneScopesSchema.extend({ platform: z.string().optional() })).output(OkSchema),
    // Liveness and keepalive; a failure means the phone went away, not that it is merely quiet.
    ping: oc.output(OkSchema),
    // One MCP JSON-RPC message forwarded verbatim in both directions.
    mcp: oc.input(z.unknown()).output(z.unknown()),
    // The rules the phone holds its apps to by itself, whole, on connect and on every change. Asked only of an app that lists
    // `rules` in its facts' features; an older one is never sent rules it would drop in silence.
    setRules: oc.input(PhonePolicySchema).output(OkSchema),
    // What happened since the last signal the daemon kept. Asked on connect and whenever the phone says it has some
    // (PHONE_SIGNALS_READY), so the phone still only answers; asking also tells it which ones it may forget.
    signals: oc.input(PhoneSignalsAskSchema).output(PhoneSignalsBatchSchema),
    // A person opens the phone's screen: the app dials `/system/device-uplink` as a computer's remoted does and serves
    // the picture there itself (schemas/device-remote.ts has the input and the answer). Asked only of an app that lists
    // `remote` in its facts' features; refused while the card's `remoteView` is off or the phone is paused.
    remoteStart: oc.input(RemoteStartInputSchema).output(RemoteStartResultSchema),
};
