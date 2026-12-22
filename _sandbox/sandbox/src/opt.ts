/* Spread helper for optional fields: `...opt("key", value)` puts the key on the object only when the value is present. */
export const opt = <K extends PropertyKey, V>(key: K, value: V | undefined): { readonly [P in K]?: V } =>
    (value === undefined ? {} : { [key]: value }) as { readonly [P in K]?: V };

// Keys with a defined value only; `exactOptionalPropertyTypes` makes an explicit `undefined` differ from an absent key,
// so `Partial` will not do.
type Present<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

export const present = <T extends object>(fields: T): Present<T> =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Present<T>;
