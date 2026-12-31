"""A ROOM FOR HEADPHONES: what each of seven speakers in a small, dry listening room sends to each ear, as one sound file that
PipeWire's convolver plays everything through (README.md, "Sound").

On headphones the left channel is in the left ear and nothing of it in the right one, so it sounds inside the head. What
puts it outside is what the ears get from real speakers: each one in both ears, later and duller in the far one, and with
the first reflections of the walls, which matter most (Best et al., "Sound externalization", Trends in Hearing, 2020).

The ears are measured, not made up: the KU 100 dummy head of the University of York's SADIE II database (Apache 2.0;
Armstrong, Thresh, Murphy and Kearney, "A perceptual evaluation of individual and non-individual HRTFs", Applied Sciences 8,
2018). Its left and right are made alike, so that nothing leans to one side.

The sound of the room is then evened out: the power the two front speakers bring to an ear is made as flat over the
frequencies as the headphones played it before (after Merimaa, "Modification of HRTF filters to reduce timbral effects in
binaural synthesis", AES 127, 2009), and as loud. Music keeps its colour, and turning it on and off is a fair comparison.

    python3 room.py D1_48K_24bit_256tap_FIR_SOFA.sofa room.wav

Channels of the file: front speaker to the near ear, to the far ear, centre to either ear, side near, side far, back near,
back far. The low-frequency channel has no direction and needs none of this.
"""
import struct
import sys

import h5py
import numpy as np

RATE = 48000
LENGTH = 3072  # 64 ms: after that the reflections are 40 dB down
# Where the speakers stand, in degrees to the left of straight ahead (ITU-R BS.2051: the front ones at 30, a 7.1 set's sides
# at 90 and its back at 135 to 150).
SPEAKERS = {"front": 30, "centre": 0, "side": 90, "back": 142}
AWAY = 2.0  # metres
ROOM = np.array([5.6, 4.3, 2.6])
HEAD = np.array([2.35, 2.15, 1.2])  # x to the front, y to the left
# What a wall gives back, and how much duller each time: curtains, a sofa, a carpet and a shelf, not a bathroom.
GIVES_BACK = {"walls": 0.55, "floor": 0.45, "ceiling": 0.60}
DULLER = 0.35
SOUND = 343.0


def measured(path):
    with h5py.File(path) as sofa:
        assert int(sofa["Data.SamplingRate"][0]) == RATE
        where, heard = sofa["SourcePosition"][:], sofa["Data.IR"][:].astype(float)
    turn, up = np.radians(where[:, 0]), np.radians(where[:, 1])
    return np.stack([np.cos(up) * np.cos(turn), np.cos(up) * np.sin(turn), np.sin(up)], 1), heard


def from_there(ears, direction):
    """What the near-left and the right ear get from `direction`, the mean of the head and its mirror image."""
    directions, heard = ears
    this = heard[np.argmax(directions @ direction)]
    mirrored = heard[np.argmax(directions @ (direction * [1, -1, 1]))][::-1]
    return (this + mirrored) / 2


def image_sources(speaker):
    """The speaker, and its reflections up to the third order: where each seems to stand, how loud and how dull it is."""
    for i in range(-3, 4):
        for j in range(-3, 4):
            for k in range(-3, 4):
                if abs(i) + abs(j) + abs(k) > 3:
                    continue
                turns = np.array([i, j, k])
                place = np.where(turns % 2 == 0, turns * ROOM + speaker, (turns + 1) * ROOM - speaker)
                # Each step up is a bounce off the ceiling and the floor in turn.
                low, high = (abs(k) + 1) // 2, abs(k) // 2
                if k > 0:
                    low, high = high, low
                bounces = abs(i) + abs(j) + abs(k)
                yield place, GIVES_BACK["walls"] ** (abs(i) + abs(j)) * GIVES_BACK["floor"] ** low * GIVES_BACK["ceiling"] ** high, bounces


def speaker_to_ears(ears, degrees):
    at = HEAD + AWAY * np.array([np.cos(np.radians(degrees)), np.sin(np.radians(degrees)), 0])
    direct, walls = np.zeros((2, 2, LENGTH * 2))
    for place, loud, bounces in image_sources(at):
        way = place - HEAD
        far = np.linalg.norm(way)
        late = (far - AWAY) / SOUND * RATE
        if late > LENGTH - 256:
            continue
        both = from_there(ears, way / far) * loud * AWAY / far
        for _ in range(bounces):
            # A reflection comes back duller, by one step of the simplest low pass.
            both = (1 - DULLER) * both + DULLER * (np.roll(both, 1, 1) + np.roll(both, -1, 1)) / 2
        whole, part = int(late), late - int(late)
        out = walls if bounces else direct
        out[:, whole : whole + 256] += both * (1 - part)
        out[:, whole + 1 : whole + 257] += both * part
    # The reflections begin at 250 Hz: below, a room only booms and swallows, and no ear needs it to hear outside the head.
    s = 1j * np.fft.rfftfreq(LENGTH * 4, 1 / RATE) / 250
    return direct + np.fft.irfft(np.fft.rfft(walls, LENGTH * 4) * s**2 / (s**2 + np.sqrt(2) * s + 1), LENGTH * 4)[:, : LENGTH * 2]


def smooth(power, octaves):
    """The mean over a band `octaves` wide around each frequency."""
    n = len(power)
    sums = np.concatenate([[0], np.cumsum(power)])
    f = np.arange(n)
    low = np.clip(np.floor(f * 2 ** (-octaves / 2)).astype(int), 0, n - 1)
    high = np.clip(np.ceil(f * 2 ** (octaves / 2)).astype(int) + 1, 1, n)
    return (sums[high] - sums[low]) / (high - low)


def least_delay(gain, n):
    """The filter with this gain at each frequency that is over soonest."""
    whole = np.concatenate([gain, gain[-2:0:-1]])
    folded = np.fft.ifft(np.log(whole)).real
    folded[1 : n // 2] *= 2
    folded[n // 2 + 1 :] = 0
    return np.fft.ifft(np.exp(np.fft.fft(folded))).real


def main(sofa, to):
    ears = measured(sofa)
    parts = {name: speaker_to_ears(ears, degrees) for name, degrees in SPEAKERS.items()}
    n = LENGTH * 4
    hz = np.fft.rfftfreq(n, 1 / RATE)
    near, far = np.fft.rfft(parts["front"], n)
    # Two sides that have nothing in common, and one that is the same in both, as a voice in the middle is. Of music's deep
    # notes most is the same in both, and of its high ones less than half.
    same = np.interp(np.log(np.maximum(hz, 1)), np.log([300, 1500]), [0.7, 0.4])
    front = (1 - same) * (np.abs(near) ** 2 + np.abs(far) ** 2) + same * np.abs(near + far) ** 2
    even = 1 / np.sqrt(smooth(front, 1 / 3))
    # Below 60 Hz and above 16 kHz nothing is made up for, and nowhere more than 9 dB.
    middle = np.median(even[(hz > 200) & (hz < 6000)])
    even = np.clip(even / middle, 10 ** (-9 / 20), 10 ** (9 / 20)) * middle
    even[hz < 60] = even[np.searchsorted(hz, 60)]
    even[hz > 16000] = even[np.searchsorted(hz, 16000)]
    # Half a wave of silence that all the measurements begin with is left out: it is delay and nothing else.
    first = min(int(np.argmax(np.abs(p).max(0) > np.abs(p).max() * 0.002)) for p in parts.values())
    end = np.ones(LENGTH)
    end[-512:] = np.cos(np.linspace(0, np.pi / 2, 512)) ** 2
    out = []
    for name in ("front", "centre", "side", "back"):
        done = np.fft.irfft(np.fft.rfft(parts[name], n) * np.fft.rfft(least_delay(even, n), n), n)[:, first : first + LENGTH] * end
        out += [done.mean(0)] if name == "centre" else [done[0], done[1]]
    sound = np.stack(out, 1).astype("<f4")
    channels = sound.shape[1]
    about = struct.pack("<HHIIHH", 3, channels, RATE, RATE * channels * 4, channels * 4, 32)
    with open(to, "wb") as f:
        f.write(b"RIFF" + struct.pack("<I", 36 + sound.nbytes) + b"WAVEfmt " + struct.pack("<I", 16) + about)
        f.write(b"data" + struct.pack("<I", sound.nbytes) + sound.tobytes())


if __name__ == "__main__":
    main(*sys.argv[1:])
