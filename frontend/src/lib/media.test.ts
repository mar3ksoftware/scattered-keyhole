import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MediaDescriptor } from '../types';
import {
  chunkNonce,
  enqueueDownload,
  formatBytes,
  isFileMime,
  PICKER_ACCEPT,
  parseMediaMessage,
  saveFileName,
  scrubPayload,
} from './media';
import { remuxMp4 } from './scrub-mp4';
import { stripWebmMetadata } from './scrub-webm';

const UUID = '123e4567-e89b-42d3-a456-426614174000';

function b64(length: number): string {
  const bytes = new Uint8Array(length);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fields(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    fileId: UUID,
    key: b64(32),
    iv: b64(12),
    sha256: b64(32),
    mime: 'image/png',
    size: 1024,
    ...overrides,
  };
}

function envelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ t: 'media', v: 1, ...fields(overrides) });
}

// ── chunk nonce (item 11.1) ────────────────────────────────────────────

test('chunkNonce: chunk 0 is the base iv, later chunks differ', () => {
  const iv = new Uint8Array(12);
  for (let i = 0; i < 12; i += 1) iv[i] = i;
  assert.deepEqual(chunkNonce(iv, 0), iv);
  const first = chunkNonce(iv, 1);
  const second = chunkNonce(iv, 2);
  assert.notDeepEqual(first, second);
  // Only the first four bytes ever change.
  assert.deepEqual(first.subarray(4), iv.subarray(4));
});

test('chunkNonce: XOR is an involution (same index restores the base)', () => {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  for (const index of [1, 7, 255, 4096, 0x7fff_ffff]) {
    const once = chunkNonce(iv, index);
    const twice = chunkNonce(once, index);
    assert.deepEqual(twice, iv, `index ${index}`);
  }
});

// ── parseMediaMessage: cap / al / n / cs (item 11.1) ──────────────────

test('parseMediaMessage: valid caption and album extras are kept', () => {
  const extra = fields({ fileId: '123e4567-e89b-42d3-a456-426614174001', mime: 'image/jpeg' });
  const parsed = parseMediaMessage(envelope({ cap: 'hello there', al: [extra] }));
  assert.ok(parsed !== null);
  assert.equal(parsed.cap, 'hello there');
  assert.equal(parsed.al?.length, 1);
  assert.equal(parsed.al?.[0]?.fileId, '123e4567-e89b-42d3-a456-426614174001');
});

test('parseMediaMessage: oversized or non-string caption drops only cap', () => {
  const long = parseMediaMessage(envelope({ cap: 'x'.repeat(501) }));
  assert.ok(long !== null);
  assert.equal(long.cap, undefined);
  assert.ok(long.descriptor.fileId === UUID);

  const wrongType = parseMediaMessage(envelope({ cap: 42 }));
  assert.ok(wrongType !== null);
  assert.equal(wrongType.cap, undefined);
});

test('parseMediaMessage: a bad album entry drops al, not the message', () => {
  const bad = fields({ fileId: 'not-a-uuid' });
  const parsed = parseMediaMessage(envelope({ al: [bad] }));
  assert.ok(parsed !== null);
  assert.equal(parsed.al, undefined);
  assert.equal(parsed.descriptor.fileId, UUID);
});

test('parseMediaMessage: album capped at 9 extras (10 files total)', () => {
  const make = (index: number) =>
    fields({ fileId: `123e4567-e89b-42d3-a456-4266141740${String(index).padStart(2, '0')}` });
  const nine = parseMediaMessage(envelope({ al: Array.from({ length: 9 }, (_, i) => make(i)) }));
  assert.ok(nine !== null);
  assert.equal(nine.al?.length, 9);

  const ten = parseMediaMessage(envelope({ al: Array.from({ length: 10 }, (_, i) => make(i)) }));
  assert.ok(ten !== null);
  assert.equal(ten.al, undefined);
});

test('parseMediaMessage: n/cs are a matched pair with a consistent layout', () => {
  const cs = 4 * 1024 * 1024;
  const good = parseMediaMessage(
    envelope({ mime: 'application/pdf', size: 2 * cs + 1000, n: 3, cs }),
  );
  assert.ok(good !== null);
  assert.equal(good.descriptor.n, 3);
  assert.equal(good.descriptor.cs, cs);

  // cs without n, n without cs, n = 1 normalization, bad layout → null.
  assert.equal(parseMediaMessage(envelope({ n: 3 })), null);
  assert.equal(parseMediaMessage(envelope({ cs })), null);
  assert.equal(parseMediaMessage(envelope({ n: 2, cs: 500, size: 1024 })), null);

  const single = parseMediaMessage(envelope({ n: 1, cs: 1 }));
  assert.ok(single !== null);
  assert.equal(single.descriptor.n, undefined);
  assert.equal(single.descriptor.cs, undefined);
});

test('parseMediaMessage: size caps differ for files vs rich media', () => {
  const fileCap = 100 * 1024 * 1024;
  const pdfOk = parseMediaMessage(envelope({ mime: 'application/pdf', size: fileCap }));
  assert.ok(pdfOk !== null);
  assert.equal(parseMediaMessage(envelope({ mime: 'application/pdf', size: fileCap + 1 })), null);

  const mediaCap = 16 * 1024 * 1024;
  assert.ok(parseMediaMessage(envelope({ size: mediaCap })) !== null);
  assert.equal(parseMediaMessage(envelope({ size: mediaCap + 1 })), null);
});

// ── ISO-BMFF scrub (item 11.2) ────────────────────────────────────────

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function box(type: string, body: readonly number[] = []): number[] {
  return [...u32(8 + body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body];
}

test('remuxMp4: drops udta/meta anywhere, copies other boxes bit-identical', () => {
  const ftyp = box('ftyp', [0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
  const udta = box('udta', [0x63, 0x6f, 0x70, 0x79]); // "copy" — must vanish
  const free = box('free', [1, 2, 3, 4]);
  const moov = box('moov', [...udta, ...free]);
  const bytes = new Uint8Array([...ftyp, ...moov]);

  const out = remuxMp4(bytes);
  const text = String.fromCharCode(...out);
  assert.ok(!text.includes('udta'), 'udta must be gone');
  assert.ok(text.includes('ftyp'));
  assert.ok(text.includes('free'));
  // ftyp stays first and untouched; moov loses 12 bytes (header + body).
  assert.deepEqual(out.subarray(0, ftyp.length), new Uint8Array(ftyp));
  assert.equal(out.length, bytes.length - udta.length);
});

test('remuxMp4: malformed structure throws (fail closed)', () => {
  assert.throws(() => remuxMp4(new Uint8Array([0, 0, 0, 9, 0x66, 0x74, 0x79, 0x70, 0])));
  assert.throws(() => remuxMp4(new Uint8Array(4)));
});

// ── EBML/webm scrub (item 11.2) ───────────────────────────────────────

function vintSize(value: number): number[] {
  for (let length = 1; length <= 8; length += 1) {
    const max = 2 ** (7 * length) - 2;
    if (value <= max) {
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
  throw new Error('value too large');
}

function elem(id: readonly number[], data: readonly number[]): number[] {
  return [...id, ...vintSize(data.length), ...data];
}

const ID_EBML = [0x1a, 0x45, 0xdf, 0xa3];
const ID_SEGMENT = [0x18, 0x53, 0x80, 0x67];
const ID_INFO = [0x15, 0x49, 0xa9, 0x66];
const ID_TIMECODE = [0x2a, 0xd7, 0xb1];
const ID_TITLE = [0x7b, 0xa9];
const ID_TRACKS = [0x16, 0x54, 0xae, 0x6b];
const ID_TAGS = [0x12, 0x54, 0xc3, 0x67];

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

function sampleWebm(): Uint8Array {
  const info = elem(ID_INFO, [
    ...elem(ID_TIMECODE, [0x0f, 0x42, 0x40]), // TimecodeScale = 1e6 (kept)
    ...elem(ID_TITLE, ascii('secretdatingapp')), // Title (dropped)
  ]);
  const tracks = elem(ID_TRACKS, []);
  const tags = elem(ID_TAGS, [...elem(ID_TITLE, ascii('tagsecret'))]);
  const segmentBody = [...info, ...tracks, ...tags];
  const segment = [...ID_SEGMENT, ...vintSize(segmentBody.length), ...segmentBody];
  const header = elem(ID_EBML, [0x42, 0x82, 0x04, 0x6d, 0x6b, 0x76]); // DocType "mkv"
  return new Uint8Array([...header, ...segment]);
}

test('stripWebmMetadata: drops Tags + Info Title, keeps TimecodeScale + Tracks', () => {
  const out = stripWebmMetadata(sampleWebm());
  const text = String.fromCharCode(...out);
  assert.ok(!text.includes('secretdatingapp'), 'Info Title must be gone');
  assert.ok(!text.includes('tagsecret'), 'Tags must be gone');
  assert.ok(text.includes('mkv'), 'EBML header must survive');
  // TimecodeScale payload 0x0F4240 survives inside the rebuilt Info.
  assert.ok(out.includes(0x0f) && out.includes(0x42) && out.includes(0x40));
});

test('stripWebmMetadata: unknown-size scrub targets and missing header fail closed', () => {
  // Tags with a 1-byte all-ones size vint (0xFF) = unknown size.
  const tagsUnknown = [...ID_TAGS, 0xff];
  const info = elem(ID_INFO, [...elem(ID_TIMECODE, [0x0f, 0x42, 0x40])]);
  const segmentBody = [...info, ...tagsUnknown];
  const header = elem(ID_EBML, []);
  const bad = new Uint8Array([
    ...header,
    ...ID_SEGMENT,
    ...vintSize(segmentBody.length),
    ...segmentBody,
  ]);
  assert.throws(() => stripWebmMetadata(bad));

  assert.throws(() => stripWebmMetadata(new Uint8Array([0x42, 0x82, 0x01, 0x61])));
});

// ── MP3 + pass-through (item 11.2) ────────────────────────────────────

test('scrubPayload: strips ID3v2 + ID3v1 from mp3, passes documents through', () => {
  const id3v2 = [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10, ...new Array<number>(10).fill(0)];
  const frame = ascii('FRAME');
  const id3v1 = [0x54, 0x41, 0x47, ...new Array<number>(125).fill(0)];
  const out = scrubPayload(new Uint8Array([...id3v2, ...frame, ...id3v1]), 'audio/mpeg');
  assert.deepEqual(out, new Uint8Array(frame));

  const doc = new Uint8Array([1, 2, 3, 4]);
  assert.equal(scrubPayload(doc, 'application/zip'), doc);
});

// ── helpers ───────────────────────────────────────────────────────────

test('formatBytes and saveFileName cover the common cases', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');

  const parsed = parseMediaMessage(envelope({ name: 'notes.pdf' }));
  assert.ok(parsed !== null);
  assert.equal(saveFileName(parsed.descriptor), 'notes.pdf');

  const unnamed = parseMediaMessage(envelope({ mime: 'application/pdf' }));
  assert.ok(unnamed !== null);
  assert.equal(saveFileName(unnamed.descriptor), `${UUID}.pdf`);
});

test('file allowlist: isFileMime and the picker accept list agree', () => {
  assert.ok(isFileMime('application/pdf'));
  assert.ok(isFileMime('text/markdown'));
  assert.ok(!isFileMime('image/png'));
  assert.ok(PICKER_ACCEPT.includes('application/pdf'));
  assert.ok(PICKER_ACCEPT.includes('.docx'));
  assert.ok(PICKER_ACCEPT.includes('image/png'));
});

test('enqueueDownload: tasks run strictly one at a time, in order', async () => {
  const order: string[] = [];
  const first = enqueueDownload(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    order.push('a');
    return 1;
  });
  const second = enqueueDownload(async () => {
    order.push('b');
    return 2;
  });
  const third = enqueueDownload(async () => {
    order.push('c');
    return 3;
  });
  assert.deepEqual(await Promise.all([first, second, third]), [1, 2, 3]);
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('saveFileName falls back to a mime-derived extension', () => {
  const descriptor = {
    t: 'media',
    v: 1,
    fileId: UUID,
    key: b64(32),
    iv: b64(12),
    sha256: b64(32),
    mime: 'video/quicktime',
    size: 100,
  } as MediaDescriptor;
  assert.equal(saveFileName(descriptor), `${UUID}.mov`);
});
