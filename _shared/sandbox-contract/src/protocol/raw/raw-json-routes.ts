import type { z } from "zod";
import { SyncChangesSchema } from "../../schemas/devices.js";
import { ConversationBundleSchema, DiagnosticsAnswerSchema, DiagnosticsAskSchema } from "../../schemas/diagnostics.js";
import {
    PhoneKeyringsResultSchema,
    PhonePasswordsCaptureResultSchema,
    PhonePasswordsCaptureSchema,
    PhonePasswordsFillResultSchema,
    PhonePasswordsFillSchema,
    PhonePasswordsPairResultSchema,
    PhonePasswordsPairSchema,
} from "../../schemas/phone-passwords.js";
import { RelinkAnswerSchema, RelinkRequestSchema } from "../../schemas/platform-link.js";
import { SendUploadSchema } from "../../schemas/sends.js";
import { TranslatorCatalogSchema } from "../../schemas/providers/translator-catalog.js";
import { OkSchema } from "../../schemas/shared.js";
import { SpeechTranscriptSchema } from "../../schemas/speech.js";
import {
    AuthenticationOptionsSchema,
    DaemonSessionSchema,
    PasskeyAssertRequestSchema,
    PasskeyRecoverRequestSchema,
    SignInCodeRequestSchema,
    SignInCodeSchema,
    SessionRecoveredSchema,
} from "../../schemas/system.js";
import {
    S2sCallSealedSchema,
    S2sContactBootstrapAnswerSchema,
    S2sContactBootstrapRequestSchema,
    S2sCopySessionOpenSchema,
    S2sDirectoryCardSchema,
    S2sEnvelopeSchema,
    S2sInboxAcceptedSchema,
    S2sSessionAnswerSchema,
    S2sSessionOpenSchema,
    SandboxIdentitySchema,
} from "../../schemas/s2s.js";
import { UploadManifestSchema, UploadSkipSchema } from "../../schemas/workspace/workspace-upload.js";
import { ArrivalPlanSchema } from "../../state/arrival.js";
import { DefinitionDiffSchema } from "../../state/definition.js";
import type { RawRouteKey } from "./raw-routes.js";

// What a raw route that answers plain JSON takes and answers, under its RAW_ROUTES key. `input` is the JSON body a write
// sends; `text` marks one whose body is a document rather than JSON (a sandbox.toml to diff), and `bytes` one whose body
// is the thing itself (a file's bytes, a WAV, a tar), which the caller hands over as a Blob, an ArrayBuffer or a string.
// A caller reaches these by key through a typed helper that parses the answer with `output`, so a hand-written route is
// as typed as a procedure. What a route takes in its query string (`?id=`, `?path=`) and in a header is the helper's
// `query` and `headers`, since the daemon reads them by name and there is nothing to parse. A refusal is the daemon's
// `{ "error": … }` with a 4xx status on every one of them, outside these schemas. A route that takes and answers JSON on
// the caller's session is a procedure (contracts/) instead: what is here carries bytes, stands on a credential of its own,
// or is read whole by another sandbox's daemon too.
export interface RawJsonRoute {
    readonly input?: z.ZodType;
    readonly text?: true;
    readonly bytes?: true;
    readonly output: z.ZodType;
}

export const RAW_JSON_ROUTES = {
    "GET /translator-catalog/{ticket}": { output: TranslatorCatalogSchema },
    // A sandbox.toml against what this sandbox is, for `definition.*` to act on (contracts/definition.contract.ts).
    "POST /definition/diff": { text: true, output: DefinitionDiffSchema },
    // A plan read off an archive, for `arrivals.apply` to apply by its token (contracts/arrivals.contract.ts).
    "POST /arrivals/plan": { bytes: true, output: ArrivalPlanSchema },
    // A phone's autofill (schemas/phone-passwords.ts), on its own enrollment token.
    "GET /system/phones/passwords/keyrings": { output: PhoneKeyringsResultSchema },
    "POST /system/phones/passwords/pair": { input: PhonePasswordsPairSchema, output: PhonePasswordsPairResultSchema },
    "POST /system/phones/passwords/capture": { input: PhonePasswordsCaptureSchema, output: PhonePasswordsCaptureResultSchema },
    "POST /system/phones/passwords/fill": { input: PhonePasswordsFillSchema, output: PhonePasswordsFillResultSchema },
    // The change signal desktop sync's agent holds open.
    "GET /system/sync/changes": { output: SyncChangesSchema },
    // Sandbox-to-sandbox (schemas/s2s.ts): the doors another daemon calls; a call's input and answer are sealed, its
    // method's own shapes inside (S2S_CALLS). A message's file, its picture and its player's
    // stream (`GET /s2s/messages/{id}/files/{name}`, `/pictures/{name}`, `/s2s/media/{ticket}`) answer bytes.
    "GET /s2s/identity": { output: SandboxIdentitySchema },
    // The directory card (404 while not listed), which a directory's reader checks at the card's own address.
    "GET /s2s/card": { output: S2sDirectoryCardSchema },
    "POST /s2s/inbox": { input: S2sEnvelopeSchema, output: S2sInboxAcceptedSchema },
    "POST /s2s/session": { input: S2sSessionOpenSchema, output: S2sSessionAnswerSchema },
    "POST /s2s/call/{method}": { input: S2sCallSealedSchema, output: S2sCallSealedSchema },
    // Copying from another sandbox (schemas/s2s-copy.ts): its asks answer a sealed stream.
    "POST /s2s/copy/session": { input: S2sCopySessionOpenSchema, output: S2sSessionAnswerSchema },
    "POST /account/contact-bootstrap": { input: S2sContactBootstrapRequestSchema, output: S2sContactBootstrapAnswerSchema },
    "POST /diagnostics": { input: DiagnosticsAskSchema, output: DiagnosticsAnswerSchema },
    "GET /fleet/{handle}/bundle": { output: ConversationBundleSchema },
    // The sign-in's own calls, before any session exists: the assertion is how one is minted, and recovery is the owner's
    // way back in with the code a policy handed out. Their credential is the door's (a challenge, a recovery code under the
    // caller's own proof), so the editor sends them outside its session client (client/session/passkeySignIn.ts) and reads
    // their answers with these schemas.
    "POST /system/passkeys/assert/options": { output: AuthenticationOptionsSchema },
    "POST /system/passkeys/assert": { input: PasskeyAssertRequestSchema, output: DaemonSessionSchema },
    "POST /system/session/recover": { input: PasskeyRecoverRequestSchema, output: SessionRecoveredSchema },
    "POST /system/session/codes": { output: SignInCodeSchema },
    "POST /system/session/code": { input: SignInCodeRequestSchema, output: DaemonSessionSchema },
    // The owner's Reconnect. Also sent by a browser holding only a session it kept (the recovery screen).
    "POST /platform/relink": { input: RelinkRequestSchema, output: RelinkAnswerSchema },
    // Dictation over HTTP, for a daemon without the phrase stream (`?lang=`): one phrase as WAV.
    // One part of a file put here for a send (`?upload=&offset=&total=`), answered by how much of it is here.
    "POST /sends/upload": { bytes: true, output: SendUploadSchema },
    "POST /speech/transcribe": { bytes: true, output: SpeechTranscriptSchema },
    // A file written into the tree (`?path=`, the body its bytes, `x-intentic-base-hash` refusing a stale save), and the
    // pre-drop check of which dropped files are already there.
    "POST /workspace/upload": { bytes: true, output: OkSchema },
    // A dropped tree as one tar, extracted entry by entry.
    "POST /workspace/upload-archive": { bytes: true, output: OkSchema },
    "POST /workspace/upload-diff": { input: UploadManifestSchema, output: UploadSkipSchema },
    // One file for a page's file chooser or a drop (`?id=` the uploader's, `&name=` the file's own), in parts like a
    // workspace upload; answered by browser.answerFileChooser or browser.dropFiles naming the id.
    "POST /browser/uploads": { bytes: true, output: OkSchema },
} as const satisfies Partial<Record<RawRouteKey, RawJsonRoute>>;

export type RawJsonRouteKey = keyof typeof RAW_JSON_ROUTES;

// What a JSON raw route answers, parsed.
export type RawJsonOutput<Key extends RawJsonRouteKey> = z.output<(typeof RAW_JSON_ROUTES)[Key]["output"]>;

// The routes that take their body as bytes: a file, a WAV, a tar. Some of these also go up in parts with progress.
export type RawBytesRouteKey = {
    [Key in RawJsonRouteKey]: (typeof RAW_JSON_ROUTES)[Key] extends { readonly bytes: true } ? Key : never;
}[RawJsonRouteKey];

// The body a `bytes` route takes: a Blob or typed array (a file, a tar), an ArrayBuffer (an encoded WAV) or a string
// (a saved file's text).
export type RawBytes = Blob | ArrayBuffer | ArrayBufferView | string;

// What a JSON raw route's body is: its input's shape, a string for a document body, the bytes for a `bytes` route,
// undefined for one that takes none.
export type RawJsonInput<Key extends RawJsonRouteKey> = (typeof RAW_JSON_ROUTES)[Key] extends { readonly input: infer Input extends z.ZodType }
    ? z.input<Input>
    : (typeof RAW_JSON_ROUTES)[Key] extends { readonly text: true }
      ? string
      : (typeof RAW_JSON_ROUTES)[Key] extends { readonly bytes: true }
        ? RawBytes
        : undefined;
