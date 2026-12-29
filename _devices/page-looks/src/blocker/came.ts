// WHAT CAME TO A PAGE, of all it says it changed. Only the outermost: the rest stands in that, and is looked through with
// it. A page that puts itself together where it is seen, or writes a list anew with each line of it, says so of every piece,
// tens of thousands in a second, and to have a piece in hand costs more than all that is asked of it. So what was added is
// taken in hand only where it can still matter.

/** Whether something is one of those `isOne` says, or stands in one. Each element on the way up is asked about once. */
class Within {
    private readonly known = new Map<Node, boolean>();

    constructor(private readonly isOne: (node: Node) => boolean) {}

    has(node: Node | null): boolean {
        const way: Node[] = [];
        let is = false;
        for (let one = node; one !== null; one = one.parentNode) {
            const before = this.known.get(one);
            if (before !== undefined) {
                is = before;
                break;
            }
            way.push(one);
            if (this.isOne(one)) {
                // One that went again is not looked through, and what was put into it may be elsewhere by now.
                is = one.isConnected;
                break;
            }
        }
        for (const one of way) {
            this.known.set(one, is);
        }
        return is;
    }
}

/** The outermost of what `moves`, changes of what stands where, say was added, and still stands somewhere. With `isEach`,
 *  what was put into something that came along with another is told of as well. */
export const cameBy = (moves: readonly MutationRecord[], isEach = false): Node[] => {
    const added = new Set<Node>();
    /** What was said of each place, until it is known what was added there. */
    const unread = new Map<Node, MutationRecord[]>();
    const read = (place: Node): void => {
        for (const { addedNodes } of unread.get(place) ?? []) {
            for (let at = 0; at < addedNodes.length; at += 1) {
                // SAFETY: a list has one at each place before its length.
                added.add(addedNodes[at] as Node);
            }
        }
        unread.delete(place);
    };
    const within = new Within((node) => {
        if (node.parentNode !== null) {
            read(node.parentNode);
        }
        return added.has(node);
    });
    for (const move of moves) {
        const { target } = move;
        if (!isEach && within.has(target)) {
            continue;
        }
        const before = unread.get(target);
        // What has nothing beside it is all there is: whatever was put there before is there no more.
        if (before === undefined || (!isEach && move.nextSibling === null && move.previousSibling === null)) {
            unread.set(target, [move]);
        } else {
            before.push(move);
        }
    }
    for (const place of unread.keys()) {
        read(place);
    }
    return [...added].filter(({ parentNode }) => parentNode !== null && !added.has(parentNode));
};

/** Those of `nodes` still on the page that stand in no other of them. */
export const outermost = (nodes: ReadonlySet<Node>): Node[] => {
    const within = new Within((node) => nodes.has(node));
    return [...nodes].filter((node) => node.isConnected && !within.has(node.parentNode));
};
