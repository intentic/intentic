import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { IntenticLineSchema } from "../events/system-events.js";
import {
    CapabilitiesListSchema,
    CapabilityAccessTokenSchema,
    CapabilityEntryParamSchema,
    CapabilityIconsSchema,
    CapabilityConnectionSchema,
    CapabilityIdParamSchema,
    CapabilityLoginSchema,
    CapabilityOtpSchema,
    CapabilityProbeSchema,
    CapabilityRefreshTokenInputSchema,
    CapabilityRenameSchema,
    CapabilitySchema,
    CapabilitySecretInputSchema,
    CapabilityStatusSchema,
    SshKeySchema,
} from "../schemas/capabilities.js";
import { OutwardActionAskSchema, OutwardActionOutcomeSchema, OutwardActionVerdictSchema } from "../schemas/outward-action.js";
import { DeviceSignInStartSchema, DeviceSignInWaitInputSchema, DeviceSignInWaitSchema } from "../schemas/device-sign-in.js";
import { CertificateRequestInputSchema, CertificateRequestSchema } from "../schemas/certificate-request.js";
import { MarketplaceRequestSchema, MarketplaceSchema } from "../schemas/marketplace.js";
import {
    McpAuthCheckInputSchema,
    McpAuthCheckSchema,
    McpSignInInputSchema,
    McpSignInStartSchema,
    McpSignInWaitInputSchema,
    McpSignInWaitSchema,
} from "../schemas/mcp-sign-in.js";
import { RemoteRefsRequestSchema, RemoteRefsSchema } from "../schemas/git/remote-refs.js";
import { OkSchema } from "../schemas/shared.js";

// Connected services name accounts and what this sandbox reaches: the operating tier's, reads included, and no token's.
const capabilityRoute = procedure.meta({ floor: "maintainer", control: "never" });

// The sandbox's unified capability manifest, spanning `list`/`add`/`remove`/`status`/`marketplace`. A VAULTED marker
// with nothing stored behind it, or a stashed one (`sshKey`) with nothing held, is refused rather than silently written.
export const capabilitiesContract = {
    list: capabilityRoute
        .route({
            method: "GET",
            path: "/capabilities",
            summary: "Everything this sandbox is connected to",
            description:
                "Each connection with its live state, the settings that are safe to show, and the names of the credentials it holds. The values of those credentials are never in the answer, on any route but one.",
        })
        .output(CapabilitiesListSchema),
    // Beside `list`, never in it: the first read of a site waits on that site, and the list waits on nobody.
    icons: capabilityRoute
        .route({
            method: "GET",
            path: "/capabilities/icons",
            summary: "The icons of the sites your accounts are on",
            description:
                "For each browser session and email identity, the icon of its website or mail provider, fetched by the sandbox without signing in and kept in memory. A site that has none, or does not answer in time, is left out.",
        })
        .output(CapabilityIconsSchema),
    add: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities",
            summary: "Connect something, or change a connection",
            description:
                "Writes a connection and streams the work of applying it, because some kinds provision real infrastructure and take a while. Sending an id that already exists edits that connection: this is the edit as well as the create. Since a caller is never shown stored credentials, it marks the ones it is leaving alone and the daemon fills them in, which is the only way to change one setting without retyping a key.",
        })
        // Puts a credential in, or points a kept one somewhere new: the owner's, never a panel process's.
        .meta({ panel: false })
        .input(CapabilitySchema)
        .output(streamOf(IntenticLineSchema)),
    // A credential the caller is keeping arrives as VAULTED here too, so an edit can be tested without retyping a key.
    probe: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/probe",
            summary: "Test a connection's settings without saving them",
            description:
                "Dials the service the way this connection would and hands back what it said, before anything is written. The answer is the service's own confirmation or its exact refusal, so a wrong token or an unreachable host is found on the form rather than on a card afterwards.",
        })
        // Sends a stored key to a caller-supplied host: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .input(CapabilitySchema)
        .output(CapabilityProbeSchema),
    // The private half waits in the daemon's memory under the token; an add naming it installs the key.
    sshKey: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/ssh-key",
            summary: "Generate an SSH key for a connection",
            description:
                "Makes an ed25519 key pair inside the sandbox and answers with its public half, to authorize on the server, and a one-time token. The private half is never in the answer: it waits in the sandbox until an add sends the token where the private key goes, and lapses if none does within thirty minutes.",
        })
        // Mints the credential a later add installs: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .output(SshKeySchema),
    // The same for a key whose service issues a certificate from a request (schemas/certificate-request.ts).
    certificateRequest: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/certificate-request",
            summary: "Generate a key and certificate request for a connection",
            description:
                "For a card whose field declares `keyRequest`. Makes an RSA key inside the sandbox and answers with a certificate signing request for it, its subject filled from the form's answers, and a one-time token. The private key is never in the answer: it waits in the sandbox until an add sends the token where the key goes, and lapses if none does within thirty minutes.",
        })
        // Mints the credential a later add installs: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .input(CertificateRequestInputSchema)
        .output(CertificateRequestSchema),
    // A form's own sign-in with a device code (schemas/device-sign-in.ts): a start, and the wait for the person to finish.
    deviceSignIn: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/device-sign-in",
            summary: "Start signing a connection's form in with its provider",
            description:
                "For a card whose field declares `signIn` and whose manifest declares a device-code sign-in. The sandbox asks the provider for a one-time code and answers with it and the provider's own page, where the person types it and signs in. Nothing is saved.",
        })
        // Sets a credential in motion: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .input(CapabilitySchema)
        .output(DeviceSignInStartSchema),
    deviceSignInWait: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/device-sign-in/wait",
            summary: "Wait for a device-code sign-in to finish",
            description:
                "Asks the provider, for a while, whether the person has finished on its page, and answers as soon as they have, or that it is still waiting. The token stays in the sandbox: the answer is a one-time token an add trades for it, with who signed in and what was granted.",
        })
        .meta({ panel: false })
        .input(DeviceSignInWaitInputSchema)
        .output(DeviceSignInWaitSchema),
    // An MCP server's OAuth sign-in (schemas/mcp-sign-in.ts): what the URL asks for, a start, and the wait for its end.
    mcpAuth: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/mcp-auth",
            summary: "What an MCP server asks of a client",
            description:
                "Calls the MCP server without a credential and reads its answer: open to anyone, a token from its own settings, or a sign-in at the authorization server it names. Nothing is saved, so a form can ask as someone types the address.",
        })
        .input(McpAuthCheckInputSchema)
        .output(McpAuthCheckSchema),
    mcpSignIn: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/mcp-sign-in",
            summary: "Start signing in to an MCP server",
            description:
                "Finds the server's authorization server, registers this sandbox as its client when it offers that, and answers with the page to approve in a browser. The browser comes back to this sandbox's own address, which accepts only the sign-in it started here.",
        })
        // Sets a credential in motion: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .input(McpSignInInputSchema)
        .output(McpSignInStartSchema),
    mcpSignInWait: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/mcp-sign-in/wait",
            summary: "Wait for an MCP sign-in to finish",
            description:
                "Answers once the person has come back from the authorization server, or says it is still waiting. The signed-in session stays in the sandbox: the answer is a one-time token an add trades for it, with who signed in and what was granted.",
        })
        .meta({ panel: false })
        .input(McpSignInWaitInputSchema)
        .output(McpSignInWaitSchema),
    remove: capabilityRoute
        .route({
            method: "DELETE",
            path: "/capabilities/{id}",
            summary: "Disconnect something",
            description:
                "Tears a connection down. The kinds that own real infrastructure refuse, because deleting those would be losing data rather than losing a connection.",
        })
        // Takes the owner's connection and its credential away: never a panel process's.
        .meta({ panel: false })
        .input(CapabilityIdParamSchema)
        .output(OkSchema),
    rename: capabilityRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/capabilities/{id}/rename",
            summary: "Rename a connection",
            description:
                "Carries everything the old name keyed across with it: a browser profile and its logins, an enrolled machine, an extension's copy of its source. Removing and re-adding would lose exactly the state that made the connection worth keeping. Kinds whose name is part of what they are refuse.",
        })
        .input(CapabilityRenameSchema)
        .output(OkSchema),
    // Called by the /secrets page's edit action.
    setSecret: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/secret",
            summary: "Replace a stored credential",
            description: "Swaps one connection's key or token for a new one and re-applies it, without touching any of its other settings.",
        })
        // Replaces a stored credential (a swapped provider key reroutes every turn): withheld from the panel token every
        // panel process holds. An extension token writes only its own cards (capabilities.routes.ts).
        .meta({ panel: false })
        .input(CapabilitySecretInputSchema)
        .output(OkSchema),
    // Called by a connector's own backend, listener process or CLI, never by a page: a sign-in made there stores its
    // refresh token here rather than printing it for someone to paste.
    oauthToken: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/oauth-token",
            summary: "Store a delegated sign-in's refresh token",
            description:
                "Write-only. Only for a card whose manifest declares `refreshToken`, only with the card's current token in hand, and only while the card still holds the settings the sign-in was made against. Never returns a token or changes any other setting. An agent's own command reaches it only for a card whose `env` puts that token in its shell; every other card's sign-in is its extension's alone.",
        })
        .meta({ agent: true, panel: false })
        .input(CapabilityRefreshTokenInputSchema)
        .output(OkSchema),
    // Called by a connector's own backend, listener process or CLI: a card signed in through the platform's own OAuth client
    // (a field declaring `signIn`) refreshes there, since the client secret never leaves the platform.
    oauthAccess: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/oauth-access",
            summary: "Mint an access token for a platform sign-in",
            description:
                "For a card whose sign-in ran through the platform's own OAuth client. The daemon trades the card's stored refresh token at the platform and answers with an hour of access token; the caller names the card and never handles the refresh token or the client secret. An extension token reaches only the cards its extension contributes, and an agent's own command only a card whose `env` puts the refresh token in its shell anyway.",
        })
        .meta({ agent: true, panel: false })
        .input(CapabilityIdParamSchema)
        .output(CapabilityAccessTokenSchema),
    // Called by an extension's backend alone, before it carries out an outward action with one of its cards' credentials
    // (the IMAP and Microsoft 365 senders): the owner's rule is decided here, not in the extension.
    outwardAction: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/outward-action",
            summary: "Ask the action rules about an extension's outward action",
            description:
                "For an extension's own backend, before it sends, books or uploads with one of its cards. The daemon reads the owner's action rules for the action the card declares and answers allow, deny with the rule's reason, or hold. A hold with a draft becomes an approvals-queue item the extension carries out itself once a person says yes. Refused, and recorded, are decided here; the extension only carries out what is allowed or approved.",
        })
        .meta({ panel: false })
        .input(OutwardActionAskSchema)
        .output(OutwardActionVerdictSchema),
    outwardActionOutcome: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/outward-action/outcome",
            summary: "Record how an extension's outward action went",
            description: "The Activity row for an action the rules allowed or a person approved, once the service answered.",
        })
        .meta({ panel: false })
        .input(OutwardActionOutcomeSchema)
        .output(OkSchema),
    status: capabilityRoute
        .route({
            method: "GET",
            path: "/capabilities/{id}/status",
            summary: "Re-check one connection",
            description: "Probes a single connection right now, for a screen that wants to refresh one row rather than the whole list.",
        })
        .input(CapabilityIdParamSchema)
        .output(CapabilityStatusSchema),
    // Gated by `permissions.daemon` in the manifest, and in the handler to the cards the calling extension contributes.
    connection: capabilityRoute
        .route({
            method: "GET",
            path: "/capabilities/{id}/connection",
            summary: "A connection's settings, credentials included",
            description:
                "The one call that hands back stored secrets, so an extension's own backend can dial the service behind a connection. Never answered for a signed-in person: only a machine credential reaches it, and an extension's only if its manifest asked for this route out loud at install time, and only for a connection of a kind that extension itself contributes.",
        })
        // Answers with the secrets included: withheld from the panel token every panel process holds.
        .meta({ panel: false })
        .input(CapabilityIdParamSchema)
        .output(CapabilityConnectionSchema),
    marketplace: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/marketplace",
            summary: "Read a plugin marketplace",
            description: "Resolves a plugin marketplace source into the list of connections you could install from it.",
        })
        .input(MarketplaceRequestSchema)
        .output(MarketplaceSchema),
    // What the install form pins to, so nobody has to read a commit sha off a web page and paste it.
    refs: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/refs",
            summary: "The versions a repository offers",
            description:
                "Asks a git remote what it advertises and hands back every branch and tag with the commit it points at, plus which branch is its default. Nothing is cloned and nothing is written, so this is cheap enough to answer a form as someone types a repository into it.",
        })
        .input(RemoteRefsRequestSchema)
        .output(RemoteRefsSchema),
    dismiss: capabilityRoute
        .meta({ agent: "managed" })
        .route({
            method: "DELETE",
            path: "/capabilities/recommendations/{entry}",
            summary: "Stop suggesting this connection",
            description:
                "Not needed, for now. Nothing is torn down. The suggestion comes back if what prompted it in the workspace changes, because what is remembered is the evidence, not the refusal.",
        })
        .input(CapabilityEntryParamSchema)
        .output(OkSchema),
    // Runs the capability's declared `loginCommand` in the terminal session the panel attaches to.
    login: capabilityRoute
        .route({
            method: "POST",
            path: "/capabilities/{id}/login",
            summary: "Sign in to a connection by hand",
            description:
                "Opens the connection's own sign-in in a terminal a person can type into, for the flows that need a code pasted or a device confirmed. The answer names the terminal to attach to.",
        })
        .input(CapabilityIdParamSchema)
        .output(CapabilityLoginSchema),
    // The seed comes from the config field the card marks `totp`.
    otp: capabilityRoute
        .route({
            method: "GET",
            path: "/capabilities/{id}/otp",
            summary: "Mint a one-time code",
            description:
                "Generates a single two-factor code from a stored seed. The one credential-adjacent read an agent is allowed, and it is safe because a code expires in seconds and never reveals the seed, so an agent can answer a prompt without ever holding the factor.",
        })
        // The `otp` CLI mints a code on the agent token; it never reads the seed behind it. A code is a credential, so
        // never the panel token's.
        .meta({ agent: true, panel: false })
        .input(CapabilityIdParamSchema)
        .output(CapabilityOtpSchema),
};
