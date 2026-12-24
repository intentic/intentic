/*
 * This copyright notice applies to this header file only:
 *
 * Copyright (c) 2010-2023 NVIDIA Corporation
 *
 * Permission is hereby granted, free of charge, to any person
 * obtaining a copy of this software and associated documentation
 * files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the software, and to permit persons to whom the
 * software is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 * OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 * OTHER DEALINGS IN THE SOFTWARE.
 */
// The part of ffnvcodec/nvEncodeAPI.h that nvenc.c uses, so that castd builds without it: NVIDIA's NVENC API 12.1, from
// FFmpeg's nv-codec-headers 12.1.14.0. Comments are left out, enums are the uint32_t they are, and what castd leaves zero
// has no type of its own. nvenc.c holds every struct to the size it has in the original.
#ifndef INTENTIC_NVENC_API_H
#define INTENTIC_NVENC_API_H
#include <stdint.h>

#define NVENCAPI_MAJOR_VERSION 12
#define NVENCAPI_MINOR_VERSION 1
#define NVENCAPI_VERSION (NVENCAPI_MAJOR_VERSION | (NVENCAPI_MINOR_VERSION << 24))
#define NVENCAPI_STRUCT_VERSION(ver) ((uint32_t)NVENCAPI_VERSION | ((ver) << 16) | (0x7 << 28))

#define NV_ENC_RECONFIGURE_PARAMS_VER (NVENCAPI_STRUCT_VERSION(1) | (1u << 31))
#define NV_ENC_CONFIG_VER (NVENCAPI_STRUCT_VERSION(8) | (1u << 31))
#define NV_ENC_INITIALIZE_PARAMS_VER (NVENCAPI_STRUCT_VERSION(6) | (1u << 31))
#define NV_ENC_PRESET_CONFIG_VER (NVENCAPI_STRUCT_VERSION(4) | (1u << 31))
#define NV_ENC_PIC_PARAMS_VER (NVENCAPI_STRUCT_VERSION(6) | (1u << 31))
#define NV_ENC_LOCK_BITSTREAM_VER (NVENCAPI_STRUCT_VERSION(1) | (1u << 31))
#define NV_ENC_CREATE_INPUT_BUFFER_VER NVENCAPI_STRUCT_VERSION(1)
#define NV_ENC_CREATE_BITSTREAM_BUFFER_VER NVENCAPI_STRUCT_VERSION(1)
#define NV_ENC_LOCK_INPUT_BUFFER_VER NVENCAPI_STRUCT_VERSION(1)
#define NV_ENC_SEQUENCE_PARAM_PAYLOAD_VER NVENCAPI_STRUCT_VERSION(1)
#define NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER NVENCAPI_STRUCT_VERSION(1)
#define NV_ENCODE_API_FUNCTION_LIST_VER NVENCAPI_STRUCT_VERSION(2)
#define NV_ENC_REGISTER_RESOURCE_VER NVENCAPI_STRUCT_VERSION(4)
#define NV_ENC_MAP_INPUT_RESOURCE_VER NVENCAPI_STRUCT_VERSION(4)

#define NVENC_INFINITE_GOPLENGTH 0xffffffff

enum {
  NV_ENC_SUCCESS = 0,
  NV_ENC_ERR_INVALID_PTR = 6,
  NV_ENC_ERR_INVALID_PARAM = 8,
  NV_ENC_ERR_OUT_OF_MEMORY = 10,

  NV_ENC_DEVICE_TYPE_DIRECTX = 0,
  NV_ENC_DEVICE_TYPE_CUDA = 1,
  NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY = 3,
  NV_ENC_PARAMS_RC_VBR = 1,
  NV_ENC_BUFFER_FORMAT_IYUV = 0x100,
  NV_ENC_BUFFER_FORMAT_ARGB = 0x1000000,
  NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX = 0,
  NV_ENC_INPUT_IMAGE = 0,
  NV_ENC_PIC_STRUCT_FRAME = 1,
  NV_ENC_PIC_FLAG_FORCEIDR = 0x2,
  NV_ENC_PIC_FLAG_OUTPUT_SPSPPS = 0x4,

  NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED = 5,
  NV_ENC_VUI_COLOR_PRIMARIES_BT709 = 1,
  NV_ENC_VUI_TRANSFER_CHARACTERISTIC_SRGB = 13,
  NV_ENC_VUI_MATRIX_COEFFS_SMPTE170M = 6,
};

typedef struct {
  uint32_t Data1;
  uint16_t Data2;
  uint16_t Data3;
  uint8_t Data4[8];
} GUID;

static const GUID NV_ENC_CODEC_H264_GUID = {0x6bc82762, 0x4e63, 0x4ca4, {0xaa, 0x85, 0x1e, 0x50, 0xf3, 0x21, 0xf6, 0xbf}};
static const GUID NV_ENC_H264_PROFILE_HIGH_GUID = {
    0xe7cbc309, 0x4f7a, 0x4b89, {0xaf, 0x2a, 0xd5, 0x37, 0xc9, 0x2b, 0xe3, 0x10}};

// NV_ENC_PRESET_P1_GUID, the fastest, to NV_ENC_PRESET_P7_GUID, the most thorough.
static const GUID NV_ENC_PRESET_GUIDS[7] = {
    {0xfc0a8d3e, 0x45f8, 0x4cf8, {0x80, 0xc7, 0x29, 0x88, 0x71, 0x59, 0x0e, 0xbf}},
    {0xf581cfb8, 0x88d6, 0x4381, {0x93, 0xf0, 0xdf, 0x13, 0xf9, 0xc2, 0x7d, 0xab}},
    {0x36850110, 0x3a07, 0x441f, {0x94, 0xd5, 0x36, 0x70, 0x63, 0x1f, 0x91, 0xf6}},
    {0x90a7b826, 0xdf06, 0x4862, {0xb9, 0xd2, 0xcd, 0x6d, 0x73, 0xa0, 0x86, 0x81}},
    {0x21c6e6b4, 0x297a, 0x4cba, {0x99, 0x8f, 0xb6, 0xcb, 0xde, 0x72, 0xad, 0xe3}},
    {0x8e75c279, 0x6299, 0x4ab6, {0x83, 0x02, 0x0b, 0x21, 0x5a, 0x33, 0x5c, 0xf5}},
    {0x84848c12, 0x6f71, 0x4c13, {0x93, 0x1b, 0x53, 0xe2, 0x83, 0xf5, 0x79, 0x74}},
};

typedef struct {
  uint32_t qpInterP;
  uint32_t qpInterB;
  uint32_t qpIntra;
} NV_ENC_QP;

typedef struct {
  uint32_t version;
  uint32_t rateControlMode;
  NV_ENC_QP constQP;
  uint32_t averageBitRate;
  uint32_t maxBitRate;
  uint32_t vbvBufferSize;
  uint32_t vbvInitialDelay;
  uint32_t enableMinQP : 1;
  uint32_t enableMaxQP : 1;
  uint32_t enableInitialRCQP : 1;
  uint32_t enableAQ : 1;
  uint32_t reservedBitField1 : 1;
  uint32_t enableLookahead : 1;
  uint32_t disableIadapt : 1;
  uint32_t disableBadapt : 1;
  uint32_t enableTemporalAQ : 1;
  uint32_t zeroReorderDelay : 1;
  uint32_t enableNonRefP : 1;
  uint32_t strictGOPTarget : 1;
  uint32_t aqStrength : 4;
  uint32_t enableExtLookahead : 1;
  uint32_t reservedBitFields : 15;
  NV_ENC_QP minQP;
  NV_ENC_QP maxQP;
  NV_ENC_QP initialRCQP;
  uint32_t temporallayerIdxMask;
  uint8_t temporalLayerQP[8];
  uint8_t targetQuality;
  uint8_t targetQualityLSB;
  uint16_t lookaheadDepth;
  uint8_t lowDelayKeyFrameScale;
  int8_t yDcQPIndexOffset;
  int8_t uDcQPIndexOffset;
  int8_t vDcQPIndexOffset;
  uint32_t qpMapMode;
  uint32_t multiPass;
  uint32_t alphaLayerBitrateRatio;
  int8_t cbQPIndexOffset;
  int8_t crQPIndexOffset;
  uint16_t reserved2;
  uint32_t reserved[4];
} NV_ENC_RC_PARAMS;

typedef struct {
  uint32_t overscanInfoPresentFlag;
  uint32_t overscanInfo;
  uint32_t videoSignalTypePresentFlag;
  uint32_t videoFormat;
  uint32_t videoFullRangeFlag;
  uint32_t colourDescriptionPresentFlag;
  uint32_t colourPrimaries;
  uint32_t transferCharacteristics;
  uint32_t colourMatrix;
  uint32_t chromaSampleLocationFlag;
  uint32_t chromaSampleLocationTop;
  uint32_t chromaSampleLocationBot;
  uint32_t bitstreamRestrictionFlag;
  uint32_t timingInfoPresentFlag;
  uint32_t numUnitInTicks;
  uint32_t timeScale;
  uint32_t reserved[12];
} NV_ENC_CONFIG_H264_VUI_PARAMETERS;

typedef struct {
  uint32_t enableTemporalSVC : 1;
  uint32_t enableStereoMVC : 1;
  uint32_t hierarchicalPFrames : 1;
  uint32_t hierarchicalBFrames : 1;
  uint32_t outputBufferingPeriodSEI : 1;
  uint32_t outputPictureTimingSEI : 1;
  uint32_t outputAUD : 1;
  uint32_t disableSPSPPS : 1;
  uint32_t outputFramePackingSEI : 1;
  uint32_t outputRecoveryPointSEI : 1;
  uint32_t enableIntraRefresh : 1;
  uint32_t enableConstrainedEncoding : 1;
  uint32_t repeatSPSPPS : 1;
  uint32_t enableVFR : 1;
  uint32_t enableLTR : 1;
  uint32_t qpPrimeYZeroTransformBypassFlag : 1;
  uint32_t useConstrainedIntraPred : 1;
  uint32_t enableFillerDataInsertion : 1;
  uint32_t disableSVCPrefixNalu : 1;
  uint32_t enableScalabilityInfoSEI : 1;
  uint32_t singleSliceIntraRefresh : 1;
  uint32_t enableTimeCode : 1;
  uint32_t reservedBitFields : 10;
  uint32_t level;
  uint32_t idrPeriod;
  uint32_t separateColourPlaneFlag;
  uint32_t disableDeblockingFilterIDC;
  uint32_t numTemporalLayers;
  uint32_t spsId;
  uint32_t ppsId;
  uint32_t adaptiveTransformMode;
  uint32_t fmoMode;
  uint32_t bdirectMode;
  uint32_t entropyCodingMode;
  uint32_t stereoMode;
  uint32_t intraRefreshPeriod;
  uint32_t intraRefreshCnt;
  uint32_t maxNumRefFrames;
  uint32_t sliceMode;
  uint32_t sliceModeData;
  NV_ENC_CONFIG_H264_VUI_PARAMETERS h264VUIParameters;
  uint32_t ltrNumFrames;
  uint32_t ltrTrustMode;
  uint32_t chromaFormatIDC;
  uint32_t maxTemporalLayers;
  uint32_t useBFramesAsRef;
  uint32_t numRefL0;
  uint32_t numRefL1;
  uint32_t reserved1[267];
  void *reserved2[64];
} NV_ENC_CONFIG_H264;

// H.264's is the largest of the codecs' members.
typedef union {
  NV_ENC_CONFIG_H264 h264Config;
  uint32_t reserved[320];
} NV_ENC_CODEC_CONFIG;

typedef struct {
  uint32_t version;
  GUID profileGUID;
  uint32_t gopLength;
  int32_t frameIntervalP;
  uint32_t monoChromeEncoding;
  uint32_t frameFieldMode;
  uint32_t mvPrecision;
  NV_ENC_RC_PARAMS rcParams;
  NV_ENC_CODEC_CONFIG encodeCodecConfig;
  uint32_t reserved[278];
  void *reserved2[64];
} NV_ENC_CONFIG;

typedef struct {
  uint32_t version;
  NV_ENC_CONFIG presetCfg;
  uint32_t reserved1[255];
  void *reserved2[64];
} NV_ENC_PRESET_CONFIG;

typedef struct {
  uint32_t numCandsPerBlk16x16 : 4;
  uint32_t numCandsPerBlk16x8 : 4;
  uint32_t numCandsPerBlk8x16 : 4;
  uint32_t numCandsPerBlk8x8 : 4;
  uint32_t numCandsPerSb : 8;
  uint32_t reserved : 8;
  uint32_t reserved1[3];
} NVENC_EXTERNAL_ME_HINT_COUNTS_PER_BLOCKTYPE;

typedef struct {
  uint32_t version;
  GUID encodeGUID;
  GUID presetGUID;
  uint32_t encodeWidth;
  uint32_t encodeHeight;
  uint32_t darWidth;
  uint32_t darHeight;
  uint32_t frameRateNum;
  uint32_t frameRateDen;
  uint32_t enableEncodeAsync;
  uint32_t enablePTD;
  uint32_t reportSliceOffsets : 1;
  uint32_t enableSubFrameWrite : 1;
  uint32_t enableExternalMEHints : 1;
  uint32_t enableMEOnlyMode : 1;
  uint32_t enableWeightedPrediction : 1;
  uint32_t splitEncodeMode : 4;
  uint32_t enableOutputInVidmem : 1;
  uint32_t enableReconFrameOutput : 1;
  uint32_t enableOutputStats : 1;
  uint32_t reservedBitFields : 20;
  uint32_t privDataSize;
  void *privData;
  NV_ENC_CONFIG *encodeConfig;
  uint32_t maxEncodeWidth;
  uint32_t maxEncodeHeight;
  NVENC_EXTERNAL_ME_HINT_COUNTS_PER_BLOCKTYPE maxMEHintCountsPerBlock[2];
  uint32_t tuningInfo;
  uint32_t bufferFormat;
  uint32_t numStateBuffers;
  uint32_t outputStatsLevel;
  uint32_t reserved[285];
  void *reserved2[64];
} NV_ENC_INITIALIZE_PARAMS;

typedef struct {
  uint32_t version;
  NV_ENC_INITIALIZE_PARAMS reInitEncodeParams;
  uint32_t resetEncoder : 1;
  uint32_t forceIDR : 1;
  uint32_t reserved : 30;
} NV_ENC_RECONFIGURE_PARAMS;

typedef struct {
  uint32_t version;
  uint32_t width;
  uint32_t height;
  uint32_t memoryHeap;
  uint32_t bufferFmt;
  uint32_t reserved;
  void *inputBuffer;
  void *pSysMemBuffer;
  uint32_t reserved1[57];
  void *reserved2[63];
} NV_ENC_CREATE_INPUT_BUFFER;

typedef struct {
  uint32_t version;
  uint32_t size;
  uint32_t memoryHeap;
  uint32_t reserved;
  void *bitstreamBuffer;
  void *bitstreamBufferPtr;
  uint32_t reserved1[58];
  void *reserved2[64];
} NV_ENC_CREATE_BITSTREAM_BUFFER;

// What castd leaves zero: as large as AV1's member, the largest, and aligned as the pointers in it.
typedef union {
  uint64_t alignment;
  uint32_t reserved[388];
} NV_ENC_CODEC_PIC_PARAMS;

typedef struct {
  uint32_t version;
  uint32_t inputWidth;
  uint32_t inputHeight;
  uint32_t inputPitch;
  uint32_t encodePicFlags;
  uint32_t frameIdx;
  uint64_t inputTimeStamp;
  uint64_t inputDuration;
  void *inputBuffer;
  void *outputBitstream;
  void *completionEvent;
  uint32_t bufferFmt;
  uint32_t pictureStruct;
  uint32_t pictureType;
  NV_ENC_CODEC_PIC_PARAMS codecPicParams;
  NVENC_EXTERNAL_ME_HINT_COUNTS_PER_BLOCKTYPE meHintCountsPerBlock[2];
  void *meExternalHints;
  uint32_t reserved1[6];
  void *reserved2[2];
  int8_t *qpDeltaMap;
  uint32_t qpDeltaMapSize;
  uint32_t reservedBitFields;
  uint16_t meHintRefPicDist[2];
  void *alphaBuffer;
  void *meExternalSbHints;
  uint32_t meSbHintsCount;
  uint32_t stateBufferIdx;
  void *outputReconBuffer;
  uint32_t reserved3[284];
  void *reserved4[57];
} NV_ENC_PIC_PARAMS;

typedef struct {
  uint32_t version;
  uint32_t doNotWait : 1;
  uint32_t ltrFrame : 1;
  uint32_t getRCStats : 1;
  uint32_t reservedBitFields : 29;
  void *outputBitstream;
  uint32_t *sliceOffsets;
  uint32_t frameIdx;
  uint32_t hwEncodeStatus;
  uint32_t numSlices;
  uint32_t bitstreamSizeInBytes;
  uint64_t outputTimeStamp;
  uint64_t outputDuration;
  void *bitstreamBufferPtr;
  uint32_t pictureType;
  uint32_t pictureStruct;
  uint32_t frameAvgQP;
  uint32_t frameSatd;
  uint32_t ltrFrameIdx;
  uint32_t ltrFrameBitmap;
  uint32_t temporalId;
  uint32_t intraMBCount;
  uint32_t interMBCount;
  int32_t averageMVX;
  int32_t averageMVY;
  uint32_t alphaLayerSizeInBytes;
  uint32_t outputStatsPtrSize;
  void *outputStatsPtr;
  uint32_t frameIdxDisplay;
  uint32_t reserved1[220];
  void *reserved2[63];
  uint32_t reservedInternal[8];
} NV_ENC_LOCK_BITSTREAM;

typedef struct {
  uint32_t version;
  uint32_t doNotWait : 1;
  uint32_t reservedBitFields : 31;
  void *inputBuffer;
  void *bufferDataPtr;
  uint32_t pitch;
  uint32_t reserved1[251];
  void *reserved2[64];
} NV_ENC_LOCK_INPUT_BUFFER;

typedef struct {
  uint32_t version;
  uint32_t resourceType;
  uint32_t width;
  uint32_t height;
  uint32_t pitch;
  uint32_t subResourceIndex;
  void *resourceToRegister;
  void *registeredResource;
  uint32_t bufferFormat;
  uint32_t bufferUsage;
  void *pInputFencePoint;
  uint32_t chromaOffset[2];
  uint32_t reserved1[245];
  void *reserved2[61];
} NV_ENC_REGISTER_RESOURCE;

typedef struct {
  uint32_t version;
  uint32_t subResourceIndex;
  void *inputResource;
  void *registeredResource;
  void *mappedResource;
  uint32_t mappedBufferFmt;
  uint32_t reserved1[251];
  void *reserved2[63];
} NV_ENC_MAP_INPUT_RESOURCE;

typedef struct {
  uint32_t version;
  uint32_t inBufferSize;
  uint32_t spsId;
  uint32_t ppsId;
  void *spsppsBuffer;
  uint32_t *outSPSPPSPayloadSize;
  uint32_t reserved[250];
  void *reserved2[64];
} NV_ENC_SEQUENCE_PARAM_PAYLOAD;

typedef struct {
  uint32_t version;
  uint32_t deviceType;
  void *device;
  void *reserved;
  uint32_t apiVersion;
  uint32_t reserved1[253];
  void *reserved2[64];
} NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS;

typedef struct {
  uint32_t version;
  uint32_t reserved;
  void *nvEncOpenEncodeSession;
  void *nvEncGetEncodeGUIDCount;
  void *nvEncGetEncodeProfileGUIDCount;
  void *nvEncGetEncodeProfileGUIDs;
  void *nvEncGetEncodeGUIDs;
  void *nvEncGetInputFormatCount;
  void *nvEncGetInputFormats;
  void *nvEncGetEncodeCaps;
  void *nvEncGetEncodePresetCount;
  void *nvEncGetEncodePresetGUIDs;
  void *nvEncGetEncodePresetConfig;
  uint32_t (*nvEncInitializeEncoder)(void *encoder, NV_ENC_INITIALIZE_PARAMS *params);
  uint32_t (*nvEncCreateInputBuffer)(void *encoder, NV_ENC_CREATE_INPUT_BUFFER *params);
  uint32_t (*nvEncDestroyInputBuffer)(void *encoder, void *input);
  uint32_t (*nvEncCreateBitstreamBuffer)(void *encoder, NV_ENC_CREATE_BITSTREAM_BUFFER *params);
  uint32_t (*nvEncDestroyBitstreamBuffer)(void *encoder, void *output);
  uint32_t (*nvEncEncodePicture)(void *encoder, NV_ENC_PIC_PARAMS *params);
  uint32_t (*nvEncLockBitstream)(void *encoder, NV_ENC_LOCK_BITSTREAM *params);
  uint32_t (*nvEncUnlockBitstream)(void *encoder, void *output);
  uint32_t (*nvEncLockInputBuffer)(void *encoder, NV_ENC_LOCK_INPUT_BUFFER *params);
  uint32_t (*nvEncUnlockInputBuffer)(void *encoder, void *input);
  void *nvEncGetEncodeStats;
  uint32_t (*nvEncGetSequenceParams)(void *encoder, NV_ENC_SEQUENCE_PARAM_PAYLOAD *params);
  void *nvEncRegisterAsyncEvent;
  void *nvEncUnregisterAsyncEvent;
  uint32_t (*nvEncMapInputResource)(void *encoder, NV_ENC_MAP_INPUT_RESOURCE *params);
  uint32_t (*nvEncUnmapInputResource)(void *encoder, void *input);
  uint32_t (*nvEncDestroyEncoder)(void *encoder);
  void *nvEncInvalidateRefFrames;
  uint32_t (*nvEncOpenEncodeSessionEx)(NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS *params, void **encoder);
  uint32_t (*nvEncRegisterResource)(void *encoder, NV_ENC_REGISTER_RESOURCE *params);
  uint32_t (*nvEncUnregisterResource)(void *encoder, void *resource);
  uint32_t (*nvEncReconfigureEncoder)(void *encoder, NV_ENC_RECONFIGURE_PARAMS *params);
  void *reserved1;
  void *nvEncCreateMVBuffer;
  void *nvEncDestroyMVBuffer;
  void *nvEncRunMotionEstimationOnly;
  void *nvEncGetLastErrorString;
  void *nvEncSetIOCudaStreams;
  uint32_t (*nvEncGetEncodePresetConfigEx)(void *encoder, GUID codec, GUID preset, uint32_t tuning, NV_ENC_PRESET_CONFIG *config);
  void *nvEncGetSequenceParamEx;
  void *nvEncRestoreEncoderState;
  void *nvEncLookaheadPicture;
  void *reserved2[275];
} NV_ENCODE_API_FUNCTION_LIST;

#endif
