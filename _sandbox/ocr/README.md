# ocr

Reads the text in an image on this machine, for the privacy shield and the sandbox's `ocr` command.

It runs PaddleOCR's PP-OCRv6 on onnxruntime-node. Nothing leaves the machine.

## Rules

- The models come with the `privacy` image pack, under `/opt/privacy-models/pp-ocrv6` (`PRIVACY_OCR_MODEL_DIR` overrides). Without them `ocr --check` exits 2.
- Keep reading on the worker thread. The model runs synchronously, and on the daemon's thread one large photo would freeze it.
- The processing around the models matches PaddleOCR and OpenCV, and tests hold the numbers. The box threshold is lowered on purpose.
- Import `./models` to ask whether the reader is installed. `./paddle-ocr` and `./raster` load native libraries.
- The image links the `ocr` command into `/usr/local/bin`, and `fileq` calls it.

## Key files

- [src/paddle-ocr.ts](src/paddle-ocr.ts): `loadTextReader` and reading order.
- [src/paddle-ocr-engine.ts](src/paddle-ocr-engine.ts): detection, recognition and upside-down pages.
- [src/raster.ts](src/raster.ts): image decoding and resampling.
- [src/text-detection.ts](src/text-detection.ts): text boxes from the detector's output.
- [src/cli.ts](src/cli.ts): the `ocr` command.

## Commands

```sh
pnpm --filter @intentic/ocr test
```
