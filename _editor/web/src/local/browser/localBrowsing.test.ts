import type { BookmarkNode } from "@intentic/sandbox-contract/schemas/bookmarks";
import { localBookmarks } from "./localBrowsing";

// The app's file of bookmarks, which every window of the browser reads and writes.
const file = () => {
    let kept: readonly BookmarkNode[] = [];
    return {
        bookmarks: async () => kept,
        keepBookmarks: async (nodes: readonly BookmarkNode[]) => {
            kept = nodes;
        },
        kept: () => kept,
    };
};

const urls = (nodes: readonly BookmarkNode[]): (string | undefined)[] => nodes.map((node) => node.url);

it(`keeps a bookmark another window added meanwhile`, async () => {
    const disk = file();
    const [one, other] = [localBookmarks(disk), localBookmarks(disk)];
    await one.read();
    await other.read();
    expect(one.handle.loaded.value).toBe(true);
    await one.handle.add({ kind: `url`, title: `One`, url: `https://one.example/` });
    await other.handle.add({ kind: `url`, title: `Two`, url: `https://two.example/` });
    expect(urls(disk.kept())).toEqual(expect.arrayContaining([`https://one.example/`, `https://two.example/`]));
    expect(urls(other.handle.nodes.value)).toEqual(expect.arrayContaining([`https://one.example/`, `https://two.example/`]));
});

it(`leaves the list as it was when the app could not keep the change`, async () => {
    const disk = file();
    const marks = localBookmarks({ bookmarks: disk.bookmarks, keepBookmarks: () => Promise.reject(new Error(`the disk is full`)) });
    await marks.read();
    const before = marks.handle.nodes.value;
    expect(await marks.handle.add({ kind: `url`, title: `One`, url: `https://one.example/` })).toBeUndefined();
    expect(marks.handle.nodes.value).toEqual(before);
});
