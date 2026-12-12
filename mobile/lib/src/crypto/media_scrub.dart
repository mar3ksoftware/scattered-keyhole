// ── Container metadata scrub (item 11.2), pure Dart, fail closed ─────────
//
// Rebuilds ISO-BMFF (mp4/mov/m4a) and EBML (webm/mkv) containers dropping
// user-identifying metadata — EXIF/GPS (`udta`/`meta`), iTunes tags,
// Matroska `Tags`/`Attachments`/`Info` title-app fields — while every
// media box/cluster is copied bit-identical (no re-encode). Any malformed
// structure returns null: the caller rejects the file instead of sending
// it unscrubbed. Mirrors `frontend/src/lib/scrub-mp4.ts` and
// `scrub-webm.ts` byte-for-byte in behaviour.

import 'dart:typed_data';

import 'media_crypto.dart';

/// Scrubs [bytes] for [mime] before encryption; null means the input could
/// not be parsed and must not be sent (reject-on-failure).
Uint8List? scrubPayload(Uint8List bytes, String mime) {
  if (mime.startsWith('image/')) return stripImageMetadata(bytes, mime);
  if (mime == 'video/mp4' || mime == 'video/quicktime' || mime == 'audio/mp4') {
    return remuxMp4(bytes);
  }
  if (mime == 'video/webm' || mime == 'audio/webm') return stripWebmMetadata(bytes);
  if (mime == 'audio/mpeg') return stripMp3(bytes);
  // Documents/files: opaque ciphertext to the server; inner metadata is
  // the sender's choice (documented known limit).
  return bytes;
}

// ── ISO-BMFF (mp4 / mov / m4v / m4a) ────────────────────────────────────

const Set<String> _bmffContainers = <String>{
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
};

const Set<String> _bmffDropped = <String>{'udta', 'meta'};

class _Box {
  const _Box(this.type, this.start, this.end, this.headerSize, this.bodyStart);

  final String type;
  final int start;
  final int end;
  final int headerSize;
  final int bodyStart;
}

int? _readBe32(Uint8List bytes, int offset) {
  if (offset + 4 > bytes.length) return null;
  return ((bytes[offset] << 24) |
          (bytes[offset + 1] << 16) |
          (bytes[offset + 2] << 8) |
          bytes[offset + 3]) &
      0xFFFFFFFF;
}

int? _readBe64(Uint8List bytes, int offset) {
  final hi = _readBe32(bytes, offset);
  final lo = _readBe32(bytes, offset + 4);
  if (hi == null || lo == null) return null;
  final value = hi * 0x100000000 + lo;
  // Dart ints are 64-bit; values beyond 2^63-1 are not representable.
  if (value < 0) return null;
  return value;
}

/// Parses the box sequence in `[from, to)`; null on any malformed header.
List<_Box>? _parseBoxes(Uint8List bytes, int from, int to) {
  final boxes = <_Box>[];
  var pos = from;
  while (pos < to) {
    if (to - pos < 8) return null;
    final size32 = _readBe32(bytes, pos);
    if (size32 == null) return null;
    final type = String.fromCharCodes(bytes, pos + 4, pos + 8);
    var headerSize = 8;
    int size;
    if (size32 == 1) {
      final large = _readBe64(bytes, pos + 8);
      if (large == null || to - pos < 16) return null;
      size = large;
      headerSize = 16;
    } else if (size32 == 0) {
      size = to - pos;
    } else {
      size = size32;
    }
    if (size < headerSize || pos + size > to) return null;
    boxes.add(_Box(type, pos, pos + size, headerSize, pos + headerSize));
    pos += size;
  }
  return boxes;
}

void _writeBe32(BytesBuilder out, int value) {
  out.add(<int>[
    (value >> 24) & 0xFF,
    (value >> 16) & 0xFF,
    (value >> 8) & 0xFF,
    value & 0xFF,
  ]);
}

/// Rebuilds one box into [out]: droppable → nothing; container → recurse;
/// leaf → byte-identical copy. False means the rebuild is impossible.
bool _rebuildBox(Uint8List bytes, _Box box, BytesBuilder out) {
  if (_bmffDropped.contains(box.type)) return true;
  if (_bmffContainers.contains(box.type)) {
    final children = _parseBoxes(bytes, box.bodyStart, box.end);
    if (children == null) return false;
    final body = BytesBuilder();
    for (final child in children) {
      if (!_rebuildBox(bytes, child, body)) return false;
    }
    final total = body.length + box.headerSize;
    if (total > 0xFFFFFFFF) return false;
    if (box.headerSize == 16) {
      // Layout: size32 (=1), type, largesize (u64).
      _writeBe32(out, 1);
      out.add(bytes.sublist(box.start + 4, box.start + 8));
      _writeBe32(out, (total >> 32) & 0xFFFFFFFF);
      _writeBe32(out, total & 0xFFFFFFFF);
    } else {
      _writeBe32(out, total);
      out.add(bytes.sublist(box.start + 4, box.start + 8));
    }
    out.add(body.toBytes());
    return true;
  }
  // Leaf (ftyp, mdat, free, stbl entries, …): byte-identical copy.
  out.add(bytes.sublist(box.start, box.end));
  return true;
}

/// Drops every `udta`/`meta` box anywhere in the tree; all other boxes are
/// copied bit-identical. Null = malformed input (fail closed).
Uint8List? remuxMp4(Uint8List bytes) {
  if (bytes.length < 16) return null;
  final boxes = _parseBoxes(bytes, 0, bytes.length);
  if (boxes == null || boxes.isEmpty) return null;
  final out = BytesBuilder();
  for (final box in boxes) {
    if (!_rebuildBox(bytes, box, out)) return null;
  }
  if (out.length == 0) return null;
  return out.toBytes();
}

// ── EBML (webm / mkv / opus-webm) ───────────────────────────────────────

// Matroska element IDs (numeric value keeps the vint marker bits).
const int _idEbml = 0x1A45DFA3;
const int _idSegment = 0x18538067;
const int _idInfo = 0x1549A966;
const int _idAttachments = 0x1941A469;
const int _idTags = 0x1254C367;

// Info children dropped (metadata only; TimecodeScale/Duration stay).
const Set<int> _droppedInfoIds = <int>{
  0x4461, // DateUTC
  0x4D80, // MuxingApp
  0x5741, // WritingApp
  0x7BA9, // Title
};

// Elements that must NOT appear with an unknown size: their true extent is
// unknowable, so dropping (Tags/Attachments) or rebuilding (Info) them
// could swallow or leak the clusters behind them. Fail closed instead.
const Set<int> _requiresKnownSize = <int>{_idTags, _idAttachments, _idInfo};

class _Vint {
  const _Vint(this.length, this.value, this.unknown);

  final int length;
  final int value;
  final bool unknown;
}

_Vint? _readIdVint(Uint8List bytes, int pos) {
  if (pos >= bytes.length) return null;
  final first = bytes[pos];
  if (first == 0) return null;
  var length = 1;
  var marker = 0x80;
  while ((first & marker) == 0) {
    length += 1;
    marker >>= 1;
    if (length > 4) return null;
  }
  if (pos + length > bytes.length) return null;
  var value = 0;
  for (var i = 0; i < length; i++) {
    value = value * 256 + bytes[pos + i];
  }
  return _Vint(length, value, false);
}

_Vint? _readSizeVint(Uint8List bytes, int pos) {
  if (pos >= bytes.length) return null;
  final first = bytes[pos];
  if (first == 0) return null;
  var length = 1;
  var marker = 0x80;
  while ((first & marker) == 0) {
    length += 1;
    marker >>= 1;
    if (length > 8) return null;
  }
  if (pos + length > bytes.length) return null;
  var value = first & (marker - 1);
  var allOnes = value == marker - 1;
  for (var i = 1; i < length; i++) {
    final byte = bytes[pos + i];
    value = value * 256 + byte;
    if (byte != 0xFF) allOnes = false;
  }
  if (value < 0) return null; // overflowed a 64-bit int — malformed
  // All value bits set is the reserved "unknown size" marker.
  return _Vint(length, value, allOnes);
}

class _Element {
  const _Element(this.id, this.headerLength, this.dataStart, this.dataEnd, this.unknownSize);

  final int id;
  final int headerLength;
  final int dataStart;
  final int dataEnd;
  final bool unknownSize;
}

_Element? _readElement(Uint8List bytes, int pos, int limit) {
  if (pos >= limit) return null;
  final id = _readIdVint(bytes, pos);
  if (id == null) return null;
  final size = _readSizeVint(bytes, pos + id.length);
  if (size == null) return null;
  final headerLength = id.length + size.length;
  final dataStart = pos + headerLength;
  if (size.unknown) {
    // Unknown-size element: runs to the enclosing limit. The caller
    // decides whether that is safe for this element type.
    return _Element(id.value, headerLength, dataStart, limit, true);
  }
  final dataEnd = dataStart + size.value;
  if (dataEnd > limit) return null;
  return _Element(id.value, headerLength, dataStart, dataEnd, false);
}

/// Writes the size vint for [value]; null when it cannot be encoded.
Uint8List? _writeSizeVint(int value) {
  for (var length = 1; length <= 8; length++) {
    final maxValue = (1 << (7 * length)) - 2; // all-ones is reserved
    if (value <= maxValue) {
      final out = Uint8List(length);
      var remaining = value;
      for (var i = length - 1; i >= 0; i--) {
        out[i] = remaining & 0xFF;
        remaining >>= 8;
      }
      out[0] = out[0] | (0x80 >> (length - 1));
      return out;
    }
  }
  return null;
}

/// Recovers the original ID bytes from the numeric value (EBML IDs are at
/// most 4 bytes and the marker bits guarantee the length round-trips).
Uint8List _idToBytes(int id) {
  var length = 1;
  var probe = id;
  while (probe > 0xFF) {
    length += 1;
    probe >>= 8;
  }
  final out = Uint8List(length);
  // Big-endian: the first byte carries the EBML marker bits.
  for (var i = 0; i < length; i++) {
    out[i] = (id >> (8 * (length - 1 - i))) & 0xFF;
  }
  return out;
}

void _pushElementRaw(Uint8List bytes, _Element element, BytesBuilder out) {
  out.add(bytes.sublist(element.dataStart - element.headerLength, element.dataEnd));
}

/// Rebuilds an `Info` body: drop the four metadata children, copy the rest.
Uint8List? _rebuildInfo(Uint8List bytes, _Element element) {
  final out = BytesBuilder();
  var pos = element.dataStart;
  while (pos < element.dataEnd) {
    final child = _readElement(bytes, pos, element.dataEnd);
    if (child == null) return null;
    if (!_droppedInfoIds.contains(child.id)) {
      out.add(bytes.sublist(pos, child.dataEnd));
    }
    pos = child.dataEnd;
  }
  return out.toBytes();
}

/// Rebuilds the Segment body: drop Tags/Attachments, rebuild Info, copy
/// everything else (Clusters, Tracks, Cues, unknown ids) verbatim.
Uint8List? _rebuildSegmentBody(Uint8List bytes, int from, int to) {
  final out = BytesBuilder();
  var pos = from;
  while (pos < to) {
    final element = _readElement(bytes, pos, to);
    if (element == null) return null;
    if (_requiresKnownSize.contains(element.id) && element.unknownSize) {
      return null;
    }
    if (element.id == _idTags || element.id == _idAttachments) {
      // Dropped wholesale — nothing inside is parsed or copied.
    } else if (element.id == _idInfo) {
      final body = _rebuildInfo(bytes, element);
      if (body == null) return null;
      out.add(_idToBytes(element.id));
      final sizeVint = _writeSizeVint(body.length);
      if (sizeVint == null) return null;
      out.add(sizeVint);
      out.add(body);
    } else {
      _pushElementRaw(bytes, element, out);
    }
    if (element.unknownSize) {
      // An unknown-size non-scrub element (e.g. a live Cluster) extends to
      // the end of the segment; everything behind it is already copied.
      break;
    }
    pos = element.dataEnd;
  }
  return out.toBytes();
}

/// Drops `Tags`/`Attachments` wholesale and `Info` Title/DateUTC/MuxingApp/
/// WritingApp; everything else is copied bit-identical. Null = malformed
/// input (fail closed).
Uint8List? stripWebmMetadata(Uint8List bytes) {
  if (bytes.length < 4) return null;
  final out = BytesBuilder();

  // 1. EBML header — copied verbatim.
  final header = _readElement(bytes, 0, bytes.length);
  if (header == null || header.id != _idEbml) return null;
  _pushElementRaw(bytes, header, out);
  var pos = header.dataEnd;

  // 2. Segment — required, rebuilt without Tags/Attachments/Info metadata.
  if (pos >= bytes.length) return null;
  final segment = _readElement(bytes, pos, bytes.length);
  if (segment == null || segment.id != _idSegment) return null;
  final segmentBody = _rebuildSegmentBody(bytes, segment.dataStart, segment.dataEnd);
  if (segmentBody == null) return null;
  out.add(_idToBytes(segment.id));
  final sizeVint = _writeSizeVint(segmentBody.length);
  if (sizeVint == null) return null;
  out.add(sizeVint);
  out.add(segmentBody);

  // 3. Anything after the Segment (rare) — copied verbatim.
  if (segment.dataEnd < bytes.length) {
    out.add(bytes.sublist(segment.dataEnd));
  }

  if (out.length == 0) return null;
  return out.toBytes();
}

// ── MP3 (ID3v2 / ID3v1) ─────────────────────────────────────────────────

/// Drops the leading ID3v2 tag and the trailing ID3v1 tag; null when the
/// remainder would be empty (fail closed).
Uint8List? stripMp3(Uint8List bytes) {
  var start = 0;
  if (bytes.length > 10 && bytes[0] == 0x49 && bytes[1] == 0x44 && bytes[2] == 0x33) {
    final flags = bytes[5];
    final size = ((bytes[6] & 0x7F) << 21) |
        ((bytes[7] & 0x7F) << 14) |
        ((bytes[8] & 0x7F) << 7) |
        (bytes[9] & 0x7F);
    start = 10 + size + ((flags & 0x10) != 0 ? 10 : 0);
    if (start > bytes.length) return null;
  }
  var end = bytes.length;
  if (end - start >= 128 &&
      bytes[end - 128] == 0x54 &&
      bytes[end - 127] == 0x41 &&
      bytes[end - 126] == 0x47) {
    end -= 128;
  }
  if (start == 0 && end == bytes.length) return bytes;
  if (start >= end) return null;
  return Uint8List.sublistView(bytes, start, end);
}
