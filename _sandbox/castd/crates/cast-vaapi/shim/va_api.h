// The part of libva's API the shim calls, cut from libva 2.22.0's va.h, va_enc_h264.h and va_vpp.h: the structs as they are
// there, reserved words included, with the types that are plain integers written as such and only the constants used. So
// the package builds where no libva headers are installed; vaapi.c holds the layout to the original's.
//
// https://github.com/intel/libva
//
// Copyright (c) 2007-2009 Intel Corporation. All Rights Reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sub license, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to
// the following conditions:
//
// The above copyright notice and this permission notice (including the
// next paragraph) shall be included in all copies or substantial portions
// of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NON-INFRINGEMENT.
// IN NO EVENT SHALL INTEL AND/OR ITS SUPPLIERS BE LIABLE FOR
// ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
// TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
// SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
#ifndef INTENTIC_VA_API_H
#define INTENTIC_VA_API_H
#include <stdint.h>

#define VA_STATUS_SUCCESS 0x00000000
#define VA_STATUS_ERROR_ALLOCATION_FAILED 0x00000002
#define VA_STATUS_ERROR_INVALID_BUFFER 0x00000007
#define VA_STATUS_ERROR_INVALID_IMAGE 0x00000008
#define VA_STATUS_ERROR_INVALID_PARAMETER 0x00000012
#define VA_INVALID_ID 0xffffffff
#define VA_PROGRESSIVE 0x1
#define VA_ATTRIB_NOT_SUPPORTED 0x80000000
#define VA_RT_FORMAT_YUV420 0x00000001
#define VA_RT_FORMAT_RGB32 0x00020000
#define VA_ENC_PACKED_HEADER_SEQUENCE 0x00000001
#define VA_FOURCC_NV12 0x3231564E
#define VA_FOURCC_BGRX 0x58524742
#define VA_LSB_FIRST 1
#define VA_SURFACE_ATTRIB_SETTABLE 0x00000002
#define VA_PICTURE_H264_INVALID 0x00000001
#define VA_PICTURE_H264_SHORT_TERM_REFERENCE 0x00000008
#define VA_SOURCE_RANGE_REDUCED 1
#define VA_SOURCE_RANGE_FULL 2

enum { VAProfileNone = -1, VAProfileH264Main = 6, VAProfileH264High = 7, VAProfileH264ConstrainedBaseline = 13 };
enum { VAEntrypointEncSlice = 6, VAEntrypointEncSliceLP = 8, VAEntrypointVideoProc = 10 };
enum { VAConfigAttribRTFormat = 0, VAConfigAttribRateControl = 5, VAConfigAttribEncPackedHeaders = 10 };
enum { VASurfaceAttribPixelFormat = 1 };
enum { VAGenericValueTypeInteger = 1 };
enum {
  VAEncCodedBufferType = 21,
  VAEncSequenceParameterBufferType = 22,
  VAEncPictureParameterBufferType = 23,
  VAEncSliceParameterBufferType = 24,
  VAEncPackedHeaderParameterBufferType = 25,
  VAEncPackedHeaderDataBufferType = 26,
  VAEncMiscParameterBufferType = 27,
  VAProcPipelineParameterBufferType = 41,
};
enum { VAEncMiscParameterTypeFrameRate = 0, VAEncMiscParameterTypeRateControl = 1, VAEncMiscParameterTypeHRD = 5 };
enum { VAEncPackedHeaderSequence = 1 };
enum { VAProcColorStandardBT601 = 1, VAProcColorStandardSRGB = 8 };

typedef void (*VAMessageCallback)(void *user_context, const char *message);

typedef struct {
  int32_t type;
  uint32_t value;
} VAConfigAttrib;

typedef struct {
  int32_t type;
  union {
    int32_t i;
    float f;
    void *p;
    void (*fn)(void);
  } value;
} VAGenericValue;

typedef struct {
  int32_t type;
  uint32_t flags;
  VAGenericValue value;
} VASurfaceAttrib;

typedef struct {
  uint32_t fourcc;
  uint32_t byte_order;
  uint32_t bits_per_pixel;
  uint32_t depth;
  uint32_t red_mask;
  uint32_t green_mask;
  uint32_t blue_mask;
  uint32_t alpha_mask;
  uint32_t va_reserved[4];
} VAImageFormat;

typedef struct {
  uint32_t image_id;
  VAImageFormat format;
  uint32_t buf;
  uint16_t width;
  uint16_t height;
  uint32_t data_size;
  uint32_t num_planes;
  uint32_t pitches[3];
  uint32_t offsets[3];
  int32_t num_palette_entries;
  int32_t entry_bytes;
  int8_t component_order[4];
  uint32_t va_reserved[4];
} VAImage;

typedef struct {
  uint32_t size;
  uint32_t bit_offset;
  uint32_t status;
  uint32_t reserved;
  void *buf;
  void *next;
  uint32_t va_reserved[4];
} VACodedBufferSegment;

typedef struct {
  uint32_t picture_id;
  uint32_t frame_idx;
  uint32_t flags;
  int32_t TopFieldOrderCnt;
  int32_t BottomFieldOrderCnt;
  uint32_t va_reserved[4];
} VAPictureH264;

typedef struct {
  uint8_t seq_parameter_set_id;
  uint8_t level_idc;
  uint32_t intra_period;
  uint32_t intra_idr_period;
  uint32_t ip_period;
  uint32_t bits_per_second;
  uint32_t max_num_ref_frames;
  uint16_t picture_width_in_mbs;
  uint16_t picture_height_in_mbs;
  union {
    struct {
      uint32_t chroma_format_idc: 2;
      uint32_t frame_mbs_only_flag: 1;
      uint32_t mb_adaptive_frame_field_flag: 1;
      uint32_t seq_scaling_matrix_present_flag: 1;
      uint32_t direct_8x8_inference_flag: 1;
      uint32_t log2_max_frame_num_minus4: 4;
      uint32_t pic_order_cnt_type: 2;
      uint32_t log2_max_pic_order_cnt_lsb_minus4: 4;
      uint32_t delta_pic_order_always_zero_flag: 1;
    } bits;
    uint32_t value;
  } seq_fields;
  uint8_t bit_depth_luma_minus8;
  uint8_t bit_depth_chroma_minus8;
  uint8_t num_ref_frames_in_pic_order_cnt_cycle;
  int32_t offset_for_non_ref_pic;
  int32_t offset_for_top_to_bottom_field;
  int32_t offset_for_ref_frame[256];
  uint8_t frame_cropping_flag;
  uint32_t frame_crop_left_offset;
  uint32_t frame_crop_right_offset;
  uint32_t frame_crop_top_offset;
  uint32_t frame_crop_bottom_offset;
  uint8_t vui_parameters_present_flag;
  union {
    struct {
      uint32_t aspect_ratio_info_present_flag: 1;
      uint32_t timing_info_present_flag: 1;
      uint32_t bitstream_restriction_flag: 1;
      uint32_t log2_max_mv_length_horizontal: 5;
      uint32_t log2_max_mv_length_vertical: 5;
      uint32_t fixed_frame_rate_flag: 1;
      uint32_t low_delay_hrd_flag: 1;
      uint32_t motion_vectors_over_pic_boundaries_flag: 1;
      uint32_t reserved: 16;
    } bits;
    uint32_t value;
  } vui_fields;
  uint8_t aspect_ratio_idc;
  uint32_t sar_width;
  uint32_t sar_height;
  uint32_t num_units_in_tick;
  uint32_t time_scale;
  uint32_t va_reserved[4];
} VAEncSequenceParameterBufferH264;

typedef struct {
  VAPictureH264 CurrPic;
  VAPictureH264 ReferenceFrames[16];
  uint32_t coded_buf;
  uint8_t pic_parameter_set_id;
  uint8_t seq_parameter_set_id;
  uint8_t last_picture;
  uint16_t frame_num;
  uint8_t pic_init_qp;
  uint8_t num_ref_idx_l0_active_minus1;
  uint8_t num_ref_idx_l1_active_minus1;
  int8_t chroma_qp_index_offset;
  int8_t second_chroma_qp_index_offset;
  union {
    struct {
      uint32_t idr_pic_flag: 1;
      uint32_t reference_pic_flag: 2;
      uint32_t entropy_coding_mode_flag: 1;
      uint32_t weighted_pred_flag: 1;
      uint32_t weighted_bipred_idc: 2;
      uint32_t constrained_intra_pred_flag: 1;
      uint32_t transform_8x8_mode_flag: 1;
      uint32_t deblocking_filter_control_present_flag: 1;
      uint32_t redundant_pic_cnt_present_flag: 1;
      uint32_t pic_order_present_flag: 1;
      uint32_t pic_scaling_matrix_present_flag: 1;
    } bits;
    uint32_t value;
  } pic_fields;
  uint32_t va_reserved[4];
} VAEncPictureParameterBufferH264;

typedef struct {
  uint32_t macroblock_address;
  uint32_t num_macroblocks;
  uint32_t macroblock_info;
  uint8_t slice_type;
  uint8_t pic_parameter_set_id;
  uint16_t idr_pic_id;
  uint16_t pic_order_cnt_lsb;
  int32_t delta_pic_order_cnt_bottom;
  int32_t delta_pic_order_cnt[2];
  uint8_t direct_spatial_mv_pred_flag;
  uint8_t num_ref_idx_active_override_flag;
  uint8_t num_ref_idx_l0_active_minus1;
  uint8_t num_ref_idx_l1_active_minus1;
  VAPictureH264 RefPicList0[32];
  VAPictureH264 RefPicList1[32];
  uint8_t luma_log2_weight_denom;
  uint8_t chroma_log2_weight_denom;
  uint8_t luma_weight_l0_flag;
  int16_t luma_weight_l0[32];
  int16_t luma_offset_l0[32];
  uint8_t chroma_weight_l0_flag;
  int16_t chroma_weight_l0[32][2];
  int16_t chroma_offset_l0[32][2];
  uint8_t luma_weight_l1_flag;
  int16_t luma_weight_l1[32];
  int16_t luma_offset_l1[32];
  uint8_t chroma_weight_l1_flag;
  int16_t chroma_weight_l1[32][2];
  int16_t chroma_offset_l1[32][2];
  uint8_t cabac_init_idc;
  int8_t slice_qp_delta;
  uint8_t disable_deblocking_filter_idc;
  int8_t slice_alpha_c0_offset_div2;
  int8_t slice_beta_offset_div2;
  uint32_t va_reserved[4];
} VAEncSliceParameterBufferH264;

typedef struct {
  uint32_t bits_per_second;
  uint32_t target_percentage;
  uint32_t window_size;
  uint32_t initial_qp;
  uint32_t min_qp;
  uint32_t basic_unit_size;
  union {
    struct {
      uint32_t reset: 1;
      uint32_t disable_frame_skip: 1;
      uint32_t disable_bit_stuffing: 1;
      uint32_t mb_rate_control: 4;
      uint32_t temporal_id: 8;
      uint32_t cfs_I_frames: 1;
      uint32_t enable_parallel_brc: 1;
      uint32_t enable_dynamic_scaling: 1;
      uint32_t frame_tolerance_mode: 2;
      uint32_t reserved: 12;
    } bits;
    uint32_t value;
  } rc_flags;
  uint32_t ICQ_quality_factor;
  uint32_t max_qp;
  uint32_t quality_factor;
  uint32_t target_frame_size;
  uint32_t va_reserved[4];
} VAEncMiscParameterRateControl;

typedef struct {
  uint32_t initial_buffer_fullness;
  uint32_t buffer_size;
  uint32_t va_reserved[4];
} VAEncMiscParameterHRD;

typedef struct {
  uint32_t framerate;
  union {
    struct {
      uint32_t temporal_id: 8;
      uint32_t reserved: 24;
    } bits;
    uint32_t value;
  } framerate_flags;
  uint32_t va_reserved[4];
} VAEncMiscParameterFrameRate;

typedef struct {
  uint32_t type;
  uint32_t bit_length;
  uint8_t has_emulation_bytes;
  uint32_t va_reserved[4];
} VAEncPackedHeaderParameterBuffer;

typedef struct {
  int16_t x;
  int16_t y;
  uint16_t width;
  uint16_t height;
} VARectangle;

typedef struct {
  uint8_t chroma_sample_location;
  uint8_t color_range;
  uint8_t colour_primaries;
  uint8_t transfer_characteristics;
  uint8_t matrix_coefficients;
  uint8_t reserved[3];
} VAProcColorProperties;

typedef struct {
  uint32_t surface;
  const VARectangle *surface_region;
  int32_t surface_color_standard;
  const VARectangle *output_region;
  uint32_t output_background_color;
  int32_t output_color_standard;
  uint32_t pipeline_flags;
  uint32_t filter_flags;
  uint32_t *filters;
  uint32_t num_filters;
  uint32_t *forward_references;
  uint32_t num_forward_references;
  uint32_t *backward_references;
  uint32_t num_backward_references;
  uint32_t rotation_state;
  const void *blend_state;
  uint32_t mirror_state;
  uint32_t *additional_outputs;
  uint32_t num_additional_outputs;
  uint32_t input_surface_flag;
  uint32_t output_surface_flag;
  VAProcColorProperties input_color_properties;
  VAProcColorProperties output_color_properties;
  int32_t processing_mode;
  void *output_hdr_metadata;
  uint32_t va_reserved[16];
} VAProcPipelineParameterBuffer;

#endif
