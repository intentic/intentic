//! Cisco's openh264 (BSD-2-Clause, built from source by openh264-sys2) as an [`EncoderKind`]: the software encoder a
//! build without x264 falls back to, so a Windows binary carries no GPL. Constrained Baseline, which every browser
//! decodes; screen-content mode; one reference frame, no B-frames, no lookahead, so a picture's access unit comes back
//! from the call that encoded it.
//!
//! Rate control is openh264's bitrate mode aiming at the controller's cap, with frame skipping off (castd's contract: a
//! picture always comes back). Scene-change IDRs are asked off too, but screen-content mode turns the detection back on
//! (openh264 says so and does it), and with no long-term references a scene change, a window switch, is an IDR. A rate change is
//! `ENCODER_OPTION_BITRATE`, which openh264 applies without resetting the encoder, so the stream carries on as P-frames.
//! openh264 ignores a new QP range after it opens (`WelsEncoderParamAdjust` copies no `iMinQp`), so `crf` sets nothing
//! for motion.
//!
//! Paint-over goes around the rate control ([`VideoEncoder::set_rate_still`]). Rate control moves a frame's QP at most
//! 2 or 3 steps from the last frame's (`LAST_FRAME_QP_RANGE_*` in openh264's rc.h), and screen-content mode skips a still
//! macroblock unless its QP falls 6 or more below the one it was last coded at, and always once that was 26 or below
//! (`MdInterSCDPskipProcess`), so the three passes after a keyframe at QP 36 sharpened it a few dB and stopped (measured 2026-12-05, 1600x900 desktops at 3
//! Mbit/s: 38.2 to 40.9 dB luma on a page of text, 45.4 to 47.6 on a dark wallpaper). A still pass is encoded with rate
//! control off (`ENCODER_OPTION_RC_MODE`, no IDR) at the QP that fits its budget, [`still_qp`]: one pass took the same
//! pictures to 47.9 and 52.4 dB at QP 20.

use crate::encoder::{Encoded, EncoderConfig, EncoderKind, VideoEncoder};
use crate::frame::Picture;
use openh264_sys2::{self as sys, API};
use std::ffi::{c_int, c_void};

/// The encoder kind the pipeline opens: `cast_core::openh264::OpenH264`.
pub struct OpenH264;

impl EncoderKind for OpenH264 {
    fn name(&self) -> &'static str {
        "openh264"
    }

    fn hardware(&self) -> bool {
        false
    }

    fn open(&self, cfg: &EncoderConfig) -> Result<Box<dyn VideoEncoder>, String> {
        Ok(Box::new(Encoder::new(cfg)?))
    }
}

/// The QP floor: lower spends bits a still picture has room for on sharper text.
const MIN_QP: c_int = 14;
/// The QP ceiling under a short cap: openh264 holds a frame here rather than skip it.
const MAX_QP: c_int = 46;

/// A picture that coded fewer macroblocks than this tells more about its headers than its content, so the reference
/// stays as it was.
const REFERENCE_MIN_MBS: usize = 64;
/// Bits a macroblock under which a still pass refined nothing: a picture of skipped blocks costs a few hundredths of a
/// bit each (14 bytes for 3,600), one that refined costs tens.
const REFINED_MIN_BITS_PER_MB: f64 = 1.0;
/// Screen-content mode codes a still macroblock again only while the QP it was last coded at is above this, and then
/// only at 6 or more below it (`MdInterSCDPskipProcess`: a block whose QP is "similar" is skipped, and a QP of 26 or
/// below always is). A block skipped keeps the QP it was coded at (`WelsMdUpdateBGDInfo`), so motion elsewhere leaves
/// it as it was.
const FROZEN_QP: f64 = 26.0;

/// The highest QP a still pass re-codes a picture last coded at `reference` with, None when none at or above `floor`
/// would ([`FROZEN_QP`]).
fn refining_qp(reference: Reference, floor: c_int) -> Option<c_int> {
    let qp = (reference.qp - 6.0).floor() as c_int;
    (reference.qp > FROZEN_QP && qp >= floor).then_some(qp)
}

/// What the last picture spent, which the next still pass sizes itself on.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Reference {
    qp: f64,
    /// log2 of the bits it spent per macroblock it coded.
    bits_per_mb: f64,
}

/// Before any picture: about what a keyframe of a dense desktop at QP 36 spends (25 to 32 bits a macroblock, measured).
const FIRST_REFERENCE: Reference = Reference {
    qp: 36.0,
    bits_per_mb: 5.0,
};

/// How the next pictures are encoded.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Mode {
    /// openh264's own rate control at the cap.
    Rate,
    /// Rate control off, each picture at the QP [`still_qp`] picks for what is left of `budget_bits`, never below
    /// `floor`. `run_bits` is the budget the run was given, `refined` true once a picture of the run refined.
    Still {
        floor: c_int,
        budget_bits: f64,
        run_bits: f64,
        refined: bool,
    },
}

/// How much smaller a still pass came out than [`still_qp`]'s textbook estimate, at the least: 1.5 to 1.9 times on three
/// 1600x900 desktops (QP 16 to 22 against a QP-36 keyframe), six times on a synthetic page of text. A pass sizes itself
/// on its budget times this; a block it codes at QP 26 or below stays so ([`FROZEN_QP`]), so a QP chosen too high is
/// the picture's for good.
const STILL_ESTIMATE_MARGIN: f64 = 1.5;
/// The most runs' budgets one still pass may spend, what runs that found theirs short carried over included. On a
/// 1 Mbit/s track a burst's budget (three VBV buffers at the paint-over's cap, a quarter second of the rate) left a
/// 720p page of text at the keyframe's 37.8 dB, short of the 6 QP down screen-content mode re-codes a block at; two
/// reach it. A pass is then up to half a second of the rate, once the screen has been still a second (video.rs,
/// `TOP_OFF_EVERY`).
const CARRY_RUNS: f64 = 2.0;

/// The QP of a still pass over `mbs` macroblocks that fits `budget_bits`, from what `reference` spent: bits double
/// every 6 QP down, the textbook rule, which errs high here ([`STILL_ESTIMATE_MARGIN`]). None when that QP would not
/// re-code the picture ([`refining_qp`]): the pass would refine nothing, and goes at the reference's QP, which skips
/// every block.
fn still_qp(reference: Reference, mbs: usize, budget_bits: f64, floor: c_int) -> Option<c_int> {
    let refines = refining_qp(reference, floor)?;
    let per_mb = (budget_bits * STILL_ESTIMATE_MARGIN / mbs.max(1) as f64)
        .max(1.0)
        .log2();
    let fits = reference.qp - 6.0 * (per_mb - reference.bits_per_mb);
    let qp = (fits.ceil() as c_int).clamp(floor, MAX_QP);
    if qp > refines {
        return None;
    }
    // A pass at FROZEN_QP or below is its blocks' last, so one that would land there short of the floor stops above it
    // when it can: the next pass sizes the rest on what that refinement cost, far less than the estimate.
    let staged = FROZEN_QP as c_int + 1;
    Some(if qp > floor && qp < staged && refines >= staged {
        staged
    } else {
        qp
    })
}

pub struct Encoder {
    api: sys::source::APILoader,
    enc: *mut sys::ISVCEncoder,
    width: c_int,
    height: c_int,
    bitrate: u32,
    info: Box<sys::SFrameBSInfo>,
    headers: Vec<u8>,
    mode: Mode,
    /// The QP rate control is off at, None while it is on.
    fixed_qp: Option<c_int>,
    reference: Reference,
    /// Whether another still run would sharpen what the last pass left ([`VideoEncoder::sharper`]).
    sharper: bool,
    /// What a still run that found its budget short of any refining QP left unspent, for the next run to add to its
    /// own (at most as much again): a slow link's budget alone may never reach one ([`CARRY_RUNS`]).
    carry_bits: f64,
}

// One thread (the stripe's encode worker) uses the encoder at a time.
unsafe impl Send for Encoder {}

/// Calls one of the encoder's vtable entries, which openh264 always fills.
macro_rules! vcall {
    ($enc:expr, $f:ident ( $($arg:expr),* )) => {{
        // SAFETY: `enc` is the non-null encoder WelsCreateSVCEncoder made (`new` refuses a null one), owned by the
        // `Encoder` and destroyed only in its Drop; its vtable is openh264's own.
        let f = unsafe { (**$enc).$f }.ok_or(concat!("openh264 has no ", stringify!($f)))?;
        unsafe { f($enc, $($arg),*) }
    }};
}

fn check(r: c_int, what: &str) -> Result<(), String> {
    if r == 0 {
        Ok(())
    } else {
        Err(format!("openh264 {what} failed ({r})"))
    }
}

impl Encoder {
    pub fn new(cfg: &EncoderConfig) -> Result<Encoder, String> {
        let api = sys::source::APILoader;
        let mut enc: *mut sys::ISVCEncoder = std::ptr::null_mut();
        // SAFETY: openh264 writes a new encoder into `enc`, or leaves it null.
        check(
            unsafe { api.WelsCreateSVCEncoder(&mut enc) },
            "WelsCreateSVCEncoder",
        )?;
        if enc.is_null() {
            return Err("openh264 made no encoder".into());
        }
        // From here on a failure must destroy the encoder: build the struct first, so Drop does.
        let mut me = Encoder {
            api,
            enc,
            width: cfg.width as c_int,
            height: cfg.height as c_int,
            bitrate: cfg.max_kbps.max(100) * 1000,
            info: Box::default(),
            headers: Vec::new(),
            mode: Mode::Rate,
            fixed_qp: None,
            reference: FIRST_REFERENCE,
            sharper: false,
            carry_bits: 0.0,
        };
        me.initialize(cfg)?;
        Ok(me)
    }

    fn initialize(&mut self, cfg: &EncoderConfig) -> Result<(), String> {
        let enc = self.enc;
        // Errors only: openh264's warnings (no frame skipping, no scene-change IDRs) are what castd asks for.
        let mut level: c_int = sys::WELS_LOG_ERROR as c_int;
        check(
            vcall!(
                enc,
                SetOption(
                    sys::ENCODER_OPTION_TRACE_LEVEL,
                    (&mut level as *mut c_int).cast::<c_void>()
                )
            ),
            "SetOption(TRACE_LEVEL)",
        )?;
        let mut p = sys::SEncParamExt::default();
        check(vcall!(enc, GetDefaultParams(&mut p)), "GetDefaultParams")?;
        let fps = cfg.fps.max(1) as f32;
        let threads = cfg.threads.clamp(1, 8) as c_int;
        p.iUsageType = sys::SCREEN_CONTENT_REAL_TIME;
        p.iPicWidth = self.width;
        p.iPicHeight = self.height;
        p.iRCMode = sys::RC_BITRATE_MODE;
        p.iTargetBitrate = self.bitrate as c_int;
        p.iMaxBitrate = self.bitrate as c_int;
        p.fMaxFrameRate = fps;
        p.iTemporalLayerNum = 1;
        p.iSpatialLayerNum = 1;
        p.iComplexityMode = sys::LOW_COMPLEXITY;
        p.uiIntraPeriod = 0;
        p.iNumRefFrame = 1;
        p.eSpsPpsIdStrategy = sys::CONSTANT_ID;
        p.bEnableFrameSkip = false;
        p.bEnableSceneChangeDetect = false;
        // Neither is supported for screen content: openh264 turns them off itself, and says so.
        p.bEnableBackgroundDetection = false;
        p.bEnableAdaptiveQuant = false;
        p.bEnableDenoise = false;
        p.bEnableLongTermReference = false;
        p.iLoopFilterDisableIdc = 0;
        p.iMinQp = MIN_QP;
        p.iMaxQp = MAX_QP;
        p.iMultipleThreadIdc = threads as u16;
        let layer = &mut p.sSpatialLayers[0];
        layer.iVideoWidth = self.width;
        layer.iVideoHeight = self.height;
        layer.fFrameRate = fps;
        layer.iSpatialBitrate = self.bitrate as c_int;
        layer.iMaxSpatialBitrate = self.bitrate as c_int;
        layer.uiProfileIdc = sys::PRO_BASELINE;
        if threads > 1 {
            layer.sSliceArgument.uiSliceMode = sys::SM_FIXEDSLCNUM_SLICE;
            layer.sSliceArgument.uiSliceNum = threads as u32;
        } else {
            layer.sSliceArgument.uiSliceMode = sys::SM_SINGLE_SLICE;
            layer.sSliceArgument.uiSliceNum = 1;
        }
        // What castd's other encoders say (x264.rs, nvenc.rs): sRGB content in BT.601 limited range, as convert.rs makes it.
        layer.bVideoSignalTypePresent = true;
        layer.uiVideoFormat = 5;
        layer.bFullRange = false;
        layer.bColorDescriptionPresent = true;
        layer.uiColorPrimaries = 1;
        layer.uiTransferCharacteristics = 13;
        layer.uiColorMatrix = 6;
        check(vcall!(enc, InitializeExt(&p)), "InitializeExt")?;
        let mut format: c_int = sys::videoFormatI420 as c_int;
        check(
            vcall!(
                enc,
                SetOption(
                    sys::ENCODER_OPTION_DATAFORMAT,
                    (&mut format as *mut c_int).cast::<c_void>()
                )
            ),
            "SetOption(DATAFORMAT)",
        )?;
        check(
            vcall!(enc, EncodeParameterSets(&mut *self.info)),
            "EncodeParameterSets",
        )?;
        let mut headers = Vec::new();
        collect(&self.info, &mut headers);
        self.headers = headers;
        Ok(())
    }

    /// Rate control off with every picture at `qp`, or back on (None). Neither starts an IDR: the QP is the layer's
    /// `iDLayerQp`, which `WelsEncoderParamAdjust` takes without a reset, and the mode only swaps the rate control's
    /// functions.
    fn set_fixed_qp(&mut self, qp: Option<c_int>) -> Result<(), String> {
        if qp == self.fixed_qp {
            return Ok(());
        }
        let enc = self.enc;
        if let Some(qp) = qp {
            let mut p = sys::SEncParamExt::default();
            check(
                vcall!(
                    enc,
                    GetOption(
                        sys::ENCODER_OPTION_SVC_ENCODE_PARAM_EXT,
                        (&mut p as *mut sys::SEncParamExt).cast::<c_void>()
                    )
                ),
                "GetOption(SVC_ENCODE_PARAM_EXT)",
            )?;
            p.sSpatialLayers[0].iDLayerQp = qp;
            check(
                vcall!(
                    enc,
                    SetOption(
                        sys::ENCODER_OPTION_SVC_ENCODE_PARAM_EXT,
                        (&mut p as *mut sys::SEncParamExt).cast::<c_void>()
                    )
                ),
                "SetOption(SVC_ENCODE_PARAM_EXT)",
            )?;
        }
        if qp.is_none() || self.fixed_qp.is_none() {
            let mut mode: c_int = if qp.is_some() {
                sys::RC_OFF_MODE
            } else {
                sys::RC_BITRATE_MODE
            };
            check(
                vcall!(
                    enc,
                    SetOption(
                        sys::ENCODER_OPTION_RC_MODE,
                        (&mut mode as *mut c_int).cast::<c_void>()
                    )
                ),
                "SetOption(RC_MODE)",
            )?;
        }
        self.fixed_qp = qp;
        Ok(())
    }

    /// The average QP of the picture encoded last, as rate control set it.
    fn last_qp(&mut self) -> Result<f64, String> {
        let enc = self.enc;
        let mut stats = sys::SEncoderStatistics::default();
        check(
            vcall!(
                enc,
                GetOption(
                    sys::ENCODER_OPTION_GET_STATISTICS,
                    (&mut stats as *mut sys::SEncoderStatistics).cast::<c_void>()
                )
            ),
            "GetOption(GET_STATISTICS)",
        )?;
        Ok(f64::from(stats.uiAverageFrameQP))
    }

    fn set_bitrate(&mut self, bps: u32) -> Result<(), String> {
        if bps == self.bitrate {
            return Ok(());
        }
        let enc = self.enc;
        let info = |option, layer, bitrate: u32| -> Result<(), String> {
            let mut b = sys::SBitrateInfo {
                iLayer: layer,
                iBitrate: bitrate as c_int,
            };
            check(
                vcall!(
                    enc,
                    SetOption(option, (&mut b as *mut sys::SBitrateInfo).cast::<c_void>())
                ),
                "SetOption(BITRATE)",
            )
        };
        // The layer's own maximum is what the target is checked against (the all-layers maximum is not), and the target
        // may never pass it: raise the maximum first, lower it last.
        let max = |bitrate| {
            info(
                sys::ENCODER_OPTION_MAX_BITRATE,
                sys::SPATIAL_LAYER_0,
                bitrate,
            )?;
            info(
                sys::ENCODER_OPTION_MAX_BITRATE,
                sys::SPATIAL_LAYER_ALL,
                bitrate,
            )
        };
        if bps > self.bitrate {
            max(bps)?;
            info(sys::ENCODER_OPTION_BITRATE, sys::SPATIAL_LAYER_ALL, bps)?;
        } else {
            info(sys::ENCODER_OPTION_BITRATE, sys::SPATIAL_LAYER_ALL, bps)?;
            max(bps)?;
        }
        self.bitrate = bps;
        Ok(())
    }
}

/// Appends every NAL unit of an encoded frame (Annex B, as openh264 writes them) to `out`.
fn collect(info: &sys::SFrameBSInfo, out: &mut Vec<u8>) {
    for layer in &info.sLayerInfo[..info.iLayerNum.clamp(0, 128) as usize] {
        if layer.pBsBuf.is_null() || layer.pNalLengthInByte.is_null() {
            continue;
        }
        // SAFETY: openh264 says the layer holds iNalCount NAL units back to back in pBsBuf, their lengths in
        // pNalLengthInByte, valid until the next call on the encoder.
        let lens = unsafe {
            std::slice::from_raw_parts(layer.pNalLengthInByte, layer.iNalCount.max(0) as usize)
        };
        let size: usize = lens.iter().map(|&n| n.max(0) as usize).sum();
        // SAFETY: as above: pBsBuf is non-null and holds the layer's NAL units, `size` bytes back to back.
        out.extend_from_slice(unsafe { std::slice::from_raw_parts(layer.pBsBuf, size) });
    }
}

impl VideoEncoder for Encoder {
    fn name(&self) -> &'static str {
        "openh264"
    }

    fn threaded(&self) -> bool {
        false
    }

    fn set_rate(&mut self, _crf: f32, max_kbps: u32) {
        self.mode = Mode::Rate;
        if let Err(e) = self.set_bitrate(max_kbps.max(100) * 1000) {
            log::warn!("{e}");
        }
    }

    /// The run's budget is the pipeline's: the VBV buffers x264's passes get at the same cap. openh264 spends most of
    /// it on the first pass, since a block it refined is skipped by the next pass unless that pass is 6 QP lower again.
    fn set_rate_still(&mut self, crf: f32, max_kbps: u32, budget_kbit: u32) {
        // The cap goes to rate control as well, so the motion after the still pictures starts from it.
        self.set_rate(crf, max_kbps);
        let run_bits = f64::from(budget_kbit.max(1)) * 1000.0;
        let carry = std::mem::take(&mut self.carry_bits).min(run_bits * (CARRY_RUNS - 1.0));
        self.mode = Mode::Still {
            floor: (crf.round() as c_int).clamp(MIN_QP, MAX_QP),
            budget_bits: run_bits + carry,
            run_bits,
            refined: false,
        };
    }

    fn sharper(&self) -> bool {
        self.sharper
    }

    fn set_rate_buf(&mut self, crf: f32, max_kbps: u32, _buf_kbit: u32) {
        // No VBV to widen: openh264's bitrate mode already lets one frame overshoot and pays it back after.
        self.set_rate(crf, max_kbps);
    }

    fn set_rate_key(&mut self, crf: f32, max_kbps: u32, most_kbit: u32) {
        // openh264 has no VBV, and its IDR's size is not its target's: it clamps an IDR's QP to a range it picks from
        // bits per pixel (QP 24 to 36 at 2.6 Mbit/s for 720p at 60 Hz), and dense text at QP 36 is some 130 kB. A
        // bitrate whose second is the most a keyframe may be gives the lowest bits per pixel, the range topping out at
        // QP 40, and the smallest IDR openh264 makes; the next picture's `set_rate` brings the bitrate back.
        self.set_rate(crf, max_kbps.min(most_kbit));
    }

    fn encode(
        &mut self,
        p: &Picture,
        ts_ms: i64,
        force_idr: bool,
        _qp: Option<i32>,
        mb_info: Option<&mut [u8]>,
        out: &mut Vec<u8>,
    ) -> Result<Encoded, String> {
        let planes = p.i420()?;
        let (w, h) = (self.width as usize, self.height as usize);
        let fits = planes.y.len() >= planes.stride_y * (h - 1) + w
            && planes.u.len() >= planes.stride_uv * (h / 2 - 1) + w / 2
            && planes.v.len() >= planes.stride_uv * (h / 2 - 1) + w / 2;
        if !fits {
            return Err("openh264: the picture is smaller than the encoder".into());
        }
        // openh264 analyses every block itself; the map only says how many this picture codes.
        let mbs = (w.div_ceil(16) * h.div_ceil(16)).max(1);
        let coded = mb_info.map_or(mbs, |m| m.iter().filter(|&&c| c == 0).count());
        let still = match self.mode {
            Mode::Still {
                floor, budget_bits, ..
            } if !force_idr => Some(still_qp(self.reference, coded, budget_bits, floor)),
            _ => None,
        };
        // A pass that would refine nothing goes at the reference's QP, whose blocks it skips.
        let fixed = still.map(|q| q.unwrap_or(self.reference.qp.round() as c_int));
        self.set_fixed_qp(fixed)?;
        let enc = self.enc;
        if force_idr {
            check(vcall!(enc, ForceIntraFrame(true)), "ForceIntraFrame")?;
        }
        let start = out.len();
        let src = sys::SSourcePicture {
            iColorFormat: sys::videoFormatI420 as c_int,
            iStride: [
                planes.stride_y as c_int,
                planes.stride_uv as c_int,
                planes.stride_uv as c_int,
                0,
            ],
            // openh264 only reads the source picture.
            pData: [
                planes.y.as_ptr().cast_mut(),
                planes.u.as_ptr().cast_mut(),
                planes.v.as_ptr().cast_mut(),
                std::ptr::null_mut(),
            ],
            iPicWidth: self.width,
            iPicHeight: self.height,
            uiTimeStamp: ts_ms.max(0),
            bPsnrY: false,
            bPsnrU: false,
            bPsnrV: false,
        };
        check(
            vcall!(enc, EncodeFrame(&src, &mut *self.info)),
            "EncodeFrame",
        )?;
        collect(&self.info, out);
        let keyframe = self.info.eFrameType == sys::videoFrameTypeIDR;
        // The next still pass sizes itself on this picture: a keyframe, motion that coded enough blocks to say what they
        // cost, or a still pass that refined (one that skipped everything says nothing).
        let coded = if keyframe { mbs } else { coded };
        let bits = ((out.len() - start) * 8) as f64;
        let refined =
            still.flatten().is_some() && bits >= REFINED_MIN_BITS_PER_MB * coded.max(1) as f64;
        let informs = match still {
            Some(_) => refined,
            None => keyframe || coded >= REFERENCE_MIN_MBS,
        };
        let mut run = None;
        if let (
            Some(_),
            Mode::Still {
                budget_bits,
                run_bits,
                refined: run_refined,
                floor,
            },
        ) = (still, &mut self.mode)
        {
            *budget_bits -= bits;
            *run_refined |= refined;
            run = Some((*floor, *run_refined, *budget_bits, *run_bits));
        }
        if informs && still.is_none() {
            // The picture moved on from what the carry was saved for.
            self.carry_bits = 0.0;
        }
        if informs {
            let qp = match fixed {
                Some(q) => f64::from(q),
                None => self.last_qp()?,
            };
            self.reference = Reference {
                qp,
                bits_per_mb: (bits / coded.max(1) as f64).max(1.0).log2(),
            };
        }
        // More to do while a pass could still re-code the picture, and either the run refined, or found its budget
        // short and what it leaves unspent makes the next one's long enough. A run whose passes coded at a refining QP
        // and refined nothing had its blocks all skipped, which the next one's would be too.
        if let Some((floor, run_refined, left, run_bits)) = run {
            let room = refining_qp(self.reference, floor).is_some();
            let short = room && matches!(still, Some(None)) && !run_refined;
            self.carry_bits = if short { left.max(0.0) } else { 0.0 };
            let next = run_bits + self.carry_bits.min(run_bits * (CARRY_RUNS - 1.0));
            self.sharper = room
                && (run_refined
                    || (short && still_qp(self.reference, coded, next, floor).is_some()));
        }
        Ok(Encoded {
            keyframe,
            // openh264's rate control is its own: video.rs's MotionQuality (a model of x264's) stays out of it.
            qp: None,
            crf_avg: 0.0,
        })
    }

    fn headers(&mut self) -> Vec<u8> {
        self.headers.clone()
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        let enc = self.enc;
        // SAFETY: the encoder this struct made, uninitialised and destroyed once.
        unsafe {
            if let Some(f) = (**enc).Uninitialize {
                f(enc);
            }
            self.api.WelsDestroySVCEncoder(enc);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openh264_passes_the_self_test() {
        crate::encoder::self_test(&OpenH264).unwrap();
    }

    #[test]
    fn the_bitrate_moves_up_past_where_it_opened_and_back_down() {
        let mut e = Encoder::new(&EncoderConfig {
            width: 320,
            height: 240,
            fps: 60,
            preset: String::new(),
            threads: 1,
            crf: 24.0,
            max_kbps: 30_000,
        })
        .unwrap();
        // What the controller asks for in a burst (a keyframe's room), then a short link.
        for kbps in [32_000, 64_000, 8_000, 30_000, 500] {
            e.set_bitrate(kbps * 1000)
                .unwrap_or_else(|err| panic!("{kbps} kbit/s: {err}"));
        }
    }

    /// One IDR of a 720p page of text-like strokes, after `prepare` sets the encoder's rate; its size in bytes.
    fn idr_bytes(prepare: impl FnOnce(&mut Encoder)) -> usize {
        let (w, h) = (1280usize, 720usize);
        let mut e = Encoder::new(&EncoderConfig {
            width: w as u32,
            height: h as u32,
            fps: 60,
            preset: String::new(),
            threads: 1,
            crf: 24.0,
            max_kbps: 2600,
        })
        .unwrap();
        prepare(&mut e);
        let mut seed: u32 = 0x9e37_79b9;
        let y: Vec<u8> = (0..w * h)
            .map(|i| {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                // Dark strokes on white in lines of 11 rows every 20, as text is.
                if (i / w) % 20 < 11 && seed.is_multiple_of(3) {
                    40
                } else {
                    235
                }
            })
            .collect();
        let (u, v) = (vec![128u8; w * h / 4], vec![128u8; w * h / 4]);
        let picture = Picture::I420(crate::encoder::Planes {
            y: &y,
            u: &u,
            v: &v,
            stride_y: w,
            stride_uv: w / 2,
        });
        let mut out = Vec::new();
        let encoded = e.encode(&picture, 0, true, None, None, &mut out).unwrap();
        assert!(encoded.keyframe);
        out.len()
    }

    #[test]
    fn a_keyframe_held_to_a_slow_links_budget_comes_out_smaller() {
        // What a channel's keyframe gets (four times the cap), and what a track's at 2.7 Mbit/s gets (200 ms of it).
        let boosted = idr_bytes(|e| e.set_rate_buf(24.0, 4 * 2600, 4 * 2600 / 60 * 8));
        let held = idr_bytes(|e| e.set_rate_key(24.0, 2600, 540));
        assert!(
            held * 10 < boosted * 8,
            "held to the budget {held} bytes, boosted {boosted} bytes"
        );
    }

    #[test]
    fn the_parameter_sets_are_there_before_the_first_picture() {
        let mut e = Encoder::new(&EncoderConfig {
            width: 640,
            height: 360,
            fps: 60,
            preset: String::new(),
            threads: 2,
            crf: 24.0,
            max_kbps: 8000,
        })
        .unwrap();
        let codec = crate::encoder::codec_string(&e.headers()).unwrap();
        assert!(codec.starts_with("avc1.42"), "{codec}");
    }

    #[test]
    fn a_still_pass_takes_the_qp_its_budget_affords() {
        let keyframe = Reference {
            qp: 36.0,
            bits_per_mb: 25f64.log2(),
        };
        // 1600x900 at 3 Mbit/s: QP 20 for 637 kbit (the light page measured 43 kB at QP 23), which would be the blocks'
        // last, so the pass stops at 27 and the next takes it from there.
        assert_eq!(still_qp(keyframe, 5700, 637_500.0, 16), Some(27));
        let staged = Reference {
            qp: 27.0,
            bits_per_mb: 25f64.log2(),
        };
        assert_eq!(still_qp(staged, 5700, 250_000.0, 16), Some(19));
        // A fast link reaches the floor; a short one still gets the least QP that refines (6 under the keyframe's).
        assert_eq!(still_qp(keyframe, 5700, 5_000_000.0, 16), Some(16));
        assert_eq!(still_qp(keyframe, 5700, 212_500.0, 16), Some(30));
        // Far too short a budget, or a picture already within 6 of the floor: nothing it could refine.
        assert_eq!(still_qp(keyframe, 5700, 20_000.0, 16), None);
        let sharp = Reference {
            qp: 20.0,
            bits_per_mb: 7.0,
        };
        assert_eq!(still_qp(sharp, 5700, 5_000_000.0, 16), None);
    }

    /// openh264's own decoder, for what a viewer would show.
    struct Decoder(*mut sys::ISVCDecoder);

    impl Decoder {
        fn new() -> Decoder {
            let mut dec: *mut sys::ISVCDecoder = std::ptr::null_mut();
            // SAFETY: openh264 writes a new decoder into `dec`, initialised below and destroyed in Drop.
            unsafe {
                assert_eq!(sys::source::APILoader.WelsCreateDecoder(&mut dec), 0);
                let param = sys::SDecodingParam {
                    eEcActiveIdc: sys::ERROR_CON_DISABLE,
                    sVideoProperty: sys::SVideoProperty {
                        size: std::mem::size_of::<sys::SVideoProperty>() as u32,
                        eVideoBsType: sys::VIDEO_BITSTREAM_AVC,
                    },
                    ..Default::default()
                };
                assert_eq!((**dec).Initialize.unwrap()(dec, &param), 0);
            }
            Decoder(dec)
        }

        /// The luma plane of the picture `au` decodes to, `w` x `h`.
        fn luma(&mut self, au: &[u8], w: usize, h: usize) -> Vec<u8> {
            let mut dst = [std::ptr::null_mut(); 3];
            let mut info = sys::SBufferInfo::default();
            // SAFETY: the decoder Decoder::new made; `au` is read only; on success `dst[0]` holds the picture's luma rows
            // at the stride the buffer info says, valid until the next call.
            unsafe {
                let state = (**self.0).DecodeFrameNoDelay.unwrap()(
                    self.0,
                    au.as_ptr(),
                    au.len() as c_int,
                    dst.as_mut_ptr(),
                    &mut info,
                );
                assert_eq!(state, 0, "decoding failed");
                assert_eq!(info.iBufferStatus, 1, "no picture came out");
                let stride = info.UsrData.sSystemBuffer.iStride[0] as usize;
                (0..h)
                    .flat_map(|y| std::slice::from_raw_parts(dst[0].add(y * stride), w).to_vec())
                    .collect()
            }
        }
    }

    impl Drop for Decoder {
        fn drop(&mut self) {
            // SAFETY: the decoder this struct made, uninitialised and destroyed once.
            unsafe {
                (**self.0).Uninitialize.unwrap()(self.0);
                sys::source::APILoader.WelsDestroyDecoder(self.0);
            }
        }
    }

    fn psnr(a: &[u8], b: &[u8]) -> f64 {
        let mse = a
            .iter()
            .zip(b)
            .map(|(&x, &y)| (f64::from(x) - f64::from(y)).powi(2))
            .sum::<f64>()
            / a.len() as f64;
        10.0 * (255.0 * 255.0 / mse.max(1e-9)).log10()
    }

    #[test]
    fn a_still_picture_painted_over_comes_out_sharp_within_its_budget() {
        // A 3 Mbit/s track: one burst takes the picture as far as screen-content mode lets anything go. Rate control's
        // three passes took such pictures up 1 to 3 dB; the still passes 5 to 9 (2026-12-05).
        let (keyframe, burst, top_offs, last) = paint_over(2550, 600);
        assert!(
            burst >= keyframe + 5.0,
            "keyframe {keyframe:.1} dB, after the burst {burst:.1} dB"
        );
        assert_eq!((top_offs, last), (0, burst));
        // A 1 Mbit/s track: the burst's budget falls short, and top-offs carry on from it.
        let (keyframe, burst, top_offs, last) = paint_over(850, 200);
        assert!(
            top_offs >= 1,
            "keyframe {keyframe:.1} dB, burst {burst:.1} dB, then no top-off"
        );
        assert!(
            last >= keyframe + 5.0,
            "keyframe {keyframe:.1} dB, after the top-offs {last:.1} dB"
        );
    }

    /// A track at `target` kbit/s as video.rs drives it: a keyframe held to `key_kbit` (200 ms of the link), a burst of
    /// three still passes, then top-offs for as long as the encoder says they sharpen. The luma PSNR of the keyframe,
    /// after the burst and after the top-offs, and how many there were.
    fn paint_over(target: u32, key_kbit: u32) -> (f64, f64, u32, f64) {
        let (w, h) = (1280usize, 720usize);
        let (share, still_cap) = (2 * target, 4 * target);
        let mut e = Encoder::new(&EncoderConfig {
            width: w as u32,
            height: h as u32,
            fps: 60,
            preset: String::new(),
            threads: 1,
            crf: 24.0,
            max_kbps: 30_000,
        })
        .unwrap();
        // A dark gradient wallpaper with a block of text on it in a seven-segment hand (a few strokes a glyph, repeating
        // as letters do): about what a real desktop costs (25 to 31 bits a macroblock at QP 34 to 36; noise would cost
        // ten times that, and the budget would rightly refine none of it).
        let glyph = |line: usize, slot: usize| -> u8 {
            let k = (line * 131 + slot * 31 + (slot * slot) % 7) % 23;
            if k < 3 { 0 } else { (k * 37) as u8 | 1 }
        };
        let y: Vec<u8> = (0..w * h)
            .map(|i| {
                let (row, col) = (i / w, i % w);
                if !(40..40 + 12 * 20).contains(&row) || !(60..60 + 60 * 9).contains(&col) {
                    return (24 + col * 24 / w + row * 16 / h) as u8;
                }
                let (row, col) = (row - 40, col - 60);
                let (line, gy) = (row / 20, row % 20);
                let (slot, gx) = (col / 9, col % 9);
                if gy >= 13 || gx >= 7 {
                    return 235;
                }
                let segs = glyph(line, slot);
                let on = (segs & 1 != 0 && gy < 2)
                    || (segs & 2 != 0 && (5..7).contains(&gy))
                    || (segs & 4 != 0 && gy >= 11)
                    || (segs & 8 != 0 && gx < 2)
                    || (segs & 16 != 0 && gx >= 5)
                    || (segs & 32 != 0 && (3..5).contains(&gx))
                    || (segs & 64 != 0 && gx == gy / 2);
                if on { 40 } else { 235 }
            })
            .collect();
        let (u, v) = (vec![128u8; w * h / 4], vec![128u8; w * h / 4]);
        let picture = Picture::I420(crate::encoder::Planes {
            y: &y,
            u: &u,
            v: &v,
            stride_y: w,
            stride_uv: w / 2,
        });
        let mut dec = Decoder::new();
        let mut encode = |e: &mut Encoder, idr: bool| {
            let mut info = vec![0u8; w.div_ceil(16) * h.div_ceil(16)];
            let mut out = Vec::new();
            let r = e
                .encode(&picture, 0, idr, None, Some(&mut info), &mut out)
                .unwrap();
            (r.keyframe, out.len(), psnr(&dec.luma(&out, w, h), &y))
        };
        e.set_rate_key(24.0, share, key_kbit);
        let (key, _, keyframe_db) = encode(&mut e, true);
        assert!(key);
        // Three passes, a VBV buffer at the cap each (video.rs).
        let budget_kbit = crate::encoder::vbv_buffer_kbit(still_cap, 60) * 3;
        e.set_rate_still(16.0, still_cap, budget_kbit);
        let mut spent = 0;
        let mut db = keyframe_db;
        for pass in 0..3 {
            let (key, bytes, pass_db) = encode(&mut e, false);
            assert!(!key, "still pass {pass} came out as a keyframe");
            spent += bytes;
            db = pass_db;
        }
        let budget = f64::from(budget_kbit) * 1000.0 / 8.0;
        assert!(
            (spent as f64) < budget * STILL_ESTIMATE_MARGIN,
            "spent {spent} bytes of {budget:.0}"
        );
        let burst_db = db;
        // Top-offs, while the encoder says another run would sharpen: a run that found its budget short saves it for
        // the next, which sharpens, and they come to an end.
        let (mut runs, mut saving) = (0, false);
        while e.sharper() {
            runs += 1;
            assert!(runs <= 6, "still sharper after {runs} top-offs");
            e.set_rate_still(16.0, still_cap, budget_kbit);
            let before = db;
            spent = 0;
            for _ in 0..3 {
                let (_, bytes, pass_db) = encode(&mut e, false);
                spent += bytes;
                db = pass_db;
            }
            let most = budget * CARRY_RUNS * STILL_ESTIMATE_MARGIN;
            assert!(
                (spent as f64) < most,
                "top-off {runs} spent {spent} bytes, at most {most:.0}"
            );
            if db < before + 0.5 {
                assert!(
                    !saving && spent < 1000,
                    "top-off {runs}: {before:.1} dB to {db:.1} dB for {spent} bytes"
                );
                saving = true;
            } else {
                saving = false;
            }
        }
        assert!(
            !saving,
            "the last top-off saved for a next one that never came"
        );
        // A run once nothing more can be sharpened sends next to nothing.
        e.set_rate_still(16.0, still_cap, budget_kbit);
        let (_, bytes, _) = encode(&mut e, false);
        assert!(
            bytes < 200 && !e.sharper(),
            "{bytes} bytes for a run with nothing left to sharpen"
        );
        // Back to rate control: nothing changed, nothing to send, and no keyframe.
        e.set_rate(24.0, share);
        let (key, bytes, _) = encode(&mut e, false);
        assert!(!key && bytes < 200, "{bytes} bytes after the still passes");
        eprintln!(
            "{target} kbit/s: keyframe {keyframe_db:.1} dB, burst {burst_db:.1} dB, {runs} top-offs {db:.1} dB"
        );
        (keyframe_db, burst_db, runs, db)
    }
}
