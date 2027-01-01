# An older NVIDIA card with Intentic OS

What a card from before the GTX 16 does here, and how to help us find out.

**We have never had one to try.** The driver loads in our tests, on a card that is only imitated and shows no picture. Keep your old system until you have seen your own work.

## Which driver it gets

| Card | Driver |
| --- | --- |
| GTX 16, RTX 20 and newer | NVIDIA's, part of the system |
| GTX 745 and 750, GTX 900, GTX 10, GT 1030, MX100 to MX300, TITAN X to TITAN V | NVIDIA's older one, downloaded |
| Older than those | The free one only, which is slow for video and games |

## What happens

1. The stick and the first start use the free driver. It shows a picture and is slow. The installer says so.
2. Once it is online, the PC downloads NVIDIA's driver by itself, about 400 MB. Nothing tells you when it is done: look in **System settings ▸ System**, under the card's name.
3. Press **Restart now** there. From then on the PC uses it, also without a network. Updates bring their own.

On a laptop with two graphics chips it stays with the free driver, because NVIDIA's older one never lets the card sleep. **Use NVIDIA's driver** changes that.

## If the screen stays dark

Hold the power button until the PC is off, and start it again. It is back on the free driver, and stays there until you press **Use NVIDIA's driver**.

If it does not come back, start from [the recovery menu](intentic-os-recovery.md): **Start without NVIDIA's driver for the graphics card**.

In a terminal, `ic os graphics status` says which driver the card has and why. `ic os graphics nouveau` and `ic os graphics nvidia` choose.

## Tell us how it went

[Open an issue](https://github.com/intentic/intentic/issues/new) with the card's name, whether it showed a picture after the restart, and what `ic os graphics status` says. Good or bad, yours may be the first we hear of.
