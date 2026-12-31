# ignore-rules

What a `.gitignore` says of a path, for the Blood programs that walk a workspace: [netd](../../_sandbox/netd)'s change feed and [filesd](../../_sandbox/filesd)'s folder listings.

It answers for one file's rules and one path. Which files apply to a folder, and in which order, is the walker's to know. The daemon's own walks use [workspace-ignore](../workspace-ignore), in TypeScript, which ignores the case of a name where this does not.

## Key files

- [src/ignore_rules.blood](src/ignore_rules.blood): the rules, read as ripgrep's `ignore` crate reads them.

## Commands

```sh
blood test _shared/ignore-rules
```
