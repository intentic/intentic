import { z } from "zod";
import { RunnerDefinitionAppliedSchema, RunnerLabelSchema, RunnersListSchema } from "../protocol/doors/runner-protocol.js";
import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/stream-of.js";
import { DeviceFlowLineSchema } from "../schemas/devices.js";
import { HostsListSchema } from "../schemas/hosts.js";
import { PhonesListSchema, PhoneWakeRegistrationSchema } from "../schemas/phone.js";
import { OkSchema } from "../schemas/shared.js";
import { PeerPairingAnswerSchema, StandingKeySchema } from "../schemas/short-codes.js";
import { WebExtDownloadPassSchema, WebExtsListSchema } from "../schemas/webext.js";

// The machines paired with this sandbox, each kind behind a door of its own: computers (`hosts`), browsers (`webext`),
// phones and runners. Here is what a person does with them: the roster, a single-use pairing minted for one id, and an
// enrollment dropped. A machine's own side of its door, redeeming the pairing and dialling in, carries the machine's
// credential and stays raw (`POST /system/<door>/enroll`, `GET /system/<door>/connect`).
const peerRoute = procedure.meta({ control: "never" });
const peerPress = peerRoute.meta({ panel: false });
const PeerIdSchema = z.object({ id: z.string() });
// A new runner's name, which is its id and its container's name on that computer.
const RunnerNameSchema = z.string().max(60).regex(/^[a-z0-9-]+$/, "lowercase letters, digits and dashes");
const PairingFor = (what: string) => z.object({ query: z.object({ id: z.string().describe(what) }) });

export const peersContract = {
    hosts: peerRoute
        .route({
            method: "GET",
            path: "/system/hosts",
            summary: "The computers connected to this sandbox",
            description:
                "One row per computer, online or not, with each environment on it (Windows itself, a WSL distro) and what it last said of itself: its system, its agent's version and when it was last seen.",
        })
        .output(HostsListSchema),
    pairHost: peerPress
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/system/hosts/pair",
            inputStructure: "detailed",
            summary: "Mint a pairing for a computer",
            description:
                "A single-use token, and a short code that stands for it in the install command. It connects one computer to the card named, and lapses unredeemed after ten minutes.",
        })
        .input(PairingFor("The computer's card, which has to exist already."))
        .output(PeerPairingAnswerSchema),
    keepHost: peerPress
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/system/hosts/standing-key",
            inputStructure: "detailed",
            summary: "Mint a standing key for a computer",
            description:
                "What an Intentic OS computer connects with by itself after its system was installed anew, saved as `intentic-enroll.json` on the install stick. It does not lapse and works each time that computer is not connected. Minting another ends the last one, and so does cutting the computer off. With `several`, any number of computers connect with it, each on a card of its own that starts out like this one.",
        })
        .input(
            z.object({
                query: z.object({
                    id: z.string().describe("The computer's card, which has to exist already."),
                    several: z.stringbool().optional().describe("Whether several computers are installed with it: each other one gets a card like this one."),
                }),
            }),
        )
        .output(StandingKeySchema),
    removeHost: peerPress
        .meta({ agent: "card" })
        .route({
            method: "DELETE",
            path: "/system/hosts/{id}",
            summary: "Cut a computer off",
            description: "Drops its enrollment and closes its connection. Its agent stays installed there until somebody removes it at that computer.",
        })
        .input(PeerIdSchema)
        .output(OkSchema),
    browsers: peerRoute
        .route({
            method: "GET",
            path: "/system/webext",
            summary: "The browsers connected through the extension",
            description: "One row per browser, online or not, with what its owner allows the sandbox to do in it.",
        })
        .output(WebExtsListSchema),
    pairBrowser: peerPress
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/system/webext/pair",
            inputStructure: "detailed",
            summary: "Mint a pairing for a browser",
            description: "A single-use token the extension redeems to connect one browser to the card named.",
        })
        .input(PairingFor("The browser's card, which has to exist already."))
        .output(PeerPairingAnswerSchema),
    // Whoever may upload here may send a download here, from a browser that is no connection of this sandbox's.
    passDownload: peerPress
        .meta({ floor: "writer" })
        .route({
            method: "POST",
            path: "/system/webext/download/pass",
            summary: "Let a browser send one download here",
            description: "A pass for one file of your downloads in the Intentic app's browser, which lands in this workspace's `downloads/`. It opens nothing else, and lapses by itself.",
        })
        .input(z.object({ upload: z.uuid().describe("What the browser calls this sending.") }))
        .output(WebExtDownloadPassSchema),
    removeBrowser: peerPress
        .meta({ agent: "card" })
        .route({
            method: "DELETE",
            path: "/system/webext/{id}",
            summary: "Cut a browser off",
            description: "Drops its enrollment and closes its connection. The extension stays installed there.",
        })
        .input(PeerIdSchema)
        .output(OkSchema),
    phones: peerRoute
        .route({
            method: "GET",
            path: "/system/phones",
            summary: "The phones paired with this sandbox",
            description: "One row per phone, connected now or not, with whether the sandbox can wake it.",
        })
        .output(PhonesListSchema),
    pairPhone: peerPress
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/system/phones/pair",
            inputStructure: "detailed",
            summary: "Mint a pairing for a phone",
            description: "A single-use token the phone's app redeems, scanned from the pairing's QR code.",
        })
        .input(PairingFor("The phone's card, which has to exist already."))
        .output(PeerPairingAnswerSchema),
    removePhone: peerPress
        .meta({ agent: "card" })
        .route({
            method: "DELETE",
            path: "/system/phones/{id}",
            summary: "Unpair a phone",
            description: "Drops its enrollment and closes its connection. The app stays on the phone.",
        })
        .input(PeerIdSchema)
        .output(OkSchema),
    // The editor hands over the push-relay channel it registered for a phone, so the sandbox can wake it.
    wakePhone: peerRoute
        .route({
            method: "POST",
            path: "/system/phones/{id}/wake",
            summary: "Let this sandbox wake a phone",
            description: "Keeps the push channel the editor registered for the phone, so a call for a sleeping phone can ask it to connect.",
        })
        .input(PhoneWakeRegistrationSchema.extend(PeerIdSchema.shape))
        .output(OkSchema),
    runners: peerRoute
        .route({
            method: "GET",
            path: "/system/runners",
            summary: "The runners a conversation can be placed on",
            description:
                "One row per runner: the computer it is on, whether it is connected, how full that computer is, and where its build or its settings differ from this sandbox's.",
        })
        .output(RunnersListSchema),
    // (2026-12-28) The Devices view's "Add runner" and "Remove runner" as calls of their own, which an agent may be allowed
    // to press: the route behind those buttons (`system.manageDeviceSandbox`) drives every sandbox on the computer.
    addRunner: peerPress
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/system/runners/add",
            summary: "Add a runner on a computer",
            description:
                "Builds a runner of this sandbox on a connected computer and pairs it, with this sandbox's settings and tools. The answer is a stream of what that computer prints, ending in its result, and takes a few minutes the first time. Refused where this sandbox already has a runner of that name.",
        })
        .input(
            z.object({
                host: z.string().min(1).describe("The computer to put it on, by its id in the list of connected computers."),
                name: RunnerNameSchema.describe("What to call it: lowercase letters, digits and dashes. Its label can be changed later, its name cannot."),
            }),
        )
        .output(streamOf(DeviceFlowLineSchema)),
    takeDownRunner: peerPress
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/system/runners/{id}/take-down",
            summary: "Remove a runner from its computer",
            description:
                "Removes the runner's container from the computer it is on, then forgets it here. The answer is a stream of what that computer prints. Refused while that computer is away; `removeRunner` forgets a runner whose computer is gone.",
        })
        .input(PeerIdSchema)
        .output(streamOf(DeviceFlowLineSchema)),
    pairRunner: peerPress
        .meta({ agent: "lasting" })
        .route({
            method: "POST",
            path: "/system/runners/pair",
            inputStructure: "detailed",
            summary: "Mint a pairing for a runner",
            description: "The token a runner started by hand is given (`ic runner up --pair`). The id named is the one it is listed under from then on.",
        })
        .input(PairingFor("What the runner will be called here."))
        .output(PeerPairingAnswerSchema),
    removeRunner: peerPress
        .meta({ agent: "managed" })
        .route({
            method: "DELETE",
            path: "/system/runners/{id}",
            summary: "Forget a runner",
            description: "Drops its enrollment and closes its connection. The container stays on its computer until it is removed there.",
        })
        .input(PeerIdSchema)
        .output(OkSchema),
    syncRunnerDefinition: peerRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/system/runners/{id}/definition/sync",
            summary: "Send this sandbox's settings to a runner",
            description: "The runner takes them live and answers which settings it now runs. A difference in what is installed needs a rebuild there instead.",
        })
        .input(PeerIdSchema)
        .output(RunnerDefinitionAppliedSchema),
    labelRunner: peerRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/system/runners/{id}/label",
            summary: "Name a runner for people",
            description: "Its id never changes. An empty name clears the one it has, and it reads by its id again.",
        })
        .input(RunnerLabelSchema.extend(PeerIdSchema.shape))
        .output(OkSchema),
};
