// THE END OF THE SOUND'S WAY to a speaker or headphones, when the owner has one of the improvements on (README.md, "Sound").
// A LADSPA filter, which PipeWire runs inside the output itself: `finish` of two channels, and `finish-around` of the eight
// of a 7.1 output, for a TV or a receiver. It does up to three things, in this order:
//
// - Fuller speakers. A laptop's speakers play nothing below about 100 Hz: what is sent there only moves them, and takes the
//   room the rest needs. It is taken out, and its overtones are played in its place, from which the ear hears the low note
//   all the same (the missing fundamental; Larsen and Aarts, "Audio Bandwidth Extension", 2004).
// - Even loudness. How loud it sounds is measured as broadcasters do (ITU-R BS.1770), and brought slowly towards one level,
//   with what bursts out held back at once. Quiet passages are not taken for quiet speech: below a floor nothing is raised.
//   Every channel is turned up and down as one, so nothing moves to the side.
// - A limiter, always. What the two above, or the headphones' room before them, make louder than the output can play is
//   turned down 5 ms before it comes. It counts what lies between two samples too, where a converter goes over.
//
// Nothing here makes a system call, allocates or waits once it runs.

#include <immintrin.h>
#include <ladspa.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// The channels: left and right first, and then those of a 7.1 output in its order.
enum { LEFT, RIGHT, CENTRE, LOWS, BACK_LEFT, BACK_RIGHT, SIDE_LEFT, SIDE_RIGHT, MOST_CHANNELS };
// The ports: a way in for each channel, a way out for each, and then these.
enum { FULLER, EVEN, LATENCY, CONTROLS };

// ---- one filter of the second order, in double: at 40 Hz of 48,000 a float has too few digits.

typedef struct { double b0, b1, b2, a1, a2; } Shape;
typedef struct { double x, y; } Rest;

static double through(const Shape *s, Rest *r, double in) {
    double out = s->b0 * in + r->x;
    r->x = s->b1 * in - s->a1 * out + r->y;
    r->y = s->b2 * in - s->a2 * out;
    return out;
}

static Shape shape(double b0, double b1, double b2, double a0, double a1, double a2) {
    return (Shape){ b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0 };
}

static Shape low_pass(double hz, double q, double rate) {
    double w = 2 * M_PI * hz / rate, c = cos(w), a = sin(w) / (2 * q);
    return shape((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a);
}

static Shape high_pass(double hz, double q, double rate) {
    double w = 2 * M_PI * hz / rate, c = cos(w), a = sin(w) / (2 * q);
    return shape((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a);
}

// The two filters of BS.1770, whose coefficients the standard gives at 48 kHz, for any rate.
static Shape head_of_the_ear(double rate) {
    double k = tan(M_PI * 1681.974450955533 / rate), q = 0.7071752369554196;
    double vh = pow(10, 3.999843853973347 / 20), vb = pow(vh, 0.4996667741545416);
    return shape(vh + vb * k / q + k * k, 2 * (k * k - vh), vh - vb * k / q + k * k, 1 + k / q + k * k, 2 * (k * k - 1), 1 - k / q + k * k);
}
static Shape lows_of_the_ear(double rate) {
    double k = tan(M_PI * 38.13547087602444 / rate), q = 0.5003270373238773, a0 = 1 + k / q + k * k;
    return (Shape){ 1, -2, 1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0 };
}

// How much of the way to a new value one sample goes, for a value that gets there in about `seconds`.
static double pace(double seconds, double rate) { return 1 - exp(-1 / (seconds * rate)); }
static double loud(double power) { return power > 1e-12 ? -0.691 + 10 * log10(power) : -120; }
static double times(double decibels) { return pow(10, decibels / 20); }
static double within(double x, double low, double high) { return x < low ? low : x > high ? high : x; }

// ---- fuller speakers

#define DEEPEST 100.0  // what the speakers are spared, in Hz
#define HIGHEST_LOW 115.0  // the low notes whose overtones are played

typedef struct {
    Shape spare[2], only_lows[3], overtones[4];
    Rest spared[2][2], low[3], over[4];
    double height, let_go;
} Fuller;

static void fuller_begin(Fuller *f, double rate) {
    memset(f, 0, sizeof *f);
    // Fourth order, as flat as it gets above its corner.
    f->spare[0] = high_pass(DEEPEST, 0.5411961, rate);
    f->spare[1] = high_pass(DEEPEST, 1.3065630, rate);
    f->only_lows[0] = high_pass(32, 0.7071068, rate);
    f->only_lows[1] = low_pass(HIGHEST_LOW, 0.5411961, rate);
    f->only_lows[2] = low_pass(HIGHEST_LOW, 1.3065630, rate);
    f->overtones[0] = high_pass(DEEPEST, 0.5411961, rate);
    f->overtones[1] = high_pass(DEEPEST, 1.3065630, rate);
    f->overtones[2] = low_pass(700, 0.5411961, rate);
    f->overtones[3] = low_pass(700, 1.3065630, rate);
    f->let_go = exp(-1 / (0.060 * rate));
}

static void fuller_run(Fuller *f, double *left, double *right) {
    double x = (*left + *right) / 2;
    for (int i = 0; i < 3; i++) x = through(&f->only_lows[i], &f->low[i], x);
    // How high the wave stands. Divided by it the wave is a cosine, of which these polynomials (Chebyshev's) make exactly the
    // second to the fifth overtone, each as loud for a quiet note as for a loud one.
    f->height = fmax(fabs(x), f->height * f->let_go);
    double sum = 0;
    if (f->height > 1e-6) {
        double c = x / f->height, d = c * c;
        sum = f->height * (0.32 * (2 * d - 1) + 0.29 * c * (4 * d - 3) + 0.19 * (8 * d * d - 8 * d + 1) + 0.11 * c * (16 * d * d - 20 * d + 5));
    }
    for (int i = 0; i < 4; i++) sum = through(&f->overtones[i], &f->over[i], sum);
    for (int i = 0; i < 2; i++) {
        *left = through(&f->spare[i], &f->spared[0][i], *left);
        *right = through(&f->spare[i], &f->spared[1][i], *right);
    }
    *left += sum;
    *right += sum;
}

// ---- even loudness

#define AIM -20.0  // LUFS: between a film's (-24 to -31) and music's (-14)
#define MOST 14.0  // dB it raises or lowers at most
#define FLOOR -58.0  // LUFS: below this it is a quiet place, and not speech
#define BURST 5.0  // dB over the aim at which what bursts out is held back, to a third of what is over

// How much each channel counts, as BS.1770 has it: what is beside or behind sounds louder, and the low-frequency channel is
// left out.
static const double COUNTS[MOST_CHANNELS] = { 1, 1, 1, 0, 1.41, 1.41, 1.41, 1.41 };

typedef struct {
    Shape head, lows;
    Rest state[MOST_CHANNELS][2];
    double rate, now, lately, quick, gain, heard;
    double p_now, p_quick_up, p_quick_down, p_gain;
} Even;

static void even_begin(Even *e, double rate) {
    memset(e, 0, sizeof *e);
    e->rate = rate;
    e->head = head_of_the_ear(rate);
    e->lows = lows_of_the_ear(rate);
    e->p_now = pace(0.2, rate);
    e->p_quick_up = pace(0.015, rate);
    e->p_quick_down = pace(0.25, rate);
    e->p_gain = pace(0.008, rate);
    e->gain = 1;
}

static double even_gain(Even *e, const double *x, int channels) {
    double power = 0;
    for (int c = 0; c < channels; c++) {
        double y = through(&e->lows, &e->state[c][1], through(&e->head, &e->state[c][0], x[c]));
        power += COUNTS[c] * y * y;
    }
    e->now += (power - e->now) * e->p_now;
    e->quick += (power - e->quick) * (power > e->quick ? e->p_quick_up : e->p_quick_down);
    double now = loud(e->now);
    if (now < FLOOR) {
        // After some seconds of nothing, what comes next is something new.
        e->heard = fmax(e->heard - 0.4 / e->rate, 0);
    } else if (e->heard == 0) {
        e->lately = now;
        e->heard = 1 / e->rate;
    } else if (now > fmin(e->lately, AIM - 6) - 20) {
        // Further below than that is a pause, which says nothing of how loud the rest is. What is new counts at once, and the
        // longer it goes on the slower this moves: to 3 s. A bang does not count for more than 8 dB: the speech after it is
        // as quiet as the speech before.
        e->heard = fmin(e->heard + 1 / e->rate, 3);
        e->lately += (fmin(now, e->lately + 8) - e->lately) / (fmax(e->heard, 0.15) * e->rate);
    }
    double slow = e->heard > 0 ? within(AIM - e->lately, -MOST, MOST) : 0;
    double over = loud(e->quick) + slow - (AIM + BURST);
    double want = times(slow - (over > 0 ? over * 2 / 3 : 0));
    return e->gain += (want - e->gain) * e->p_gain;
}

// ---- the limiter

#define HIGHEST 0.891250938  // -1 dB of what the output can play, between the samples too
#define BETWEEN 12  // taps for each of the three points between two samples
#define LONGEST 2048  // samples ahead at most, a power of two

typedef struct {
    int ahead;
    double sound[MOST_CHANNELS][LONGEST], least[LONGEST], held[LONGEST];
    unsigned at, first, last, order[LONGEST];
    double state, sum, back, p_back;
    double points[3][BETWEEN], seen[MOST_CHANNELS][BETWEEN];
} Limit;

static void limit_begin(Limit *m, double rate) {
    memset(m, 0, sizeof *m);
    m->ahead = (int)within(rate * 0.005, 32, LONGEST - 64);
    m->state = 1;
    m->sum = m->ahead;
    for (int i = 0; i < LONGEST; i++) m->least[i] = m->held[i] = 1;
    m->p_back = pace(0.090, rate);
    for (int p = 0; p < 3; p++) {
        double all = 0;
        for (int t = 0; t < BETWEEN; t++) {
            double x = t - (BETWEEN / 2 - 1) - (p + 1) / 4.0, w = 0.5 + 0.5 * cos(M_PI * x / (BETWEEN / 2));
            all += m->points[p][t] = w * (fabs(x) < 1e-9 ? 1 : sin(M_PI * x) / (M_PI * x));
        }
        for (int t = 0; t < BETWEEN; t++) m->points[p][t] /= all;
    }
}

static double highest(Limit *m, int channel, double in) {
    double *seen = m->seen[channel], top = fabs(in);
    memmove(seen, seen + 1, (BETWEEN - 1) * sizeof *seen);
    seen[BETWEEN - 1] = in;
    for (int p = 0; p < 3; p++) {
        double y = 0;
        for (int t = 0; t < BETWEEN; t++) y += m->points[p][t] * seen[t];
        top = fmax(top, fabs(y));
    }
    return top;
}

// The sound comes out `ahead` + BETWEEN/2 samples late. What it is multiplied by is the mean, over `ahead` samples, of the
// least that any sample in the same stretch allows: so it goes down in a straight slope, and is there when the loud one is.
static void limit_run(Limit *m, double *x, int channels) {
    unsigned n = m->at++, mask = LONGEST - 1, late = m->ahead + BETWEEN / 2;
    double top = 0;
    for (int c = 0; c < channels; c++) top = fmax(top, highest(m, c, x[c]));
    m->least[n & mask] = top > HIGHEST ? HIGHEST / top : 1;
    // The least of the last `ahead` + BETWEEN, kept in order.
    while (m->last != m->first && m->least[m->order[(m->last - 1) & mask] & mask] >= m->least[n & mask]) m->last--;
    m->order[m->last++ & mask] = n;
    while (n - m->order[m->first & mask] >= (unsigned)m->ahead + BETWEEN) m->first++;
    double least = m->least[m->order[m->first & mask] & mask];
    m->state = least < m->state ? least : m->state + (least - m->state) * m->p_back;
    m->sum += m->state - m->held[(n - m->ahead) & mask];
    m->held[n & mask] = m->state;
    double gain = fmin(m->sum / m->ahead, 1);
    for (int c = 0; c < channels; c++) {
        m->sound[c][n & mask] = x[c];
        x[c] = m->sound[c][(n - late) & mask] * gain;
    }
}

// ---- all of it

typedef struct {
    int channels;
    const LADSPA_Data *in[MOST_CHANNELS], *fuller_on, *even_on;
    LADSPA_Data *out[MOST_CHANNELS], *latency;
    double rate, fuller_share, even_share, step;
    Fuller fuller;
    Even even;
    Limit limit;
} Finish;

static LADSPA_Handle make(const LADSPA_Descriptor *d, unsigned long rate) {
    Finish *f = calloc(1, sizeof *f);
    if (!f) return NULL;
    f->rate = rate;
    f->channels = (d->PortCount - CONTROLS) / 2;
    return f;
}

static void connect(LADSPA_Handle h, unsigned long port, LADSPA_Data *at) {
    Finish *f = h;
    unsigned long channels = f->channels;
    if (port < channels) f->in[port] = at;
    else if (port < 2 * channels) f->out[port - channels] = at;
    else switch (port - 2 * channels) {
        case FULLER: f->fuller_on = at; break;
        case EVEN: f->even_on = at; break;
        case LATENCY: f->latency = at; break;
    }
}

static int on(const LADSPA_Data *at) { return at && *at >= 0.5f; }

static void begin(LADSPA_Handle h) {
    Finish *f = h;
    fuller_begin(&f->fuller, f->rate);
    even_begin(&f->even, f->rate);
    limit_begin(&f->limit, f->rate);
    f->fuller_share = on(f->fuller_on);
    f->even_share = on(f->even_on);
    f->step = 1 / (0.05 * f->rate);
}

static double towards(double share, int to, double step) { return to ? fmin(share + step, 1) : fmax(share - step, 0); }

static void run(LADSPA_Handle h, unsigned long samples) {
    Finish *f = h;
    // What fades out ends in numbers so small that a processor takes a hundred times as long over each: those are 0 here.
    unsigned before = _mm_getcsr();
    _mm_setcsr(before | 0x8040);
    int fuller = on(f->fuller_on), even = on(f->even_on), channels = f->channels;
    for (unsigned long i = 0; i < samples; i++) {
        double x[MOST_CHANNELS];
        for (int c = 0; c < channels; c++) {
            x[c] = f->in[c] ? f->in[c][i] : 0;
            // Something that is no number would stay in the filters for good.
            if (!isfinite(x[c])) x[c] = 0;
        }
        f->fuller_share = towards(f->fuller_share, fuller, f->step);
        f->even_share = towards(f->even_share, even, f->step);
        if (f->fuller_share > 0) {
            double left = x[LEFT], right = x[RIGHT];
            fuller_run(&f->fuller, &left, &right);
            x[LEFT] += (left - x[LEFT]) * f->fuller_share;
            x[RIGHT] += (right - x[RIGHT]) * f->fuller_share;
        }
        if (f->even_share > 0) {
            double gain = 1 + (even_gain(&f->even, x, channels) - 1) * f->even_share;
            for (int c = 0; c < channels; c++) x[c] *= gain;
        }
        limit_run(&f->limit, x, channels);
        for (int c = 0; c < channels; c++) if (f->out[c]) f->out[c][i] = x[c];
    }
    if (f->latency) *f->latency = f->limit.ahead + BETWEEN / 2;
    _mm_setcsr(before);
}

#define IN LADSPA_PORT_INPUT | LADSPA_PORT_AUDIO
#define OUT LADSPA_PORT_OUTPUT | LADSPA_PORT_AUDIO
#define THE_CONTROLS LADSPA_PORT_INPUT | LADSPA_PORT_CONTROL, LADSPA_PORT_INPUT | LADSPA_PORT_CONTROL, LADSPA_PORT_OUTPUT | LADSPA_PORT_CONTROL
#define HINTS_AFTER(channels) { \
    [2 * (channels) + FULLER] = { LADSPA_HINT_TOGGLED | LADSPA_HINT_DEFAULT_0, 0, 1 }, \
    [2 * (channels) + EVEN] = { LADSPA_HINT_TOGGLED | LADSPA_HINT_DEFAULT_0, 0, 1 }, \
    [2 * (channels) + LATENCY] = { 0, 0, 0 }, \
}

static const LADSPA_PortDescriptor TWO[] = { IN, IN, OUT, OUT, THE_CONTROLS };
static const LADSPA_PortDescriptor EIGHT[] = { IN, IN, IN, IN, IN, IN, IN, IN, OUT, OUT, OUT, OUT, OUT, OUT, OUT, OUT, THE_CONTROLS };
static const char *const NAMES_OF_TWO[] = { "In Left", "In Right", "Out Left", "Out Right", "Fuller", "Even", "latency" };
// Named as PipeWire names the places.
static const char *const NAMES_OF_EIGHT[] = {
    "In FL", "In FR", "In FC", "In LFE", "In RL", "In RR", "In SL", "In SR",
    "Out FL", "Out FR", "Out FC", "Out LFE", "Out RL", "Out RR", "Out SL", "Out SR",
    "Fuller", "Even", "latency",
};
static const LADSPA_PortRangeHint HINTS_OF_TWO[] = HINTS_AFTER(2), HINTS_OF_EIGHT[] = HINTS_AFTER(8);

#define DESCRIBED(label, channels, kinds, names, hints) { \
    .UniqueID = 0, .Label = label, .Properties = LADSPA_PROPERTY_HARD_RT_CAPABLE, .Name = "Intentic OS: the end of the sound's way", \
    .Maker = "Intentic", .Copyright = "See the repository's LICENSE", .PortCount = 2 * (channels) + CONTROLS, \
    .PortDescriptors = kinds, .PortNames = names, .PortRangeHints = hints, \
    .instantiate = make, .connect_port = connect, .activate = begin, .run = run, .cleanup = free, \
}

static const LADSPA_Descriptor BOTH[] = {
    DESCRIBED("finish", 2, TWO, NAMES_OF_TWO, HINTS_OF_TWO),
    DESCRIBED("finish-around", 8, EIGHT, NAMES_OF_EIGHT, HINTS_OF_EIGHT),
};

const LADSPA_Descriptor *ladspa_descriptor(unsigned long index) { return index < 2 ? &BOTH[index] : NULL; }
