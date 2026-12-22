//! The one thing every encoder's sequence parameter set must say, whatever library wrote it: nothing is reordered.
//!
//! castd's encoders never reorder, but only a `bitstream_restriction` in the SPS's VUI tells a decoder so. Without one a
//! decoder that follows the standard assumes the worst its level allows and keeps that many decoded pictures back before
//! it shows the first: Chromium's hardware decoders (D3D11, VA-API, VideoToolbox) hold a full picture buffer
//! (`H264Decoder::UpdateMaxNumReorderFrames`), and on a screen that then stands still the last pictures never come out.
//! WebRTC writes the restriction into every SPS it sends or receives for this reason (its `SpsVuiRewriter`), so a peer's
//! track was never held back; WebCodecs decodes what the socket brings as it is. x264, openh264, the VA-API encoder and
//! Intel's Media Foundation encoder write it themselves and NVENC does not (cast-win's `encbench` prints it as
//! `reorderDeclared`); another vendor's does as it chose. So the pipeline puts every keyframe through [`unreordered`],
//! which leaves what already says so as it was.

use crate::mp4::nals;

/// Bits, most significant first.
#[derive(Default)]
pub struct Bits {
    bytes: Vec<u8>,
    bit: u32,
}

impl Bits {
    pub fn u(&mut self, n: u32, v: u32) {
        for i in (0..n).rev() {
            if self.bit == 0 {
                self.bytes.push(0);
            }
            if (v >> i) & 1 == 1 {
                *self.bytes.last_mut().expect("a byte") |= 0x80 >> self.bit;
            }
            self.bit = (self.bit + 1) % 8;
        }
    }

    pub fn flag(&mut self, b: bool) {
        self.u(1, b as u32);
    }

    /// Unsigned Exp-Golomb.
    pub fn ue(&mut self, v: u32) {
        let v = u64::from(v) + 1;
        let len = 64 - v.leading_zeros();
        self.u(len - 1, 0);
        for i in (0..len).rev() {
            self.u(1, ((v >> i) & 1) as u32);
        }
    }

    /// Signed Exp-Golomb.
    pub fn se(&mut self, v: i32) {
        self.ue(if v > 0 {
            2 * v as u32 - 1
        } else {
            (-2 * v) as u32
        });
    }

    /// The RBSP's stop bit and the zeros to the byte boundary.
    pub fn trailing(mut self) -> Vec<u8> {
        self.u(1, 1);
        while self.bit != 0 {
            self.u(1, 0);
        }
        self.bytes
    }
}

/// One NAL unit, Annex B: a 4-byte start code, the header, and the RBSP with emulation prevention bytes.
pub fn nal(nal_ref_idc: u8, nal_type: u8, rbsp: &[u8]) -> Vec<u8> {
    let mut out = vec![0, 0, 0, 1, (nal_ref_idc << 5) | nal_type];
    let mut zeros = 0;
    for &b in rbsp {
        if zeros >= 2 && b <= 3 {
            out.push(3);
            zeros = 0;
        }
        out.push(b);
        zeros = if b == 0 { zeros + 1 } else { 0 };
    }
    out
}

/// A bitstream restriction that says no picture waits for a later one, `refs` being the pictures a decoder keeps to
/// predict from.
pub fn put_unreordered(b: &mut Bits, refs: u32) {
    b.flag(true); // bitstream_restriction_flag
    b.flag(true); // motion_vectors_over_pic_boundaries_flag
    b.ue(0); // max_bytes_per_pic_denom
    b.ue(0); // max_bits_per_mb_denom
    b.ue(15); // log2_max_mv_length_horizontal
    b.ue(15); // log2_max_mv_length_vertical
    b.ue(0); // max_num_reorder_frames: shown as decoded
    b.ue(refs); // max_dec_frame_buffering
}

/// The RBSP of a NAL unit: its bytes after the header, without the emulation prevention bytes.
fn rbsp(nal: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(nal.len());
    let mut zeros = 0;
    for &b in nal.iter().skip(1) {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        out.push(b);
        zeros = if b == 0 { zeros + 1 } else { 0 };
    }
    out
}

/// Reads bits, most significant first; None past the end.
struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn u(&mut self, n: u32) -> Option<u32> {
        let mut v = 0;
        for _ in 0..n {
            let byte = self.data.get(self.pos / 8)?;
            v = (v << 1) | u32::from((byte >> (7 - self.pos % 8)) & 1);
            self.pos += 1;
        }
        Some(v)
    }

    fn flag(&mut self) -> Option<bool> {
        Some(self.u(1)? == 1)
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while !self.flag()? {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1 << zeros) - 1 + self.u(zeros)?)
    }

    /// A signed value's sign and size are the same bits either way: read past it.
    fn skip_ue(&mut self, n: u32) -> Option<()> {
        for _ in 0..n {
            self.ue()?;
        }
        Some(())
    }

    fn se(&mut self) -> Option<i32> {
        let v = i64::from(self.ue()?);
        Some(if v % 2 == 1 { (v + 1) / 2 } else { -v / 2 } as i32)
    }

    fn scaling_list(&mut self, size: u32) -> Option<()> {
        let (mut last, mut next) = (8, 8);
        for _ in 0..size {
            if next != 0 {
                next = (last + self.se()? + 256) % 256;
            }
            if next != 0 {
                last = next;
            }
        }
        Some(())
    }

    fn hrd(&mut self) -> Option<()> {
        let count = self.ue()? + 1;
        self.u(8)?; // bit_rate_scale, cpb_size_scale
        for _ in 0..count.min(32) {
            self.skip_ue(2)?;
            self.u(1)?;
        }
        self.u(20)?; // four 5-bit lengths
        Some(())
    }
}

/// Where an SPS says, or would say, how pictures are reordered.
struct Reordering {
    /// The bit `vui_parameters_present_flag` is at.
    vui: usize,
    /// The bit `bitstream_restriction_flag` is at; None in an SPS without a VUI.
    restriction: Option<usize>,
    /// `max_num_ref_frames`.
    refs: u32,
    /// `max_num_reorder_frames` and `max_dec_frame_buffering`, where a restriction gives them.
    said: Option<(u32, u32)>,
}

fn reordering(rbsp: &[u8]) -> Option<Reordering> {
    let mut r = Reader { data: rbsp, pos: 0 };
    let profile = r.u(8)?;
    r.u(16)?; // constraint flags, level_idc
    r.ue()?; // seq_parameter_set_id
    if matches!(
        profile,
        44 | 83 | 86 | 100 | 110 | 118 | 122 | 128 | 134 | 135 | 138 | 139 | 244
    ) {
        let chroma = r.ue()?;
        if chroma == 3 {
            r.u(1)?; // separate_colour_plane_flag
        }
        r.skip_ue(2)?; // bit depths
        r.u(1)?; // qpprime_y_zero_transform_bypass_flag
        if r.flag()? {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.flag()? {
                    r.scaling_list(if i < 6 { 16 } else { 64 })?;
                }
            }
        }
    }
    r.ue()?; // log2_max_frame_num_minus4
    match r.ue()? {
        0 => r.skip_ue(1)?, // log2_max_pic_order_cnt_lsb_minus4
        1 => {
            r.u(1)?; // delta_pic_order_always_zero_flag
            r.skip_ue(2)?;
            let cycle = r.ue()?;
            r.skip_ue(cycle.min(255))?;
        }
        _ => {}
    }
    let refs = r.ue()?;
    r.u(1)?; // gaps_in_frame_num_value_allowed_flag
    r.skip_ue(2)?; // the size in macroblocks
    if !r.flag()? {
        r.u(1)?; // mb_adaptive_frame_field_flag
    }
    r.u(1)?; // direct_8x8_inference_flag
    if r.flag()? {
        r.skip_ue(4)?; // the crop
    }
    let vui = r.pos;
    if !r.flag()? {
        return Some(Reordering {
            vui,
            restriction: None,
            refs,
            said: None,
        });
    }
    if r.flag()? && r.u(8)? == 255 {
        r.u(32)?; // a sample aspect ratio of its own
    }
    if r.flag()? {
        r.u(1)?; // overscan_appropriate_flag
    }
    if r.flag()? {
        r.u(4)?; // video_format, video_full_range_flag
        if r.flag()? {
            r.u(24)?; // primaries, transfer, matrix
        }
    }
    if r.flag()? {
        r.skip_ue(2)?; // where chroma is sampled
    }
    if r.flag()? {
        r.u(32)?;
        r.u(32)?;
        r.u(1)?; // the timing
    }
    let nal_hrd = r.flag()?;
    if nal_hrd {
        r.hrd()?;
    }
    let vcl_hrd = r.flag()?;
    if vcl_hrd {
        r.hrd()?;
    }
    if nal_hrd || vcl_hrd {
        r.u(1)?; // low_delay_hrd_flag
    }
    r.u(1)?; // pic_struct_present_flag
    let restriction = Some(r.pos);
    let said = if r.flag()? {
        r.u(1)?;
        r.skip_ue(4)?;
        Some((r.ue()?, r.ue()?))
    } else {
        None
    };
    Some(Reordering {
        vui,
        restriction,
        refs,
        said,
    })
}

/// This SPS (one NAL unit without its start code) saying that nothing is reordered, Annex B; None where it says so
/// already, or cannot be read, which leaves it as the encoder wrote it.
fn rewritten(sps: &[u8]) -> Option<Vec<u8>> {
    let rbsp = rbsp(sps);
    let at = reordering(&rbsp)?;
    if matches!(at.said, Some((0, _))) {
        return None;
    }
    let mut b = Bits::default();
    let mut from = Reader {
        data: &rbsp,
        pos: 0,
    };
    for _ in 0..at.restriction.unwrap_or(at.vui) {
        b.flag(from.flag()?);
    }
    if at.restriction.is_none() {
        b.flag(true); // vui_parameters_present_flag
        // No aspect ratio, overscan, signal type, chroma place, timing, either HRD or picture structure.
        b.u(8, 0);
    }
    put_unreordered(
        &mut b,
        at.refs.max(at.said.map_or(0, |(_, buffered)| buffered)),
    );
    Some(nal((sps[0] >> 5) & 3, 7, &b.trailing()))
}

/// Makes the parameter sets in the Annex B access unit that starts at `from` in `out` say that no picture is reordered,
/// so a decoder shows each one as it decodes it. Only an SPS that does not say so changes; every other byte stays.
pub fn unreordered(out: &mut Vec<u8>, from: usize) {
    let au = &out[from..];
    // Parameter sets come before the first slice, which is most of the unit: nothing past it is looked at.
    let found: Vec<(std::ops::Range<usize>, Vec<u8>)> = nals(&au[..parameter_sets_end(au)])
        .into_iter()
        .filter(|n| n[0] & 0x1f == 7)
        .filter_map(|n| {
            let start = n.as_ptr() as usize - au.as_ptr() as usize;
            // The three-byte start code before the unit, and the zero that makes it four where there is one.
            let code = if start >= 4 && au[start - 4] == 0 {
                4
            } else {
                3
            };
            Some((from + start - code..from + start + n.len(), rewritten(n)?))
        })
        .collect();
    for (range, sps) in found.into_iter().rev() {
        out.splice(range, sps);
    }
}

/// Where the first slice's start code begins, or the end of `au` without one.
fn parameter_sets_end(au: &[u8]) -> usize {
    au.windows(4)
        .position(|w| w[..3] == [0, 0, 1] && (1..=5).contains(&(w[3] & 0x1f)))
        .unwrap_or(au.len())
}

/// The reordering an Annex B stream's first SPS declares: `max_num_reorder_frames`, or None where it says nothing and a
/// decoder must assume the most its level allows.
pub fn declared_reorder(au: &[u8]) -> Option<u32> {
    let sps = nals(au).into_iter().find(|n| n[0] & 0x1f == 7)?;
    reordering(&rbsp(sps))?.said.map(|(reorder, _)| reorder)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 1920x1080 Constrained Baseline SPS up to its VUI, as openh264 writes one.
    fn head() -> Bits {
        let mut b = Bits::default();
        b.u(8, 66);
        b.u(8, 0b1100_0000);
        b.u(8, 42);
        b.ue(0);
        b.ue(11);
        b.ue(0);
        b.ue(12);
        b.ue(1);
        b.flag(false);
        b.ue(119);
        b.ue(67);
        b.flag(true);
        b.flag(true);
        b.flag(true);
        for v in [0, 0, 0, 4] {
            b.ue(v);
        }
        b
    }

    fn colour(b: &mut Bits) {
        b.flag(true); // vui_parameters_present_flag
        b.u(2, 0);
        b.flag(true);
        b.u(3, 5);
        b.flag(false);
        b.flag(true);
        b.u(8, 1);
        b.u(8, 13);
        b.u(8, 6);
        b.u(5, 0); // chroma place, timing, both HRDs, picture structure
    }

    const PPS: [u8; 6] = [0, 0, 0, 1, 0x68, 0xce];
    const SLICE: [u8; 9] = [0, 0, 1, 0x65, 0x88, 0, 0, 1, 0x67];

    /// The access unit an encoder makes of `sps`: a PPS and a slice behind it, whose bytes must never move.
    fn unit(sps: Vec<u8>) -> Vec<u8> {
        [nal(3, 7, &sps), PPS.to_vec(), SLICE.to_vec()].concat()
    }

    /// The access unit rewritten behind a message header of zeros, as the pipeline holds one, and its header untouched.
    fn after(au: Vec<u8>) -> Vec<u8> {
        let mut out = [vec![0; 5], au].concat();
        unreordered(&mut out, 5);
        assert_eq!(out[..5], [0; 5]);
        out.split_off(5)
    }

    #[test]
    fn an_sps_with_colour_alone_gains_the_restriction() {
        let mut b = head();
        colour(&mut b);
        b.flag(false);
        let au = unit(b.trailing());
        assert_eq!(declared_reorder(&au), None);

        let mut want = head();
        colour(&mut want);
        put_unreordered(&mut want, 1);
        let got = after(au);
        assert_eq!(got, unit(want.trailing()));
        assert_eq!(declared_reorder(&got), Some(0));
    }

    #[test]
    fn an_sps_without_a_vui_gains_one() {
        let mut b = head();
        b.flag(false);
        let mut want = head();
        want.flag(true);
        want.u(8, 0);
        put_unreordered(&mut want, 1);
        assert_eq!(after(unit(b.trailing())), unit(want.trailing()));
    }

    #[test]
    fn a_restriction_that_allows_reordering_is_replaced_and_keeps_its_buffering() {
        let mut b = head();
        colour(&mut b);
        b.u(2, 0b11);
        for v in [2, 1, 9, 9, 3, 4] {
            b.ue(v);
        }
        let au = unit(b.trailing());
        assert_eq!(declared_reorder(&au), Some(3));
        let mut want = head();
        colour(&mut want);
        put_unreordered(&mut want, 4);
        assert_eq!(after(au), unit(want.trailing()));
    }

    #[test]
    fn what_already_says_so_or_cannot_be_read_stays_as_it_was() {
        let mut b = head();
        colour(&mut b);
        put_unreordered(&mut b, 1);
        let said = unit(b.trailing());
        assert_eq!(after(said.clone()), said);
        let cut = [vec![0, 0, 0, 1, 0x67, 66, 0xc0], SLICE.to_vec()].concat();
        assert_eq!(after(cut.clone()), cut);
        // A delta carries no parameter sets, and bytes in a slice that look like one are not looked at.
        assert_eq!(after(SLICE.to_vec()), SLICE.to_vec());
        assert_eq!(after(Vec::new()), Vec::<u8>::new());
    }

    /// A High-profile SPS with everything optional before the restriction: scaling lists, a sample aspect ratio, the
    /// timing (whose zeros take emulation prevention bytes) and both HRDs.
    #[test]
    fn every_optional_field_is_read_past() {
        let mut b = Bits::default();
        b.u(8, 100);
        b.u(8, 0);
        b.u(8, 51);
        b.ue(0);
        b.ue(1);
        b.ue(0);
        b.ue(0);
        b.flag(false);
        b.flag(true);
        b.flag(true); // the first list, 16 deltas
        for i in 0..16 {
            b.se(if i % 2 == 0 { 3 } else { -2 });
        }
        b.flag(true); // the second falls back at once: next scale 0
        b.se(-8);
        b.u(6, 0);
        b.ue(4);
        b.ue(1); // pic_order_cnt_type 1
        b.flag(false);
        b.se(-3);
        b.se(2);
        b.ue(2);
        b.se(5);
        b.se(-5);
        b.ue(2);
        b.flag(false);
        b.ue(159);
        b.ue(99);
        b.flag(true);
        b.flag(true);
        b.flag(false);
        b.flag(true); // VUI
        b.flag(true);
        b.u(8, 255);
        b.u(16, 1);
        b.u(16, 1);
        b.u(2, 0b11);
        b.flag(false);
        b.flag(true);
        b.ue(0);
        b.ue(0);
        b.flag(true);
        b.u(32, 1);
        b.u(32, 120);
        b.flag(true);
        for _ in 0..2 {
            b.flag(true);
            b.ue(1);
            b.u(8, 0x12);
            for _ in 0..2 {
                b.ue(1000);
                b.ue(2000);
                b.flag(true);
            }
            b.u(20, 0x5_1234);
        }
        b.flag(false);
        b.flag(true);
        b.flag(false); // no restriction
        let au = unit(b.trailing());
        assert_eq!(declared_reorder(&au), None);
        let got = after(au.clone());
        assert_eq!(declared_reorder(&got), Some(0));
        assert!(got.ends_with(&[PPS.to_vec(), SLICE.to_vec()].concat()));
        // Once is enough.
        assert_eq!(after(got.clone()), got);
    }
}
