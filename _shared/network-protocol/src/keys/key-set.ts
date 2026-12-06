import { type DeviceKey, keyIdOf, type SuiteVerifier } from "../author-id.js";
import { type Handover, readAdds, readHandovers } from "./key-set-entries.js";
import { drop, type DroppedStatement, type Held, isOp, type Of, type Reading, readStatements, settled, signedCopy, sortedById, use, verifiedCopy } from "./key-set-read.js";
import { readRecovery, type RecoveryRead } from "./key-set-recovery.js";
import type { KeyRecord, KeySetState } from "./key-set-state.js";
import { KEY_PATH_MAX, type KeyStatement, type Removal, statementId } from "./key-statement.js";
import type { Verdict } from "../verdict.js";

/* READING AN AUTHOR'S KEY SET. The statements are a set: they arrive in any order, from any holders, and the state is a
   function of the set alone, so two readers holding the same statements agree whatever order they met them in.

   AUTHORITY IS A TREE. The inception key is its root. A key an `add` brings in hangs under the key that signed the add;
   a key the recovery key brings in sits at the top beside the root, under nothing. A handover puts the successor in the
   place of the key that vouched for it: the same parent, and everything below that key now below the successor.
   A key may add keys below itself, and remove itself and any key below it. The recovery key may remove any key. So no
   key removes one above it or beside it, two keys never remove each other, and nothing here is settled by comparing
   statement ids or the times a device signed. The one clock consulted is the recovery key's own, between two
   recoveries (`leftByOthers`).

   WHERE A KEY STANDS. A way in (the inception, an `add` the key accepted, a `handover` it signed) stands only when what
   signed it stands: an add's parent is in the tree and the add stands under that parent's own bounds and `keeps`, or the
   recovery key signed it on its line; a handover's vouching key is in the tree, or the recovery key vouched. Each way in
   has a distance from the top: the inception and the recovery key's ways in are at depth 0; an add is one deeper than
   its parent; a handover is at the depth of the key it replaces, one step further along that key's line. A key stands at
   its nearest way in. Further ones are ignored: they never move it, never void it, never make it two places. Two at the
   nearest distance that name different places (under two parents, after two keys, or one of each) leave it none. A way
   in signed by the key itself or by a key below it is further by construction, so no cycle reaches back up.

   WHAT A KEY THAT LEFT KEEPS. A removal, or the handover that took a key's place, names the last count the key keeps on
   each lane: `upTo` (public envelopes), `sealedUpTo` (sealed ones), `keysUpTo` (its statements here). Above them
   everything it signed is void, an `add` included, so a key it added above `keysUpTo` never counts. Several removals of
   one key: the lowest count on each lane holds. Removing only ever takes away.

   SIGNING AGAINST ITSELF. A signer with two statements at one count has both voided. A key whose vouch is carried by
   handovers to two successors hands over to neither. A key whose nearest ways in name two places holds none. Each is
   flagged. Nothing is repaired by guessing which statement came first: the keys above, or the recovery key, repair it.

   The tree is read from the top, a distance at a time (`settleTree`): each only after every nearer one, and a depth's
   keys have their bounds and `keeps` settled, and so which of their statements stand, before the next depth is read. What
   a key keeps comes only from the recovery key, the keys above it (all nearer the top), its own removal and the handover
   it vouched for, so nothing a key below it signs can change it. */

type Counted = Of<"add"> | Of<"remove">;

interface Kept {
    readonly upTo: number;
    readonly sealedUpTo: number;
    readonly keysUpTo: number;
}
type Left = NonNullable<KeyRecord["removed"]>;
const NOTHING: Kept = { upTo: 0, sealedUpTo: 0, keysUpTo: 0 };

// A key leaving at these counts too: the lowest on each lane holds.
const leave = (left: Left | undefined, kept: Kept, at: string, by: string): Left =>
    left === undefined
        ? { at, upTo: kept.upTo, sealedUpTo: kept.sealedUpTo, keysUpTo: kept.keysUpTo, by: [by] }
        : {
              at: at < left.at ? at : left.at,
              upTo: Math.min(left.upTo, kept.upTo),
              sealedUpTo: Math.min(left.sealedUpTo, kept.sealedUpTo),
              keysUpTo: Math.min(left.keysUpTo, kept.keysUpTo),
              by: [...left.by, by],
          };

interface Removing {
    readonly held: Of<"remove">;
    readonly copy: KeyStatement;
}

// One key in the tree. A place is a line of keys, each of which took over from the one before it by a handover.
interface Node {
    readonly id: string;
    readonly key: DeviceKey;
    readonly place: Place;
    readonly index: number;
    readonly path: readonly string[];
    readonly entry: { readonly id: string; readonly at: string };
    readonly parent?: string | undefined;
    readonly follows?: string | undefined;
    // For a key a recovery's handover brought in: when the recovery key vouched for it, by the recovery key's own word.
    readonly recoveredAt?: number | undefined;
    // The counted statements it signed that stand.
    readonly stands: Map<string, Counted>;
    // Its removals by the recovery key and by the keys above it, read once.
    byOthers?: readonly Removing[];
    left?: Left | undefined;
}
// A position in the tree: a place, and how far along its line.
interface Spot {
    readonly place: Place;
    readonly index: number;
}
interface Place {
    readonly line: Node[];
    // How many adds below the top its keys stand: 0 for the inception key's place and those the recovery key opened.
    readonly depth: number;
    // The key that added this place's first key, by its own place and its position there.
    readonly above?: Spot | undefined;
}

// A way in whose signer stands, and the place it names for the key it brings in: `root` (the inception), `recovery`
// (the top), `under:<parent>` (an add) or `after:<the key it replaces>` (a handover).
interface Way {
    readonly held: Held;
    readonly copy: KeyStatement;
    // The key it brings in.
    readonly id: string;
    readonly key: DeviceKey;
    readonly place: string;
    readonly parent?: Node | undefined;
    readonly replaces?: Node | undefined;
    readonly path: readonly string[];
    readonly vouchedAt?: number | undefined;
}

interface Tree {
    readonly reading: Reading;
    readonly recovery: RecoveryRead;
    readonly nodes: Map<string, Node>;
    // The keys whose nearest ways in name two places.
    readonly twice: Set<string>;
    readonly flagged: Set<string>;
    readonly counts: Map<string, number>;
    // The device keys' counted statements whose signature verified, each under that signature.
    readonly copies: Map<string, KeyStatement>;
    readonly signedBy: ReadonlyMap<string, readonly Counted[]>;
    readonly removalsOf: ReadonlyMap<string, readonly Of<"remove">[]>;
    readonly handoversFrom: ReadonlyMap<string, readonly Handover[]>;
    // The removals a recovery's handover lists, by the key each names.
    readonly recovered: ReadonlyMap<string, readonly { readonly link: Handover; readonly removal: Removal }[]>;
    // Every statement that would bring a key in, by that key: its inception, the adds it accepted, the handovers it
    // signed, whether or not they stand. What a removal's `keeps` is read against.
    readonly waysInto: ReadonlyMap<string, ReadonlySet<string>>;
}

const TWICE = "the key it brings in signed its way into two places, and holds none";
const RULED_OUT = "the key it brings in was removed keeping another of its ways in";
const NEARER = "the key it brings in stands nearer the top by another way in";
const TOO_FAR = `the key it brings in would need more than ${KEY_PATH_MAX} statements to be verified from the inception`;
const byCount = (left: Counted, right: Counted): number => left.statement.n - right.statement.n;

// Whether `above` stands above a key whose place opens below `from` (the position of the key that added that place's
// first key): it added a key on the way down, or took the place of one that did.
const isAboveFrom = (above: Node, from: Spot | undefined): boolean => {
    for (let at = from; at !== undefined; at = at.place.above) {
        if (above.place === at.place && above.index >= at.index) {
            return true;
        }
    }
    return false;
};

// Where a way in would put its key, as `isAboveFrom` reads it.
const aboveOf = (way: Way): Spot | undefined => (way.parent === undefined ? way.replaces?.place.above : { place: way.parent.place, index: way.parent.index });

// The removals of a key that stand, by the recovery key and by the keys above a key whose place opens below `from`.
// Those keys are nearer the top than the key, so what they signed is settled already.
const removalsFrom = (tree: Tree, id: string, from: Spot | undefined): Removing[] => {
    const byRecovery = tree.recovery.removes.filter(({ held }) => held.statement.key === id).map(({ held, copy }) => ({ held, copy }));
    const byKeys = (tree.removalsOf.get(id) ?? []).flatMap((held) => {
        const signer = tree.nodes.get(held.statement.signer);
        const copy = tree.copies.get(held.id);
        return signer !== undefined && copy !== undefined && signer.stands.has(held.id) && isAboveFrom(signer, from) ? [{ held, copy }] : [];
    });
    return [...byRecovery, ...byKeys];
};

// A key's removals by others, the ones that stand: the recovery key's, and those of the keys above it.
const removalsByOthers = (tree: Tree, node: Node): readonly Removing[] => {
    node.byOthers ??= removalsFrom(tree, node.id, node.place.above);
    return node.byOthers;
};

// What removals with `keeps` leave: only what every one of them lists. Undefined when none names any.
const keepsAmong = (removals: readonly Removing[]): ReadonlySet<string> | undefined => {
    let keeps: ReadonlySet<string> | undefined;
    for (const { held } of removals) {
        const named = held.statement.keeps;
        const sofar = keeps;
        if (named !== undefined) {
            keeps = new Set(sofar === undefined ? named : named.filter((id) => sofar.has(id)));
        }
    }
    return keeps;
};

// What a removal with `keeps` leaves of the statements a key signed and the handovers it vouched for.
const keepsOf = (tree: Tree, node: Node): ReadonlySet<string> | undefined => keepsAmong(removalsByOthers(tree, node));

// Whether a way in is ruled out: removals of its key, by the recovery key or by keys above where the way would put it,
// list other ways in of that key and not this one. When they list none of its ways in, all of them count.
const ruledOut = (tree: Tree, way: Way): boolean => {
    const keeps = keepsAmong(removalsFrom(tree, way.id, aboveOf(way)));
    return keeps !== undefined && !keeps.has(way.held.id) && [...(tree.waysInto.get(way.id) ?? [])].some((id) => keeps.has(id));
};

// Whether a way in still counts once the removals of its key have been read; why not is said.
const notRuledOut = (tree: Tree, way: Way): boolean => {
    const out = ruledOut(tree, way);
    if (out) {
        drop(tree.reading, way.held, "void", RULED_OUT);
    }
    return !out;
};

// A key placed by its nearest ways in, all naming one place: a place of its own under its parent or at the top, or the
// next in the line of the key it replaces.
const placeKey = (tree: Tree, way: Way, ways: readonly Way[]): Node => {
    const { parent, replaces } = way;
    const into: Place = replaces?.place ?? { line: [], depth: parent === undefined ? 0 : parent.place.depth + 1, above: parent === undefined ? undefined : { place: parent.place, index: parent.index } };
    const vouched = ways.flatMap((each) => each.vouchedAt ?? []);
    const node: Node = {
        id: way.id,
        key: way.key,
        place: into,
        index: into.line.length,
        path: way.path,
        entry: { id: way.held.id, at: way.held.statement.at },
        parent: parent?.id ?? replaces?.parent,
        follows: replaces?.id,
        recoveredAt: vouched.length > 0 ? Math.max(...vouched) : undefined,
        stands: new Map(),
    };
    into.line.push(node);
    tree.nodes.set(node.id, node);
    return node;
};

// The ways in at one distance from the top, every nearer distance settled: each key they bring in that has no place yet
// stands at them, unless they name two places, which leaves it none for good. The keys placed.
const enter = (tree: Tree, ways: readonly Way[]): Node[] => {
    const entered: Node[] = [];
    for (const [id, all] of Map.groupBy(ways, (way) => way.id)) {
        const decided = tree.nodes.has(id) ? NEARER : tree.twice.has(id) ? TWICE : undefined;
        const counting = all.filter((way) => {
            const problem = decided ?? (way.path.length > KEY_PATH_MAX ? TOO_FAR : undefined);
            if (problem !== undefined) {
                drop(tree.reading, way.held, "void", problem);
            }
            return problem === undefined;
        });
        const [first] = counting;
        if (first === undefined) {
            continue;
        }
        if (new Set(counting.map((way) => way.place)).size > 1) {
            tree.twice.add(id);
            for (const way of counting) {
                drop(tree.reading, way.held, "void", TWICE);
            }
            continue;
        }
        for (const way of counting) {
            use(tree.reading, way.held, way.copy);
        }
        entered.push(placeKey(tree, first, counting));
    }
    return entered;
};

// Why the handovers a key vouched for bring nobody into its place.
const handoverProblem = (tree: Tree, last: Node, ways: readonly Way[]): string | undefined => {
    if (new Set(ways.map((way) => way.id)).size > 1) {
        tree.flagged.add(last.id);
        return "the key that vouches for it handed its place to more than one key";
    }
    const vouchedFor = (way: Way): string | undefined => (isOp(way.held, "handover") ? way.held.statement.key.sandbox : undefined);
    return last.key.sandbox !== undefined && ways.some((way) => vouchedFor(way) !== last.key.sandbox) ? "the vouch is for another sandbox than the vouching key's" : undefined;
};

// The ways in a key's handovers open, one step along its line: those its `keeps` and its successor's leave, to one
// successor, of its own sandbox.
const handoverWays = (tree: Tree, last: Node): Way[] => {
    const keeps = keepsOf(tree, last);
    const ways: Way[] = [];
    for (const link of tree.handoversFrom.get(last.id) ?? []) {
        const way: Way = { held: link.held, copy: link.copy, id: link.to, key: link.held.statement.key, place: `after:${last.id}`, replaces: last, path: [...last.path, link.held.id] };
        if (keeps?.has(link.held.id) === false) {
            drop(tree.reading, link.held, "void", "the key that vouches for it was removed keeping other statements");
        } else if (notRuledOut(tree, way)) {
            ways.push(way);
        }
    }
    const problem = handoverProblem(tree, last, ways);
    if (problem === undefined) {
        return ways;
    }
    for (const way of ways) {
        drop(tree.reading, way.held, "void", problem);
    }
    return [];
};

// The ways in a key's adds open, one deeper: the adds of its that stand.
const addWays = (tree: Tree, parent: Node): Way[] =>
    [...parent.stands.values()].toSorted(byCount).flatMap((add): Way[] => {
        const copy = tree.copies.get(add.id);
        if (copy === undefined || !isOp(add, "add")) {
            return [];
        }
        const way: Way = { held: add, copy, id: keyIdOf(add.statement.key.hsig) ?? "", key: add.statement.key, place: `under:${parent.id}`, parent, path: [...parent.path, add.id] };
        return notRuledOut(tree, way) ? [way] : [];
    });

// The ways in at the top: the inception, and each key the recovery key brought in by an add it signed on its line or by
// its vouch in a handover.
const topWays = (tree: Tree, inception: Of<"inception">, accepted: ReadonlySet<string>): Way[] => {
    const ways: Way[] = [];
    const copy = tree.reading.used.get(inception.id);
    if (copy !== undefined) {
        ways.push({ held: inception, copy, id: keyIdOf(inception.statement.key.hsig) ?? "", key: inception.statement.key, place: "root", path: [inception.id] });
    }
    const pathOf = (proof: readonly string[], held: Held): string[] => [...new Set([inception.id, ...proof, held.id])];
    const recovered: Way[] = [];
    for (const { held, copy: signed, proof } of tree.recovery.adds) {
        if (accepted.has(held.id)) {
            recovered.push({ held, copy: signed, id: keyIdOf(held.statement.key.hsig) ?? "", key: held.statement.key, place: "recovery", path: pathOf(proof, held) });
        }
    }
    for (const { held, copy: signed, to } of tree.handoversFrom.get("recovery") ?? []) {
        const generation = tree.recovery.keys.get(held.statement.vouch.fingerprint);
        if (generation === undefined) {
            drop(tree.reading, held, "pending", "the vouch is by a recovery key this set does not know for this author");
        } else if (tree.recovery.vouches.get(generation.fingerprint)?.has(held.id) === false) {
            drop(tree.reading, held, "void", "the recovery key that vouches for it named its successor without keeping it");
        } else {
            recovered.push({ held, copy: signed, id: to, key: held.statement.key, place: "recovery", path: pathOf(generation.proof, held), vouchedAt: held.statement.vouch.at });
        }
    }
    return [...ways, ...recovered.toSorted((left, right) => (left.held.id < right.held.id ? -1 : 1))].filter((way) => notRuledOut(tree, way));
};

// What a key keeps once another took its place: the lowest counts the successor's handovers that stand state.
const retired = (tree: Tree, node: Node, heir: Node, left: Left | undefined): Left => {
    let out = left;
    for (const link of tree.handoversFrom.get(node.id) ?? []) {
        if (link.to === heir.id && tree.reading.used.has(link.held.id)) {
            out = leave(out, link.held.statement.retires ?? NOTHING, link.held.statement.at, link.held.id);
        }
    }
    return out ?? leave(left, NOTHING, heir.entry.at, heir.entry.id);
};

// When the recovery key last vouched for the top of the tree a key stands in, if a recovery's handover opened it.
const recoveredAt = (node: Node): number | undefined => {
    let top = node.place;
    while (top.above !== undefined) {
        top = top.above.place;
    }
    return top.line[0]?.recoveredAt;
};

// The counts a key keeps by what others said: removals by the recovery key and the keys above it, the handover that
// took its place, and a recovery's handover that names it among its own sandbox's earlier keys. Earlier by the one
// clock that can be trusted for it, the recovery key's own: a recovery reaches no key that stands under a recovery
// the recovery key vouched for at the same time or later, so the key of an old recovery, stolen, cannot remove the key
// of a newer one by signing its handover again.
const leftByOthers = (tree: Tree, node: Node): Left | undefined => {
    let left: Left | undefined;
    for (const { held, copy } of removalsByOthers(tree, node)) {
        use(tree.reading, held, copy);
        left = leave(left, held.statement, held.statement.at, held.id);
    }
    const heir = node.place.line[node.index + 1];
    if (heir !== undefined) {
        left = retired(tree, node, heir, left);
    }
    for (const { link, removal } of tree.recovered.get(node.id) ?? []) {
        const { key, vouch, at } = link.held.statement;
        const mine = recoveredAt(node);
        if (tree.nodes.has(link.to) && tree.reading.used.has(link.held.id) && key.sandbox === node.key.sandbox && (mine === undefined || mine < vouch.at)) {
            left = leave(left, removal, at, link.held.id);
        }
    }
    return left;
};

// The statements a key signed whose signature verifies and which a removal with `keeps` did not leave out.
const verifiedOf = (tree: Tree, node: Node): Counted[] => {
    const keeps = keepsOf(tree, node);
    const verified: Counted[] = [];
    for (const held of tree.signedBy.get(node.id) ?? []) {
        const copy = signedCopy(tree.reading, held, "hsig/1", node.key.hsig);
        if (copy === undefined) {
            drop(tree.reading, held, "invalid", "its signature does not verify");
            continue;
        }
        tree.copies.set(held.id, copy);
        tree.counts.set(node.id, Math.max(tree.counts.get(node.id) ?? 0, held.statement.n));
        if (keeps?.has(held.id) === false) {
            drop(tree.reading, held, "void", "its signer was removed keeping other statements");
        } else {
            verified.push(held);
        }
    }
    return verified;
};

// Which of a key's statements stand: one per count, up to the count it left at. Its counts are read upwards, so a
// removal of itself cuts off only what it signed after.
const standing = (tree: Tree, node: Node): void => {
    const verified = verifiedOf(tree, node);
    const counts = Map.groupBy(verified, (held) => held.statement.n);
    for (const held of verified.toSorted(byCount)) {
        const copy = tree.copies.get(held.id);
        if ((counts.get(held.statement.n)?.length ?? 0) > 1) {
            tree.flagged.add(node.id);
            drop(tree.reading, held, "void", `its signer signed two statements at count ${held.statement.n}`);
        } else if (held.statement.n > (node.left?.keysUpTo ?? Number.POSITIVE_INFINITY)) {
            drop(tree.reading, held, "void", "its signer left the set at a lower count");
        } else {
            node.stands.set(held.id, held);
            if (copy !== undefined && isOp(held, "remove") && held.statement.key === node.id) {
                use(tree.reading, held, copy);
                node.left = leave(node.left, held.statement, held.statement.at, held.id);
            }
        }
    }
};

// The tree from the top, a distance at a time. A depth's lines are settled step by step (its first keys, then the keys
// that took their places, and so on), then each of its keys' bounds and which of its statements stand, whose adds are
// the ways into the next depth.
const settleTree = (tree: Tree, top: readonly Way[]): void => {
    let entered = enter(tree, top);
    while (entered.length > 0) {
        const depth: Node[] = [];
        for (let step = entered; step.length > 0; step = enter(tree, step.flatMap((last) => handoverWays(tree, last)))) {
            depth.push(...step);
        }
        for (const node of depth) {
            node.left = leftByOthers(tree, node);
            standing(tree, node);
        }
        entered = enter(tree, depth.flatMap((node) => addWays(tree, node)));
    }
};

// Why a statement nothing took up does not count.
const leftOver = (tree: Tree, held: readonly Held[]): void => {
    for (const each of held) {
        if (settled(tree.reading, each)) {
            continue;
        }
        if (!isOp(each, "add") && !isOp(each, "remove")) {
            drop(tree.reading, each, "pending", "the key that vouches for it is not a key this set holds");
            continue;
        }
        const { signer } = each.statement;
        if (signer !== "recovery" && !tree.nodes.has(signer)) {
            drop(tree.reading, each, "pending", tree.twice.has(signer) ? "its signer signed its way into two places, and holds none" : "its signer is not a key this set holds");
        } else if (isOp(each, "remove") && !tree.nodes.has(each.statement.key)) {
            drop(tree.reading, each, "pending", "it removes a key this set does not hold");
        } else {
            drop(tree.reading, each, "void", "its signer may remove only itself and the keys below it");
        }
    }
};

const recordOf = (node: Node): KeyRecord => {
    const record = { id: node.id, key: node.key, parent: node.parent, follows: node.follows, added: { at: node.entry.at, statement: node.entry.id }, path: node.path };
    return node.left === undefined ? record : { ...record, removed: { ...node.left, successor: node.place.line[node.index + 1]?.id } };
};

const groupedBy = <T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> => Map.groupBy(items, keyOf);

// Every statement that would bring each key in: the root's inception, the adds each key accepted, the handovers it signed.
const waysInto = (root: string, inception: string, adds: readonly Of<"add">[], handovers: readonly Handover[]): Map<string, Set<string>> => {
    const ways = new Map<string, Set<string>>([[root, new Set([inception])]]);
    const enterWay = (key: string, id: string): void => {
        ways.set(key, (ways.get(key) ?? new Set()).add(id));
    };
    for (const add of adds) {
        enterWay(keyIdOf(add.statement.key.hsig) ?? "", add.id);
    }
    for (const link of handovers) {
        enterWay(link.to, link.held.id);
    }
    return ways;
};

// What reading a key set gives: its state, the statements the state rests on (each after the ones it rests on, the
// inception first, so they can be served and carried in this order), and every other statement with why it is left out
// and, when one of its copies verified, that copy.
export interface KeySet {
    readonly state: KeySetState;
    readonly used: readonly KeyStatement[];
    readonly dropped: readonly DroppedStatement[];
}

// The author's key set from whatever statements were fetched, in any order, from any holders. Fails only when the
// author's inception is not among them or does not verify.
export const checkKeySet = (author: string, statements: readonly unknown[], verify: SuiteVerifier): Verdict<KeySet> => {
    const first = readStatements(author, statements, verify);
    if (!first.ok) {
        return first;
    }
    const { reading, inception } = first.value;
    const recovery = readRecovery(reading, inception.statement, first.value.held);
    const held = first.value.held.filter((each) => {
        const annulled = !isOp(each, "inception") && each.statement.signer !== "recovery" && recovery.annulled.has(each.id);
        if (annulled) {
            drop(reading, each, "void", "the recovery key annulled it");
        }
        return !annulled;
    });
    const handovers = readHandovers(reading, held);
    const adds = readAdds(reading, held);
    const counted: Counted[] = held.filter((each): each is Counted => (isOp(each, "add") ? adds.includes(each) : isOp(each, "remove")) && each.statement.signer !== "recovery");
    const tree: Tree = {
        reading,
        recovery,
        nodes: new Map(),
        twice: new Set(),
        flagged: new Set(),
        counts: new Map(),
        copies: new Map(),
        signedBy: groupedBy(counted, (each) => each.statement.signer),
        removalsOf: groupedBy(counted.filter((each) => isOp(each, "remove")), (each) => each.statement.key),
        handoversFrom: groupedBy(handovers, (link) => link.from),
        recovered: groupedBy(handovers.flatMap((link) => (link.from === "recovery" ? (link.held.statement.removes ?? []).map((removal) => ({ link, removal })) : [])), ({ removal }) => removal.key),
        waysInto: waysInto(keyIdOf(inception.statement.key.hsig) ?? "", inception.id, adds, handovers),
    };
    settleTree(tree, topWays(tree, inception, new Set(adds.map((add) => add.id))));
    leftOver(tree, held);
    const state: KeySetState = {
        author,
        keys: new Map([...tree.nodes.values()].map((node) => [node.id, recordOf(node)])),
        recovery: recovery.named,
        flagged: new Set([...tree.flagged, ...tree.twice, ...(recovery.flagged ? ["recovery"] : [])]),
        counts: new Map([...tree.counts, ...(recovery.count > 0 ? ([["recovery", recovery.count]] as const) : [])]),
    };
    const dropped = sortedById(reading.dropped.values()).map((each) => {
        const copy = verifiedCopy(reading, each.id);
        return copy === undefined ? each : { ...each, copy };
    });
    return { ok: true, value: { state, used: [...reading.used.values()], dropped: [...reading.malformed, ...dropped] } };
};

// The statements that carry one key from nothing, the inception first: its own way in and those of every key on the
// way down to it. Read alone they bring the key in, so a push carries these to a node that holds none of the set. At
// most KEY_PATH_MAX of them, since a key further from the inception never counts.
export const ancestryOf = (set: KeySet, keyId: string): readonly KeyStatement[] | undefined => {
    const record = set.state.keys.get(keyId);
    if (record === undefined) {
        return undefined;
    }
    const used = new Map(set.used.map((signed) => [statementId(signed), signed]));
    return record.path.flatMap((id) => used.get(id) ?? []);
};

// The handovers a set rests on that a recovery key vouched for: what a `recovery` statement naming a new key lists as
// `keeps`, so the keys those handovers brought in stay.
export const recoveryHandovers = (set: KeySet): readonly string[] => set.used.flatMap((signed) => (signed.statement.op === "handover" && signed.statement.vouch.by === "recovery" ? [statementId(signed)] : []));

// The statements a set rests on that carry one key's signature: the ones it signed, the handovers it vouched for, and
// the ones that brought it in. What a removal of a stolen key lists as `keeps`, so that nothing its thief signs later
// counts: no second statement at a count it used, no handover of its place, no other way in.
export const signedBy = (set: KeySet, keyId: string): readonly string[] =>
    set.used.flatMap((signed) => {
        const { statement } = signed;
        if (statement.op === "inception") {
            return [];
        }
        const vouched = statement.op === "handover" && statement.vouch.by === "key" && keyIdOf(statement.vouch.keys.hsig) === keyId;
        const accepted = statement.op === "add" && keyIdOf(statement.key.hsig) === keyId;
        return statement.signer === keyId || vouched || accepted ? [statementId(signed)] : [];
    });
