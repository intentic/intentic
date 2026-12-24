# castd-bench

One viewer of a castd that measures what it is sent: how many pictures, how large, how late and at what cost.

The sandbox image has it beside castd. Run alone it says how to call it. [src/main.blood](src/main.blood) is the run and [src/report.blood](src/report.blood) what it prints.

```sh
_tools/blood/build.sh linux-x64 castd.bench.main castd-bench
castd-bench --socket <path> --session <name> --key-file <file>
```
