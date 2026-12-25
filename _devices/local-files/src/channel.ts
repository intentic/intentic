import { errorMessage } from "@intentic/base/errors";
import type { LocalOffice } from "@intentic/ext-onlyoffice/local-office";
import type { SandboxLinks } from "@intentic/host-agents";
import type { Archives } from "./archives/archives.js";
import type { Asks } from "./asks.js";
import { type ControlEvent, type ControlMessage, parseControlLine } from "./control.js";
import { type Grant, grantFor, type Grants } from "./grants.js";
import type { LocalFilesServer } from "./server.js";

// What each line the app writes does once the server is up: a grant served or refused, a revoke, an answer to an ask
// this process made, an early office download, the sandboxes the app's browser is paired with. Every line that says
// something back says it through `say`.

export interface Channel {
    readonly grants: Grants;
    readonly server: Pick<LocalFilesServer, `forget`>;
    // What an archive opened as a folder holds, kept while a window is on it.
    readonly archives: Archives;
    readonly office: Pick<LocalOffice, `prefetch`>;
    readonly asks: Pick<Asks, `answer`>;
    readonly sandboxes: Pick<SandboxLinks, `follow` | `pair` | `changed`>;
    readonly say: (event: ControlEvent) => void;
    readonly log: (line: string) => void;
}

// The longest a timer waits in one go; a later end is waited for in steps.
const MAX_TIMER_MS = 2_147_483_647;

// A grant that ends by itself ends at its time even when no request comes to notice (grants.ts `expire`, which leaves a
// grant that replaced it under the same token alone).
const expireLater = (channel: Channel, grant: Grant): void => {
    const { expiresAt } = grant;
    if (expiresAt === undefined) {
        return;
    }
    setTimeout(
        () => {
            if (Date.now() < expiresAt) {
                expireLater(channel, grant);
            } else {
                channel.grants.expire(grant);
            }
        },
        Math.min(MAX_TIMER_MS, Math.max(0, expiresAt - Date.now())),
    ).unref();
};

// Lets go of what a grant that ended held: its handlers, its office editor, and an archive no window is on any more.
const letGo = async (channel: Channel, ended: Grant): Promise<void> => {
    await channel.server.forget(ended);
    await channel.archives.keepFor(channel.grants.all().map((grant) => grant.root));
};

type GrantLine = Extract<ControlMessage, { readonly op: `grant` }>;

// Serves what a grant line asks for. An archive takes a while to unpack, and a window closed meanwhile gets nothing:
// `wanted` is the line its token was last asked for with.
const serve = async (channel: Channel, wanted: Map<string, GrantLine>, message: GrantLine): Promise<void> => {
    wanted.set(message.token, message);
    const grant = await grantFor(message, undefined, channel.archives);
    if (wanted.get(message.token) !== message) {
        if (`root` in grant) {
            await channel.archives.keepFor([...channel.grants.all().map((live) => live.root), grant.root]);
            await letGo(channel, grant);
        }
        return;
    }
    wanted.delete(message.token);
    if (`error` in grant) {
        channel.say({ event: `refused`, token: message.token, ...grant });
        return;
    }
    // A window the app re-points lets go of what its last grant held.
    const replaced = channel.grants.add(grant);
    await channel.archives.keepFor(channel.grants.all().map((live) => live.root));
    if (replaced !== undefined) {
        void letGo(channel, replaced);
    }
    expireLater(channel, grant);
    // A folder grant has no file, which the line then leaves out.
    channel.say({ event: `granted`, token: grant.token, root: grant.root, name: grant.name, file: grant.file });
};

const act = (channel: Channel, wanted: Map<string, GrantLine>, message: ControlMessage): void => {
    switch (message.op) {
        case `revoke`: {
            wanted.delete(message.token);
            const revoked = channel.grants.revoke(message.token);
            if (revoked !== undefined) {
                void letGo(channel, revoked);
            }
            channel.say({ event: `revoked`, token: message.token });
            return;
        }
        case `answer`:
            if (!channel.asks.answer(message)) {
                channel.log(`an answer for ${message.id} came after its ask had ended`);
            }
            return;
        case `prefetch-office`:
            void channel.office.prefetch().then((outcome) => channel.say({ event: `office`, ...outcome }));
            return;
        case `browser-sandboxes`:
            channel.sandboxes.follow(message.sandboxes);
            return;
        case `browser-pair`:
            void channel.sandboxes.pair(message);
            return;
        case `browser-changed`:
            channel.sandboxes.changed();
            return;
        default:
            // The app waits on an answer to every grant, and a rejection nobody hears would end this process.
            void serve(channel, wanted, message).catch((error: unknown) => {
                channel.log(`${message.path} could not be granted: ${errorMessage(error)}`);
                channel.say({ event: `refused`, token: message.token, error: errorMessage(error) });
            });
    }
};

// Acts on one line of the app's; one that is not a message is logged and changes nothing. A grant that ends at its
// expiry, however that is noticed, is let go as a revoked one is, and the app told so.
export const controlChannel = (channel: Channel): ((line: string) => void) => {
    const wanted = new Map<string, GrantLine>();
    channel.grants.onExpired((grant) => {
        void letGo(channel, grant);
        channel.say({ event: `revoked`, token: grant.token });
    });
    return (line) => {
        if (line.trim() === ``) {
            return;
        }
        const parsed = parseControlLine(line);
        if (`invalid` in parsed) {
            channel.log(`ignored a control line: ${parsed.invalid}`);
            return;
        }
        act(channel, wanted, parsed);
    };
};
