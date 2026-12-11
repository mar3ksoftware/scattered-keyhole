// ── ISO-BMFF metadata scrub (mp4 / mov / m4v / m4a), fail closed ────────
//
// Rebuilds the container dropping every `udta` and `meta` box anywhere in
// the tree — that is where EXIF, GPS location (`©xyz`), iTunes tags
// (`ilst`) and copyright strings live. All other boxes are copied
// bit-identical (no re-encode), so tracks, timestamps and playback are
// untouched. Any malformed structure throws: the caller rejects the file
// instead of sending it unscrubbed.

const CONTAINER_BOXES = new Set([
  'moov',
  'trak',
  'mdia',
  'minf',
  'stbl',
  'edts',
  'mvex',
  'moof',
  'traf',
  'mfra',
]);

const DROPPED_BOXES = new Set(['udta', 'meta']);

type ParsedBox = {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly headerSize: number;
  readonly bodyStart: number;
};

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] as number) << 24) |
      ((bytes[offset + 1] as number) << 16) |
      ((bytes[offset + 2] as number) << 8) |
      (bytes[offset + 3] as number)) >>>
    0
  );
}

function readU64BE(bytes: Uint8Array, offset: number): number {
  const hi = readU32BE(bytes, offset);
  const lo = readU32BE(bytes, offset + 4);
  const value = hi * 0x1_0000_0000 + lo;
  if (!Number.isSafeInteger(value)) throw new Error('box size exceeds safe integer');
  return value;
}

function fourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] as number,
    bytes[offset + 1] as number,
    bytes[offset + 2] as number,
    bytes[offset + 3] as number,
  );
}

function parseBoxes(bytes: Uint8Array, from: number, to: number): ParsedBox[] {
  const boxes: ParsedBox[] = [];
  let pos = from;
  while (pos < to) {
    if (to - pos < 8) throw new Error('trailing box header');
    const size32 = readU32BE(bytes, pos);
    const type = fourCC(bytes, pos + 4);
    let headerSize = 8;
    let size: number;
    if (size32 === 1) {
      if (to - pos < 16) throw new Error('truncated largesize');
      size = readU64BE(bytes, pos + 8);
      headerSize = 16;
    } else if (size32 === 0) {
      size = to - pos;
    } else {
      size = size32;
    }
    if (size < headerSize || pos + size > to) throw new Error('bad box size');
    boxes.push({ type, start: pos, end: pos + size, headerSize, bodyStart: pos + headerSize });
    pos += size;
  }
  return boxes;
}

function writeU32BE(target: number[], value: number): void {
  target.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

// Rebuild one box: droppable → nothing; container → recurse; leaf → raw copy.
function rebuildBox(bytes: Uint8Array, box: ParsedBox): number[] {
  if (DROPPED_BOXES.has(box.type)) return [];
  if (CONTAINER_BOXES.has(box.type)) {
    const children = parseBoxes(bytes, box.bodyStart, box.end);
    const body: number[] = [];
    for (const child of children) body.push(...rebuildBox(bytes, child));
    const total = body.length + box.headerSize;
    if (total > 0xffff_ffff) throw new Error('box too large');
    const out: number[] = [];
    if (box.headerSize === 16) {
      // Layout: size32 (=1), type, largesize (u64).
      out.push(0, 0, 0, 1);
      for (let i = 0; i < 4; i += 1) out.push(bytes[box.start + 4 + i] as number);
      writeU32BE(out, 0);
      writeU32BE(out, total);
    } else {
      writeU32BE(out, total);
      for (let i = 0; i < 4; i += 1) out.push(bytes[box.start + 4 + i] as number);
    }
    out.push(...body);
    return out;
  }
  // Leaf (ftyp, mdat, free, stbl entries, …): byte-identical copy,
  // including any largesize header.
  return Array.from(bytes.subarray(box.start, box.end));
}

export function remuxMp4(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.length < 16) throw new Error('truncated mp4');
  const boxes = parseBoxes(bytes, 0, bytes.length);
  if (boxes.length === 0) throw new Error('no boxes');
  const out: number[] = [];
  for (const box of boxes) out.push(...rebuildBox(bytes, box));
  if (out.length === 0) throw new Error('empty remux');
  return new Uint8Array(out);
}
