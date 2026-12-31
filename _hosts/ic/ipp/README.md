# ipp

IPP messages as bytes (RFC 8010): every value type `ic os printers` asks with or reads, with nothing trusted that arrives.

[ic](..) speaks with CUPS and with the printers themselves in it. Connections are its own; this has none.

## Key files

- [src/ipp.blood](src/ipp.blood): `Value`, `Message`, `Message.bytes`, `parse`, and reading a group by its attributes' names.

## Commands

```sh
blood test _hosts/ic/ipp
```
