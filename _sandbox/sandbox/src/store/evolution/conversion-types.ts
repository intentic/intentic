import type { z } from "zod";
import type {
    AtConversion,
    DropConversion,
    FoldConversion,
    MapValueConversion,
    PinDefaultConversion,
    RenameConversion,
    RetireEntriesConversion,
    RetypeConversion,
    TransformConversion,
} from "./conversions.js";
import type { DocumentSpec } from "./documents.js";

// The conversions of conversions.ts replayed on types: given a shape an earlier build wrote (frozen by the shape
// generator, store/shapes/write-state-shapes.ts) and a document's history, the shape its conversions leave. The
// generated checks (written before every typecheck by `write-state-shapes.ts --checks`) require that shape to be
// assignable to what today's schema accepts, so a schema change that would strand an old file fails the typecheck at
// the document until a conversion covers it.
// The declarative conversions are modelled exactly; `transform` by its declared input and output.

// Keys renamed as the value moves: optionality follows the key, since a homomorphic mapped type keeps modifiers.
type Renamed<S, From extends string, To extends string> = From extends keyof S
    ? { [K in keyof S as K extends From ? To : K extends To ? never : K]: S[K] }
    : S;

type ReplaceIn<V, In, Out> = V extends In ? Out : V;

type MapIn<V, Mapping> = V extends keyof Mapping ? Mapping[V] : V;

// A key only an index signature covers (a shape a `transform` left as a bare JSON object) says nothing of its value, so
// it is read as the absent key it may well be. A required key keeps its value, including a union arm’s literal.
type Pinned<S, Key extends string, Value> = Key extends keyof S
    ? unknown extends S[Key & keyof S]
        ? S & { [K in Key]: Value }
        : undefined extends S[Key & keyof S]
          ? { [K in keyof S as K extends Key ? never : K]: S[K] } & { [K in Key]: Exclude<S[K & keyof S], undefined> | Value }
          : S
    : S & { [K in Key]: Value };

type Field<S, Key extends string, Replace> = Key extends keyof S ? { [K in keyof S]: K extends Key ? Replace : S[K] } : S;

// One conversion over one shape. Retiring removes entries: an entry shape loses the retired arms of its union, a list
// shape the retired arms of its element. Every other conversion rewrites an object's fields; an array or a primitive is
// never an object a field conversion touches.
export type ApplyConversion<S, C> =
    C extends RetireEntriesConversion<infer Gone> ? (S extends ReadonlyArray<infer E> ? Exclude<E, Gone>[] : Exclude<S, Gone>) : ApplyToFields<S, C>;

type ApplyToFields<S, C> = S extends readonly unknown[]
    ? S
    : S extends object
      ? C extends RenameConversion<infer From, infer To>
          ? Renamed<S, From, To>
          : C extends DropConversion<infer Key>
            ? Omit<S, Key>
            : C extends RetypeConversion<infer Key, infer In, infer Out>
              ? Field<S, Key, ReplaceIn<S[Key & keyof S], In, Out>>
              : C extends MapValueConversion<infer Key, infer Mapping>
                ? Field<S, Key, MapIn<S[Key & keyof S], Mapping>>
                : C extends PinDefaultConversion<infer Key, infer Value>
                  ? Pinned<S, Key, Value>
                  : C extends TransformConversion<infer In, infer Out>
                    ? S extends In
                        ? Out
                        : S
                    : C extends FoldConversion<infer From, infer Into, infer Out>
                      ? Omit<S, From | Into> & { [K in Into]: Out }
                      : C extends AtConversion<infer Path, infer Inner>
                        ? ApplyAt<S, Path, Inner>
                        : S
      : S;

type ApplyToEach<S, C> =
    S extends ReadonlyArray<infer E> ? ApplyConversion<E, C>[] : S extends Readonly<Record<string, infer V>> ? Record<string, ApplyConversion<V, C>> : S;

type AtEach<S, Rest extends string, C> =
    S extends ReadonlyArray<infer E> ? ApplyAt<E, Rest, C>[] : S extends Readonly<Record<string, infer V>> ? Record<string, ApplyAt<V, Rest, C>> : S;

// A dotted path into the shape, `*` meaning every element or value, as the runtime `at` walks it: a union one arm at a
// time, so an arm without the key (an optional object's `undefined`, another variant) stays as it was, as the runtime
// passes over a value it cannot step into. Taken whole, a union's keys are only those every arm shares.
export type ApplyAt<S, Path extends string, C> = S extends unknown
    ? Path extends `${infer Head}.${infer Rest}`
        ? Head extends "*"
            ? AtEach<S, Rest, C>
            : Field<S, Head, ApplyAt<S[Head & keyof S], Rest, C>>
        : Path extends "*"
          ? ApplyToEach<S, C>
          : Field<S, Path, ApplyConversion<S[Path & keyof S], C>>
    : never;

// Two conversions in a row that drop keys at the same place, as one conversion dropping them all: `Omit` of the keys
// together is `Omit` of each in turn. The replay's cost grows with how many steps it nests, and a carried history is
// replayed at depth (a bundle's definition's settings table, through every step of settings.json's), so a run of retired
// keys is one step there, not one per key: without it, the next key settings.json retired would put a bundle's shapes
// past the compiler's instantiation depth. `never` for any other pair.
type SamePath<A extends string, B extends string> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type MergedDrops<A, B> =
    A extends DropConversion<infer First>
        ? B extends DropConversion<infer Second>
            ? DropConversion<First | Second>
            : never
        : A extends AtConversion<infer Path, infer InnerA>
          ? B extends AtConversion<infer Other, infer InnerB>
              ? SamePath<Path, Other> extends true
                  ? [MergedDrops<InnerA, InnerB>] extends [never]
                      ? never
                      : AtConversion<Path, MergedDrops<InnerA, InnerB>>
                  : never
              : never
          : never;

// A whole history, left to right, each run of drops at one place taken as one step (MergedDrops).
export type ApplyChain<S, History> = History extends readonly [infer Head, infer Next, ...infer Rest]
    ? [MergedDrops<Head, Next>] extends [never]
        ? ApplyChain<ApplyConversion<S, Head>, [Next, ...Rest]>
        : ApplyChain<S, [MergedDrops<Head, Next>, ...Rest]>
    : History extends readonly [infer Head]
      ? ApplyConversion<S, Head>
      : S;

// What a frozen shape becomes under a document's history.
export type Converted<S, D extends DocumentSpec> = ApplyChain<S, D["history"]>;

// Holds when `Actual` fits `Target`; a violation names the incompatible property in the compiler's own words, which is
// the whole point of spelling the check as a constraint rather than a conditional that answers `false`.
export type Fits<Target, Actual extends Target> = Actual;

// What today's schema accepts for one document (one entry of it for an entry list or a keyed record).
export type Accepted<D extends DocumentSpec> = z.input<D["schema"]>;

// Keys a history retires: a rename's old name, a dropped key. None may name a key today's schema declares, or every read
// would remove it (the second of the two rules conversions.ts states).
type RetiredBy<C> = C extends RenameConversion<infer From, string> ? From : C extends DropConversion<infer Key> ? Key : never;
export type Retired<History> = History extends readonly (infer C)[] ? RetiredBy<C> : never;

// The overlap, which the generated checks require to be `never`.
export type ReusedKeys<D extends DocumentSpec> = Extract<Retired<D["history"]>, keyof Accepted<D>>;

// Assignability cannot see a key that went away: an old file's `roleRouting` fits a schema that no longer declares it
// (the key is simply extra), so a rename or removal without its conversion passes `Fits` and quietly resets the owner's
// value to its default. This names every such key instead, as a dotted path (`[]` an element of a list, `{}` a value
// of a record): each key an old shape holds, after its conversions, that today's schema does not declare anywhere at
// that place. The generated checks require it to be `never`; a `drop` or a `rename` in the history is how a key leaves.
type IsAny<T> = 0 extends 1 & T ? true : false;
// Every arm's keys, and a key's value across the arms that have it: a discriminated union is compared arm-blind, so a
// key moving between arms is not a vanish, only a key no arm declares.
type KeysOf<T> = T extends unknown ? keyof T : never;
type ValueOf<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
type Plain<T> = Exclude<T, undefined | null>;
// Bounded, so a deep or recursive shape stops looking rather than overflowing the checker.
type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7, 8];
export type Vanished<Old, Now, Path extends string = "", D extends number = 9> = [D] extends [never]
    ? never
    : IsAny<Old> extends true
      ? never
      : IsAny<Now> extends true
        ? never
        : unknown extends Now
          ? never
          : Plain<Old> extends infer O
            ? O extends readonly (infer E)[]
                ? Plain<Now> extends infer N
                    ? N extends readonly (infer F)[]
                        ? Vanished<E, F, `${Path}[].`, Depth[D]>
                        : never
                    : never
                : O extends object
                  ? string extends keyof O
                      ? // A record then: its keys were never names, so only its values can lose any.
                        string extends KeysOf<Plain<Now>>
                          ? Vanished<O[keyof O], ValueOf<Plain<Now>, string>, `${Path}{}.`, Depth[D]>
                          : never
                      : string extends KeysOf<Plain<Now>>
                      ? // A record (or a loose object) today: every key is declared; its values still are not free.
                        Vanished<O[keyof O], ValueOf<Plain<Now>, string>, `${Path}{}.`, Depth[D]>
                        : Exclude<
                              {
                                  [K in keyof O & string]: K extends KeysOf<Plain<Now>> ? Vanished<O[K], ValueOf<Plain<Now>, K>, `${Path}${K}.`, Depth[D]> : `${Path}${K}`;
                              }[keyof O & string],
                              undefined
                          >
                  : never
            : never;

// The keys an old shape of a document loses silently under today's schema: less those a step moves out on purpose.
export type VanishedKeys<S, D extends DocumentSpec> = Exclude<Vanished<Converted<S, D>, Accepted<D>>, D["movedByStep"][number]>;
