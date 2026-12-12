// ── EBML (webm / mkv / opus-webm) metadata scrub, fail closed ───────────
//
// Rebuilds the Segment dropping `Tags` and `Attachments` wholesale and
// removing `Title`, `DateUTC`, `MuxingApp` and `WritingApp` from `Info`.
// Clusters, Tracks, Cues and every unknown element are copied
// bit-identical (no re-encode). Any malformed structure throws: the
// caller rejects the file instead of sending it unscrubbed.

// Matroska element IDs (numeric value keeps the vint marker bits).
const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_ATTACHMENTS = 0x1941a469;
const ID_TAGS = 0x1254c367;

// Info children dropped (metadata only; TimecodeScale/Duration stay).
const DROPPED_INFO_IDS = new Set([
  0x4461, // DateUTC
  0x4d80, // MuxingApp
  0x5741, // WritingApp
  0x7ba9, // Title
]);

// Elements that must NOT appear with an unknown size: their true extent is
// unknowable, so dropping (Tags/Attachments) or rebuilding (Info) them
// could swallow or leak the clusters behind them. Fail closed instead.
const REQUIRES_KNOWN_SIZE = new Set([ID_TAGS, ID_ATTACHMENTS, ID_INFO]);

type Vint = {
  readonly length: number;
  // Size: stripped value. Id: raw numeric value with marker bits kept.
  readonly value: number;
  readonly unknown: boolean;
};

function readIdVint(bytes: Uint8Array, pos: number): Vint {
  const first = bytes[pos];
  if (first === undefined) throw new Error('truncated id');
  if (first === 0) throw new Error('bad id');
  let length = 1;
  let marker = 0x80;
  while ((first & marker) === 0) {
    length += 1;
    marker >>= 1;
    if (length > 4) throw new Error('id too long');
  }
  if (pos + length > bytes.length) throw new Error('truncated id');
  let value = 0;
  for (let i = 0; i < length; i += 1) value = value * 256 + (bytes[pos + i] as number);
  return { length, value, unknown: false };
}

function readSizeVint(bytes: Uint8Array, pos: number): Vint {
  const first = bytes[pos];
  if (first === undefined) throw new Error('truncated size');
  if (first === 0) throw new Error('bad size');
  let length = 1;
  let marker = 0x80;
  while ((first & marker) === 0) {
    length += 1;
    marker >>= 1;
    if (length > 8) throw new Error('size vint too long');
  }
  if (pos + length > bytes.length) throw new Error('truncated size');
  let value = first & (marker - 1);
  let allOnes = value === marker - 1;
  for (let i = 1; i < length; i += 1) {
    const byte = bytes[pos + i] as number;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  if (!Number.isSafeInteger(value)) throw new Error('size exceeds safe integer');
  // All value bits set is the reserved "unknown size" marker.
  return { length, value, unknown: allOnes };
}

type Element = {
  readonly id: number;
  readonly headerLength: number;
  readonly dataStart: number;
  readonly dataEnd: number;
  readonly unknownSize: boolean;
};

function readElement(bytes: Uint8Array, pos: number, limit: number): Element {
  if (pos >= limit) throw new Error('unexpected end');
  const id = readIdVint(bytes, pos);
  const size = readSizeVint(bytes, pos + id.length);
  const headerLength = id.length + size.length;
  const dataStart = pos + headerLength;
  if (size.unknown) {
    // Unknown-size element: runs to the enclosing limit. The caller decides
    // whether that is safe for this element type.
    return { id: id.value, headerLength, dataStart, dataEnd: limit, unknownSize: true };
  }
  const dataEnd = dataStart + size.value;
  if (dataEnd > limit) throw new Error('element exceeds parent');
  return { id: id.value, headerLength, dataStart, dataEnd, unknownSize: false };
}

function writeSizeVint(value: number): number[] {
  for (let length = 1; length <= 8; length += 1) {
    const maxValue = 2 ** (7 * length) - 2; // all-ones is reserved
    if (value <= maxValue) {
      const out = new Array<number>(length).fill(0);
      let remaining = value;
      for (let i = length - 1; i >= 0; i -= 1) {
        out[i] = remaining & 0xff;
        remaining = Math.floor(remaining / 256);
      }
      out[0] = (out[0] as number) | (0x80 >> (length - 1));
      return out;
    }
  }
  throw new Error('size too large');
}

// Recover the original ID bytes from the numeric value (EBML IDs are at
// most 4 bytes and the marker bits guarantee the length round-trips).
function idToBytes(id: number): number[] {
  let length = 1;
  let probe = id;
  while (probe > 0xff) {
    length += 1;
    probe = Math.floor(probe / 256);
  }
  const out: number[] = [];
  for (let i = length - 1; i >= 0; i -= 1) out.push(Math.floor(id / 256 ** i) % 256);
  return out;
}

function pushElementRaw(bytes: Uint8Array, element: Element, out: number[]): void {
  for (let i = element.dataStart - element.headerLength; i < element.dataEnd; i += 1) {
    out.push(bytes[i] as number);
  }
}

// Rebuild an `Info` body: drop the four metadata children, copy the rest.
function rebuildInfo(bytes: Uint8Array, element: Element): number[] {
  const out: number[] = [];
  let pos = element.dataStart;
  while (pos < element.dataEnd) {
    const child = readElement(bytes, pos, element.dataEnd);
    if (!DROPPED_INFO_IDS.has(child.id)) {
      for (let i = pos; i < child.dataEnd; i += 1) out.push(bytes[i] as number);
    }
    pos = child.dataEnd;
  }
  return out;
}

// Rebuild the body of the Segment: drop Tags/Attachments, rebuild Info,
// copy everything else (Clusters, Tracks, Cues, unknown ids) verbatim.
function rebuildSegmentBody(bytes: Uint8Array, from: number, to: number): number[] {
  const out: number[] = [];
  let pos = from;
  while (pos < to) {
    const element = readElement(bytes, pos, to);
    if (REQUIRES_KNOWN_SIZE.has(element.id) && element.unknownSize) {
      throw new Error('unknown-size scrub target');
    }
    if (element.id === ID_TAGS || element.id === ID_ATTACHMENTS) {
      // Dropped wholesale — nothing inside is parsed or copied.
    } else if (element.id === ID_INFO) {
      const body = rebuildInfo(bytes, element);
      out.push(...idToBytes(element.id), ...writeSizeVint(body.length), ...body);
    } else {
      pushElementRaw(bytes, element, out);
    }
    if (element.unknownSize) {
      // An unknown-size non-scrub element (e.g. a live Cluster) extends to
      // the end of the segment; everything behind it is already copied.
      break;
    }
    pos = element.dataEnd;
  }
  return out;
}

export function stripWebmMetadata(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 4) throw new Error('truncated webm');
  const out: number[] = [];

  // 1. EBML header — copied verbatim.
  const header = readElement(bytes, 0, bytes.length);
  if (header.id !== ID_EBML) throw new Error('missing EBML header');
  pushElementRaw(bytes, header, out);
  const pos = header.dataEnd;

  // 2. Segment — required, rebuilt without Tags/Attachments/Info metadata.
  if (pos >= bytes.length) throw new Error('missing segment');
  const segment = readElement(bytes, pos, bytes.length);
  if (segment.id !== ID_SEGMENT) throw new Error('missing segment');
  const segmentBody = rebuildSegmentBody(bytes, segment.dataStart, segment.dataEnd);
  out.push(...idToBytes(segment.id), ...writeSizeVint(segmentBody.length), ...segmentBody);

  // 3. Anything after the Segment (rare) — copied verbatim.
  for (let i = segment.dataEnd; i < bytes.length; i += 1) out.push(bytes[i] as number);

  if (out.length === 0) throw new Error('empty strip');
  return new Uint8Array(out);
}
