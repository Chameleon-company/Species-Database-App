export const MAX_IMAGE_PIXELS = 40_000_000;

/** Why an upload is refused. */
export type Refusal = "invalid_image" | "image_too_large" | "unsupported_type";

export type FileType = { extension: string; contentType: string };

const JPEG: FileType = { extension: "jpg", contentType: "image/jpeg" };
const PNG: FileType = { extension: "png", contentType: "image/png" };
const WEBP: FileType = { extension: "webp", contentType: "image/webp" };
const GIF: FileType = { extension: "gif", contentType: "image/gif" };
const MP4: FileType = { extension: "mp4", contentType: "video/mp4" };
const MOV: FileType = { extension: "mov", contentType: "video/quicktime" };
const WEBM: FileType = { extension: "webm", contentType: "video/webm" };

const MP4_BRANDS = [
  "isom",
  "iso2",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "MSNV",
  "dash",
];

/** The first bytes of the other image files that a browser offers as `image/*`. */
const OTHER_IMAGES = [
  "BM",
  "II*\0",
  "MM\0*",
  "\0\0\x01\0",
  "\0\0\0\x0cjP  ",
  "\xff\x4f\xff\x51",
  "8BPS",
];

type Size = { width: number; height: number };

const text = (data: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...data.subarray(start, end));

const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const PNG_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

/** The size in IHDR, or `null` unless every chunk up to IEND is whole and has its CRC. */
function pngSize(data: Uint8Array): Size | null {
  const view = viewOf(data);
  let size: Size | null = null;
  let pixels = false;
  for (let at = 8; at + 8 <= data.length;) {
    const length = view.getUint32(at);
    const type = text(data, at + 4, at + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return null;
    if (type === "IEND") return pixels ? size : null;
    const end = at + 8 + length;
    if (end + 4 > data.length) return null;
    if (crc32(data.subarray(at + 4, end)) !== view.getUint32(end)) return null;
    if (type === "IHDR") {
      if (length < 13 || !PNG_DEPTHS[data[at + 17] ?? -1]?.includes(data[at + 16] ?? -1))
        return null;
      if (data[at + 19] !== 0) return null;
      size = { width: view.getUint32(at + 8), height: view.getUint32(at + 12) };
    }
    pixels ||= type === "IDAT";
    at = end + 4;
  }
  return null;
}

/** True when a DQT segment holds whole tables of 8-bit or 16-bit values. */
function wholeTables(segment: Uint8Array): boolean {
  let at = 0;
  while (at < segment.length) at += (segment[at] ?? 0) >> 4 ? 129 : 65;
  return at === segment.length;
}

/** The size in the frame header, or `null` unless the segments before a first scan are whole. Pillow needs no scan. */
function jpegSize(data: Uint8Array): Size | null {
  const view = viewOf(data);
  let size: Size | null = null;
  for (let at = 2; at < data.length;) {
    if (data[at] !== 0xff) {
      at += 1;
      continue;
    }
    const marker = data[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === undefined) break;
    const bare =
      marker === 0 ||
      marker === 0xc8 ||
      (marker >= 0xd0 && marker <= 0xd9) ||
      (marker >= 0xf0 && marker <= 0xfd);
    if (bare) {
      at += 2;
      continue;
    }
    if (marker < 0xc0) return null;
    if (at + 4 > data.length) return null;
    const end = at + 2 + Math.max(2, view.getUint16(at + 2));
    if (end > data.length) return null;
    const frame =
      (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) || marker === 0xde;
    if (frame) {
      const layers = data[at + 9] ?? 0;
      const components = end - at - 10;
      if (data[at + 4] !== 8 || ![1, 3, 4].includes(layers) || components % 3 !== 0) return null;
      size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    if (marker === 0xdb && !wholeTables(data.subarray(at + 4, end))) return null;
    if (marker === 0xda) return size;
    at = end;
  }
  return size;
}

const blockEnd = (data: Uint8Array, at: number) => {
  let next = at;
  for (let length = data[next]; length; length = data[next]) next += length + 1;
  return next < data.length ? next + 1 : null;
};

/** The larger of the screen and the first frame, or `null` when the file has no first frame. */
function gifSize(data: Uint8Array): Size | null {
  if (data.length < 13) return null;
  const view = viewOf(data);
  const flags = data[10] ?? 0;
  const screen = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  for (let at = 13 + (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0); at < data.length;) {
    if (data[at] === 0x21) {
      const end = blockEnd(data, at + 2);
      if (end === null) return null;
      at = end;
    } else if (data[at] === 0x2c) {
      const local = data[at + 9] ?? 0;
      const imageData = at + 10 + (local & 0x80 ? 3 << ((local & 7) + 1) : 0);
      if (imageData >= data.length) return null;
      return {
        width: Math.max(screen.width, view.getUint16(at + 1, true) + view.getUint16(at + 5, true)),
        height: Math.max(
          screen.height,
          view.getUint16(at + 3, true) + view.getUint16(at + 7, true),
        ),
      };
    } else if (data[at] === 0x3b) {
      return null;
    } else {
      at += 1;
    }
  }
  return null;
}

const uint24 = (data: Uint8Array, at: number) =>
  (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8) | ((data[at + 2] ?? 0) << 16);

const CHUNK_HEADER = 8;

type Chunk = { type: string; start: number; end: number; next: number };

/** The RIFF chunks in `data` from `at` to the end, or `null` when one is not whole. */
function riffChunks(data: Uint8Array, at: number): Chunk[] | null {
  const view = viewOf(data);
  const chunks: Chunk[] = [];
  for (let from = at; from + CHUNK_HEADER <= data.length;) {
    const length = view.getUint32(from + 4, true);
    const start = from + CHUNK_HEADER;
    const next = start + length + (length & 1);
    if (next > data.length) return null;
    chunks.push({ type: text(data, from, from + 4), start, end: start + length, next });
    from = next;
  }
  return chunks;
}

/** The size of a `VP8 ` or `VP8L` bitstream, or `null`. */
function webpFrame(data: Uint8Array, { type, start, end }: Chunk): Size | null {
  const view = viewOf(data);
  if (type === "VP8 " && end - start >= 10) {
    const tag = uint24(data, start);
    const keyFrame = (tag & 1) === 0 && ((tag >> 1) & 7) <= 3 && ((tag >> 4) & 1) === 1;
    if (!keyFrame || tag >> 5 >= end - start) return null;
    if (text(data, start + 3, start + 6) !== "\x9d\x01*") return null;
    return {
      width: view.getUint16(start + 6, true) & 0x3fff,
      height: view.getUint16(start + 8, true) & 0x3fff,
    };
  }
  if (type === "VP8L" && end - start >= 5 && data[start] === 0x2f) {
    const bits = view.getUint32(start + 1, true);
    if (bits >>> 29) return null;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

const isBitstream = ({ type }: Chunk) => type === "VP8 " || type === "VP8L";

/** The size of the bitstream of an ANMF chunk that fits on `canvas`, or `null`. */
function animationFrame(data: Uint8Array, chunk: Chunk, canvas: Size): Size | null {
  if (chunk.end - chunk.start < 16) return null;
  const inner = riffChunks(data.subarray(0, chunk.end), chunk.start + 16);
  const bitstream = inner?.find(isBitstream);
  const size = bitstream ? webpFrame(data, bitstream) : null;
  if (!size) return null;
  const right = 2 * uint24(data, chunk.start) + size.width;
  const bottom = 2 * uint24(data, chunk.start + 3) + size.height;
  return right <= canvas.width && bottom <= canvas.height ? size : null;
}

/** The canvas size of a WEBP file, or `null` unless every chunk and frame is whole. */
function webpSize(data: Uint8Array): Size | null {
  if (data.length < 20) return null;
  const end = 8 + viewOf(data).getUint32(4, true);
  const body = data.subarray(0, end);
  const chunks = end <= data.length ? riffChunks(body, 12) : null;
  const first = chunks?.[0];
  if (!chunks || !first) return null;
  if (isBitstream(first)) return webpFrame(body, first);
  if (first.type !== "VP8X" || first.end - first.start < 10) return null;
  const canvas = { width: uint24(body, 24) + 1, height: uint24(body, 27) + 1 };
  const animated = ((body[20] ?? 0) & 2) !== 0;
  if (animated) {
    const frames = chunks.filter(({ type }) => type === "ANMF");
    const whole = frames.every((frame) => animationFrame(body, frame, canvas));
    return frames.length && whole && chunks.some(({ type }) => type === "ANIM") ? canvas : null;
  }
  const bitstream = chunks.find(isBitstream);
  const size = bitstream ? webpFrame(body, bitstream) : null;
  return size?.width === canvas.width && size.height === canvas.height ? canvas : null;
}

/** What Pillow would call the file, by its first bytes. */
function imageFormat(data: Uint8Array): [FileType, (data: Uint8Array) => Size | null] | null {
  if (text(data, 0, 8) === "\x89PNG\r\n\x1a\n") return [PNG, pngSize];
  if (text(data, 0, 3) === "\xff\xd8\xff") return [JPEG, jpegSize];
  if (["GIF87a", "GIF89a"].includes(text(data, 0, 6))) return [GIF, gifSize];
  if (text(data, 0, 4) === "RIFF" && text(data, 8, 12) === "WEBP") return [WEBP, webpSize];
  return null;
}

const isOtherImage = (data: Uint8Array) =>
  OTHER_IMAGES.some((prefix) => text(data, 0, prefix.length) === prefix) ||
  (text(data, 4, 8) === "ftyp" && ["avif", "avis"].includes(text(data, 8, 12)));

/** The type of an image, from its headers alone. It decodes no pixels. */
function imageType(data: Uint8Array): FileType | Refusal {
  const format = imageFormat(data);
  if (!format) return isOtherImage(data) ? "unsupported_type" : "invalid_image";
  const [type, sizeOf] = format;
  const size = sizeOf(data);
  if (!size || size.width === 0 || size.height === 0) return "invalid_image";
  return size.width * size.height > MAX_IMAGE_PIXELS ? "image_too_large" : type;
}

/** The type of a video, from its container header. */
function videoType(data: Uint8Array): FileType | Refusal {
  if (text(data, 4, 8) === "ftyp") {
    const brand = text(data, 8, 12);
    if (brand === "qt  ") return MOV;
    return MP4_BRANDS.includes(brand) ? MP4 : "unsupported_type";
  }
  const webm = text(data, 0, 4) === "\x1aE\xdf\xa3" && text(data, 0, 64).includes("B\x82\x84webm");
  return webm ? WEBM : "unsupported_type";
}

export const MEDIA_TYPES = ["image", "video"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const isMediaType = (value: unknown): value is MediaType =>
  (MEDIA_TYPES as readonly unknown[]).includes(value);

/** The type that the bytes of an upload have, which must be of kind `mediaType`. */
export const fileType = (mediaType: MediaType, data: Uint8Array): FileType | Refusal =>
  mediaType === "image" ? imageType(data) : videoType(data);
