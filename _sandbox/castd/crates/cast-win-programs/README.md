# cast-win-programs

A program for a Windows PC that shows what [cast-win](../cast-win) does there: monitors, encoders, capture, input and sound.

It is for development and is not shipped. [src/main.blood](src/main.blood) lists its commands. `probe` lists the monitors and tries every encoder.

```sh
_tools/blood/build.sh windows-x64 cast.win.programs.main cast-win.exe
```
