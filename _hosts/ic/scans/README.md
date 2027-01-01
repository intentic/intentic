# scans

What a scanner is asked and what it answers (eSCL, which every AirPrint scanner speaks), and its pictures as a PDF. Nothing that arrives is trusted.

[ic](..) finds scanners and speaks with them in it. Connections and files are its own; this has none.

## Key files

- [src/escl.blood](src/escl.blood): what a scanner can do, what it is asked for, and how it is doing.
- [src/xml.blood](src/xml.blood): as much XML as scanners say.
- [src/pictures.blood](src/pictures.blood): how large a JPEG is, and several of them as the pages of a PDF.

## Commands

```sh
blood test _hosts/ic/scans
```
