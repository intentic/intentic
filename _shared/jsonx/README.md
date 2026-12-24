# jsonx

JSON exactly as Rust's serde and serde_json write and accept it, for the Blood packages whose other end is serde or was built against it.

`@derive(jsonx.Json)` gives a type its codec. `@derive(jsonx.Schema)` beside it lets a generator write the type's TypeScript and JSON Schema from the same attributes and doc comments. `std.Json` is right for a program's own files, but it is not serde: the head of [src/jsonx.blood](src/jsonx.blood) says where they differ.

```blood
@derive(jsonx.Json, Eq, Show)
@jsonx.Json(tag: "type", rename_all: "camelCase", rename_all_fields: "camelCase")
pub enum Told {
    Ping
    Moved { page_id: str, at: f64, @jsonx.Json(omit: true) by: Option<str> }
    Note(Note)
}

let told: Told = jsonx.decode<Told>(bytes)?        // fails { jsonx.Bad }
jsonx.encode_into(told, mut out)                   // {"type":"moved","pageId":"p1","at":2.0}
```

## Rules

- Attributes have serde's names where serde has one. `omit` is `default` with `skip_serializing_if`: an empty value is a missing key. An `Option` without it is written as `null`.
- Reading trusts nothing: nesting stops at 128 levels, and a key a peer picks is never looked up in an unseeded table. The caller bounds the length.
- An error says where and why, and never quotes the text, so it is safe to log for a message that holds a secret.
- A type whose JSON is not its shape implements `jsonx.Json` by hand, as [src/impls.blood](src/impls.blood) does for the standard types.
- TypeScript cannot be made for `untagged`, `other` or a flattened field; write that one with `ts`.

## Key files

- [src/jsonx.blood](src/jsonx.blood): the trait, every attribute, `decode` and `encode_into`.
- [src/reader.blood](src/reader.blood): the cursor.
- [src/plan.blood](src/plan.blood): what the attributes mean, checked, for [derive.blood](src/derive.blood) and [derive_write.blood](src/derive_write.blood).
- [src/describe.blood](src/describe.blood): a type as data, for [ts.blood](src/ts.blood) and [json_schema.blood](src/json_schema.blood).
- [golden/serde.jsonl](golden/serde.jsonl): what serde made of 840 random and damaged texts.

## Commands

```sh
blood test _shared/jsonx      # from the workspace's root, where it finds the golden files
```
