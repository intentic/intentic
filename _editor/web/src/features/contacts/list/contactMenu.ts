import type { S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { foldRows, menuGroups } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import type { NamedChat } from "../../../models/contacts/chats/chatsHere";

// WHAT A CONTACT'S ROW OFFERS under the pointer (a right-click, a long press on a phone): the chats here that hear all it
// sends, each a check pressed on or off, then calling it, then its Info, where the same is set with what each chat is to do.
// Pure, so each row is tested by value.

/** Chats offered beside the ones that follow it already: the latest to have worked; the rest are one press on, in Info. */
const RECENT_CHATS = 6;

export interface ContactMenuFacts {
    /** Its follows of the whole contact; undefined where no chat here can follow it, or that is not the reader's to set. */
    readonly follows: readonly S2sFollow[] | undefined;
    /** The chats to pick from, the latest to have worked first. */
    readonly chats: readonly Pick<NamedChat, `id` | `title`>[];
    /** The name of a chat that follows it, which may be off the list above. */
    readonly titleOf: (chat: string) => string;
    readonly callable: boolean;
}
export interface ContactMenuActions {
    readonly follow: (chat: string) => void;
    readonly unfollow: (follow: S2sFollow) => void;
    readonly info: () => void;
    readonly call: (video: boolean) => void;
}

const chatRows = ({ follows, chats, titleOf }: ContactMenuFacts, act: ContactMenuActions): MenuItem[] => {
    if (follows === undefined) {
        return [];
    }
    const following = new Set(follows.map(({ chat }) => chat));
    const others = chats.filter(({ id }) => !following.has(id));
    return [
        ...follows.map((follow) => ({ label: titleOf(follow.chat), checked: true, command: () => act.unfollow(follow) })),
        ...others.slice(0, RECENT_CHATS).map(({ id, title }) => ({ label: title, checked: false, command: () => act.follow(id) })),
        ...(others.length > RECENT_CHATS ? [{ separator: true }, { label: t(`sandbox.contacts.follows.more`), checked: false, command: () => act.info() }] : []),
    ];
};

export const contactMenuItems = (facts: ContactMenuFacts, act: ContactMenuActions): MenuItem[] =>
    menuGroups(
        foldRows({ label: t(`sandbox.contacts.follows.title`), icon: `comments` }, chatRows(facts, act), 1),
        facts.callable
            ? [
                  { label: t(`calls.voiceCall`), icon: `phone`, command: () => act.call(false) },
                  { label: t(`calls.videoCall`), icon: `video`, command: () => act.call(true) },
              ]
            : [],
        [{ label: t(`sandbox.contacts.chat.info`), icon: `info-circle`, command: () => act.info() }],
    );
