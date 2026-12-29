/* Reads .7z archives and .xz files from memory, for the browser. flake.nix
   compiles this to WebAssembly together with the 7z and xz decoders from the
   LZMA SDK (the public domain C/ directory of the 7-Zip source).

   7z, one archive at a time:
     open(data, size) -> number of entries, or -1
     name(i)          -> entry name as UTF-16, or 0 for a directory
     extract(i)       -> pointer to the entry's bytes; extracted_size() is its size
     close()

   xz:
     xz_decode(data, size) -> pointer to the decoded bytes, or 0;
                              xz_decoded_size() is their size
*/

#include <stdlib.h>
#include <string.h>

#include "7z.h"
#include "7zAlloc.h"
#include "7zCrc.h"
#include "Sha256.h"
#include "Xz.h"
#include "XzCrc64.h"

typedef struct {
  ISeekInStream vt;
  const Byte *data;
  size_t size;
  size_t pos;
} MemoryStream;

static SRes MemoryStream_Read(ISeekInStreamPtr pp, void *buf, size_t *size) {
  MemoryStream *p = Z7_CONTAINER_FROM_VTBL(pp, MemoryStream, vt);
  size_t left = p->size - p->pos;
  if (*size > left) *size = left;
  memcpy(buf, p->data + p->pos, *size);
  p->pos += *size;
  return SZ_OK;
}

static SRes MemoryStream_Seek(ISeekInStreamPtr pp, Int64 *pos, ESzSeek origin) {
  MemoryStream *p = Z7_CONTAINER_FROM_VTBL(pp, MemoryStream, vt);
  Int64 base = origin == SZ_SEEK_SET ? 0 : origin == SZ_SEEK_CUR ? (Int64)p->pos : (Int64)p->size;
  Int64 to = base + *pos;
  if (to < 0 || to > (Int64)p->size) return SZ_ERROR_PARAM;
  p->pos = (size_t)to;
  *pos = to;
  return SZ_OK;
}

static const ISzAlloc alloc = { SzAlloc, SzFree };
static const ISzAlloc allocTemp = { SzAllocTemp, SzFreeTemp };

#define LOOK_BUFFER_SIZE (1 << 16)

static MemoryStream stream;
static CLookToRead2 look;
static CSzArEx db;
static int isOpen;

/* SzArEx_Extract decodes a whole solid block and keeps it here between calls. */
static UInt32 blockIndex;
static Byte *outBuffer;
static size_t outBufferSize;
static size_t extractedSize;

static UInt16 *nameBuffer;
static size_t nameBufferSize;

void sevenzip_close(void) {
  if (isOpen) SzArEx_Free(&db, &alloc);
  ISzAlloc_Free(&alloc, outBuffer);
  ISzAlloc_Free(&alloc, look.buf);
  free(nameBuffer);
  outBuffer = NULL;
  look.buf = NULL;
  nameBuffer = NULL;
  nameBufferSize = 0;
  isOpen = 0;
}

static void prepare(void) {
  static int ready;
  if (ready) return;
  CrcGenerateTable();
  Crc64GenerateTable();
  Sha256Prepare();
  ready = 1;
}

int sevenzip_open(const Byte *data, size_t size) {
  prepare();
  sevenzip_close();

  stream.vt.Read = MemoryStream_Read;
  stream.vt.Seek = MemoryStream_Seek;
  stream.data = data;
  stream.size = size;
  stream.pos = 0;

  LookToRead2_CreateVTable(&look, False);
  look.buf = (Byte *)ISzAlloc_Alloc(&alloc, LOOK_BUFFER_SIZE);
  if (!look.buf) return -1;
  look.bufSize = LOOK_BUFFER_SIZE;
  look.realStream = &stream.vt;
  LookToRead2_INIT(&look)

  blockIndex = 0xFFFFFFFF;
  SzArEx_Init(&db);
  if (SzArEx_Open(&db, &look.vt, &alloc, &allocTemp) != SZ_OK) {
    SzArEx_Free(&db, &alloc);
    return -1;
  }
  isOpen = 1;
  return (int)db.NumFiles;
}

const UInt16 *sevenzip_name(int i) {
  size_t length;
  if (!isOpen || i < 0 || (UInt32)i >= db.NumFiles || SzArEx_IsDir(&db, i)) return NULL;
  length = SzArEx_GetFileNameUtf16(&db, (size_t)i, NULL);
  if (length > nameBufferSize) {
    free(nameBuffer);
    nameBuffer = (UInt16 *)malloc(length * sizeof(UInt16));
    if (!nameBuffer) {
      nameBufferSize = 0;
      return NULL;
    }
    nameBufferSize = length;
  }
  SzArEx_GetFileNameUtf16(&db, (size_t)i, nameBuffer);
  return nameBuffer;
}

const Byte *sevenzip_extract(int i) {
  size_t offset = 0;
  extractedSize = 0;
  if (!isOpen || i < 0 || (UInt32)i >= db.NumFiles) return NULL;
  if (SzArEx_Extract(&db, &look.vt, (UInt32)i, &blockIndex, &outBuffer, &outBufferSize,
                     &offset, &extractedSize, &alloc, &allocTemp) != SZ_OK) {
    return NULL;
  }
  return outBuffer + offset;
}

size_t sevenzip_extracted_size(void) {
  return extractedSize;
}

static Byte *xzOutput;
static size_t xzOutputSize;

/* The decoded size isn't reliably known up front, so the output buffer grows
   as needed. */
const Byte *xz_decode(const Byte *data, size_t size) {
  CXzUnpacker unpacker;
  size_t capacity = size * 4 + (1 << 16), in = 0, out = 0;
  int ok = 0;

  prepare();
  free(xzOutput);
  xzOutputSize = 0;
  xzOutput = (Byte *)malloc(capacity);
  if (!xzOutput) return NULL;

  XzUnpacker_Construct(&unpacker, &alloc);
  XzUnpacker_Init(&unpacker);
  for (;;) {
    SizeT space, written, read;
    ECoderStatus status;
    if (capacity - out < (1 << 16)) {
      Byte *bigger = (Byte *)realloc(xzOutput, capacity * 2);
      if (!bigger) break;
      xzOutput = bigger;
      capacity *= 2;
    }
    space = written = capacity - out;
    read = size - in;
    if (XzUnpacker_Code(&unpacker, xzOutput + out, &written, data + in, &read, 1,
                        CODER_FINISH_ANY, &status) != SZ_OK) {
      break;
    }
    out += written;
    in += read;
    if ((in == size && written < space) || (read == 0 && written == 0)) {
      ok = XzUnpacker_IsStreamWasFinished(&unpacker);
      break;
    }
  }
  XzUnpacker_Free(&unpacker);
  if (!ok) {
    free(xzOutput);
    xzOutput = NULL;
    return NULL;
  }
  xzOutputSize = out;
  return xzOutput;
}

size_t xz_decoded_size(void) {
  return xzOutputSize;
}
