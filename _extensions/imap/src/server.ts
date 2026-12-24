import { type OutwardActions, outwardActions, type OutwardKind, storeRefreshToken } from "@intentic/connector-runtime";
import type { ExtensionServerApi, ServerActivation, ToolCard, ToolDefinition, ToolResult } from "@intentic/extension-api";
import { z } from "zod";
import { cardFromConfig, type ImapCard, smtpOf, usesOAuth } from "./card.js";
import { bindingOf, deviceLogin, mintAccessToken, providerOf } from "./oauth.js";
import { runRequest } from "./request.js";
import { buildMessage, deliver, DeliveryError, type MailCredential, mailDetails, type OutgoingMail, OutgoingMailSchema, recipientsOf, type Transport } from "./send.js";
import { signIns, type SignIns, type SignInView } from "./sign-in.js";

// The IMAP card's backend (2026-11-26): the only place the card's password, OAuth2 refresh token or access token is used.
// The card puts none of them in the agent's environment any more; `imap` on the agent's PATH reads the workspace and calls
// the tools served here for the card (`contributes.tools.perCard`), reached from the turn's shell through the daemon's
// `POST /tools/<card>`, which hands this backend the card's settings and the asking conversation with each call. A send
// asks the daemon for the owner's verdict on `imap.message.send` first (`POST /capabilities/<id>/outward-action`): an
// allowed one goes out here, a denied one is refused with the rule's reason, and a held one waits in the approvals queue
// until a person says yes, when the daemon's approvals executor hands it back to `api.approvals.perform` below. Nothing
// here reads a rule or an approval's status.

const ACTION = "message.send";

// How long one `sign_in_wait` call holds before answering "still waiting", below the host's ten-minute call deadline.
const SIGN_IN_WAIT_MS = 8 * 60_000;

// One send: the mail as it will go out, the card it goes out through and who it goes out as.
interface Send {
    readonly card: string;
    readonly from: string;
    readonly smtpHost: string;
    readonly mail: OutgoingMail;
}

const RequestInputSchema = z.object({ args: z.array(z.string().max(16_384)).max(64) });

const answer = (value: string, isError = false): ToolResult => {
    const content = [{ type: "text", text: value }] as const;
    return isError ? { content, isError } : { content };
};

// The login this card presents: the password, or an access token minted for it, a token Microsoft rotated on the way
// stored on the card through the daemon (`permissions.daemon` names the route).
const credentialOf = async (api: ExtensionServerApi, card: ImapCard): Promise<MailCredential> =>
    usesOAuth(card)
        ? {
              accessToken: await mintAccessToken(card, {
                  save: async (refreshToken, previous) => {
                      await storeRefreshToken(api, { id: card.id, binding: bindingOf(card), previous, refreshToken });
                  },
              }),
          }
        : { password: card.password };

const sendKind = (api: ExtensionServerApi, transport: Transport | undefined): OutwardKind<ImapCard, Send, void> => ({
    row: ({ card, smtpHost, mail }) => ({
        id: card,
        action: ACTION,
        endpoint: `smtp://${smtpHost}`,
        channel: recipientsOf(mail),
        content: `${mail.subject}\n\n${mail.text}`,
    }),
    draft: ({ from, mail }) => ({ summary: `Send email to ${recipientsOf(mail)}: ${mail.subject}`, details: mailDetails(from, mail) }),
    cardOf: cardFromConfig,
    refusal: (send, card) =>
        card.username === send.from && card.smtpHost === send.smtpHost
            ? undefined
            : `the IMAP card "${send.card}" now sends as ${card.username} through ${card.smtpHost || "no SMTP host"}, not as it was approved`,
    carryOut: async ({ mail }, card) => await deliver(smtpOf(card, await credentialOf(api, card)), card.username, mail, transport),
    // A login that could not be minted, or a delivery the server never accepted.
    reachedNothing: (error) => !(error instanceof DeliveryError && error.maybeSent),
    told: ({ mail }) => `SMTP delivery accepted for ${recipientsOf(mail)}`,
});

// Refuses before anything is asked of the owner: a draft that cannot go out as written, or a card with nowhere to send.
const checkSendable = (card: ImapCard, mail: OutgoingMail): void => {
    if (!card.smtpHost) {
        throw new Error("SMTP connection is incomplete: set the SMTP host on the IMAP card");
    }
    buildMessage(card.username, mail);
};

const send = async (sends: OutwardActions<ImapCard, Send, void>, card: ImapCard, mail: OutgoingMail, conversationId: string | undefined): Promise<ToolResult> => {
    checkSendable(card, mail);
    const done = await sends.act({ card: card.id, from: card.username, smtpHost: card.smtpHost, mail }, card, conversationId);
    return answer(
        done.held
            ? `Held for the owner's approval as ${done.approvalId}: ${done.reason}. Nothing was sent. The owner reads the whole message in the app, and it goes out from this mailbox once they approve it; do not send it another way.`
            : "SMTP delivery accepted",
    );
};

const signInText = (view: SignInView | undefined): ToolResult => {
    if (view === undefined) {
        return answer("No sign-in was started for this card: run `imap login`.", true);
    }
    const said = view.lines.join("\n");
    return view.state === "failed" ? answer(said, true) : answer(JSON.stringify({ state: view.state, lines: view.lines }));
};

const startSignIn = (api: ExtensionServerApi, sessions: SignIns, card: ImapCard): Promise<SignInView> =>
    sessions.start(card.id, (out) =>
        deviceLogin(
            card,
            async (refreshToken, previous, login) => {
                await storeRefreshToken(api, { id: card.id, binding: bindingOf(card), previous, refreshToken, login: login === true });
            },
            out,
        ),
    );

const toolsFor = (api: ExtensionServerApi, sends: OutwardActions<ImapCard, Send, void>, sessions: SignIns, tool: ToolCard): ToolDefinition[] => {
    const card = cardFromConfig(tool.id, tool.config);
    return [
        {
            name: "send",
            description:
                "Send one email from this mailbox through its SMTP server, unless the owner's guardrails hold or refuse `imap.message.send`: a held one goes to the owner's approvals queue and is sent from here once they approve it. Attachments travel as base64 bytes. The `imap send <draft.json>` command calls this with a draft file and the workspace files it names.",
            inputSchema: z.toJSONSchema(OutgoingMailSchema),
            effect: "write",
            call: async (args, context) => send(sends, card, OutgoingMailSchema.parse(args), context.conversationId),
        },
        {
            name: "request",
            description:
                "One IMAP request to this mailbox's own server with its login, as curl arguments: the imaps:// URL, and optionally -X with an IMAP command, -s, -S, -f, -m. Answers curl's exit code, its output as base64 and its error text. The `imap curl` command calls this.",
            inputSchema: z.toJSONSchema(RequestInputSchema),
            effect: "write",
            call: async (args) => {
                const { args: words } = RequestInputSchema.parse(args);
                const ran = await runRequest(card, await credentialOf(api, card), words);
                return JSON.stringify({ exitCode: ran.exitCode, stdout: ran.stdout.toString("base64"), stderr: ran.stderr });
            },
        },
        {
            name: "sign_in",
            description:
                "Start Exchange Online's device-code sign-in for this mailbox (OAuth2 cards): answers Microsoft's page and a code for the owner to type there. Then call sign_in_wait. The `imap login` command does both.",
            inputSchema: { type: "object", properties: {} },
            effect: "write",
            call: async () => {
                if (providerOf(card) !== "microsoft" || !usesOAuth(card)) {
                    return answer("`imap login` signs in to Exchange Online on an OAuth2 card; for Gmail paste a refresh token on the card", true);
                }
                return signInText(await startSignIn(api, sessions, card));
            },
        },
        {
            name: "sign_in_wait",
            description: "Wait for the sign-in sign_in started to finish (up to eight minutes per call); answers pending, done or the refusal.",
            inputSchema: { type: "object", properties: {} },
            effect: "read",
            call: async () => signInText(await sessions.wait(card.id, SIGN_IN_WAIT_MS)),
        },
    ];
};

export interface BackendOptions {
    // How a message reaches the SMTP server; curl unless a suite stands in for it.
    readonly transport?: Transport;
}

/** The backend's activation, with the seams a suite stands in for. */
export const imapBackend =
    (options: BackendOptions = {}) =>
    (api: ExtensionServerApi): ServerActivation => {
        const sends = outwardActions(api, sendKind(api, options.transport));
        const sessions = signIns();
        api.tools.serve((card) => (card === undefined ? [] : toolsFor(api, sends, sessions, card)));
        api.approvals.perform(sends.perform);
        return { deactivate: () => undefined };
    };

export const activateServer = imapBackend();
