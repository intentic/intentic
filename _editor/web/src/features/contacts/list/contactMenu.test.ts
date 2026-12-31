import type { S2sFollow } from "@intentic/sandbox-contract/schemas/s2s";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { type ContactMenuFacts, contactMenuItems } from "./contactMenu";

// A contact's row under the pointer: the chats that follow it are checked and come first, and the rest stay one press away.

const actions = () => ({ follow: jest.fn(), unfollow: jest.fn(), info: jest.fn(), call: jest.fn() });
const follow = (chat: string): S2sFollow => ({ id: `f-${chat}`, contact: `c-desk`, chat, by: { kind: `person`, email: `me@example.com` }, createdAt: 1 });
const chats = (count: number) => Array.from({ length: count }, (_, at) => ({ id: `a${at}`, title: `Chat ${at}` }));
const facts = (over: Partial<ContactMenuFacts> = {}): ContactMenuFacts => ({ follows: [], chats: chats(2), titleOf: (id) => `Named ${id}`, callable: false, ...over });
const FOLLOWS = t(`sandbox.contacts.follows.title`);
const followRow = (items: readonly MenuItem[]) => items.find((item) => item.label === FOLLOWS)?.items ?? [];
const press = (item: MenuItem | undefined): void => void item?.command?.({ originalEvent: new Event(`click`), item: item ?? {} });

it(`checks the chats that follow it, offers the latest others, and ends or sets one by a press`, () => {
    const act = actions();
    const rows = followRow(contactMenuItems(facts({ follows: [follow(`a1`), follow(`archived`)], chats: chats(3) }), act));
    expect(rows.map((item) => [item.label, item[`checked`]])).toEqual([[`Named a1`, true], [`Named archived`, true], [`Chat 0`, false], [`Chat 2`, false]]);
    press(rows[0]);
    press(rows[2]);
    expect([act.unfollow.mock.calls[0]?.[0].id, act.follow.mock.calls[0]?.[0]]).toEqual([`f-a1`, `a0`]);
});

it(`lists a handful of a busy sandbox's chats, and leads to the rest`, () => {
    const act = actions();
    const rows = followRow(contactMenuItems(facts({ chats: chats(40) }), act));
    expect(rows.length).toBe(8);
    press(rows.at(-1));
    expect(act.info).toHaveBeenCalledTimes(1);
});

it(`leaves out what would do nothing: chats where its messages reach none, calls where it takes none`, () => {
    const labels = (over: Partial<ContactMenuFacts>) => contactMenuItems(facts(over), actions()).flatMap((item) => (item.separator === true ? [] : [item.label]));
    const info = t(`sandbox.contacts.chat.info`);
    expect(labels({ follows: undefined })).toEqual([info]);
    expect(labels({ chats: [] })).toEqual([info]);
    expect(labels({ callable: true })).toEqual([FOLLOWS, t(`calls.voiceCall`), t(`calls.videoCall`), info]);
});
