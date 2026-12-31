// Envelope v2 (C3) and reply refs (C4): the parse matrix, the send-side
// wrapper and excerpt construction — pure utils, no controller involved.
// Item 11.1 adds the best-effort `cap`/`al` media keys (drop-never-reject).

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:scattered_keyhole/src/models/models.dart';
import 'package:scattered_keyhole/src/utils/envelope.dart';

void main() {
  group('parseEnvelope (spec C3 parse rules)', () {
    test('`{t:text,b}` without reply parses to text with a null reply', () {
      final parsed = parseEnvelope('{"t":"text","b":"hello there"}');
      expect(parsed.isText, isTrue);
      expect(parsed.text, 'hello there');
      expect(parsed.reply, isNull);
      expect(parsed.isRaw, isFalse);
      expect(parsed.isMedia, isFalse);
    });

    test('`{t:text,b,r}` carries the reply ref {id,u,e}', () {
      final parsed = parseEnvelope(
        '{"t":"text","b":"re: hello","r":'
        '{"id":"11111111-2222-4333-8444-555555555555",'
        '"u":"alice","e":"hello there"}}',
      );
      expect(parsed.isText, isTrue);
      expect(parsed.text, 're: hello');
      expect(parsed.reply, <String, String>{
        'id': '11111111-2222-4333-8444-555555555555',
        'u': 'alice',
        'e': 'hello there',
      });
    });

    test('a malformed reply ref drops the ref but keeps the body', () {
      final parsed = parseEnvelope(
        '{"t":"text","b":"x","r":{"id":123,"u":"alice","e":"y"}}',
      );
      expect(parsed.isText, isTrue);
      expect(parsed.text, 'x');
      expect(parsed.reply, isNull);
    });

    test('legacy raw text (JSON parse failure) renders as-is', () {
      final parsed = parseEnvelope('just plain text');
      expect(parsed.isRaw, isTrue);
      expect(parsed.raw, 'just plain text');
      expect(parsed.text, isNull);
    });

    test('a valid media envelope resolves to the descriptor', () {
      final envelope = '{"t":"media","v":1,'
          '"fileId":"123e4567-e89b-42d3-a456-426614174000",'
          '"key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",'
          '"iv":"AAAAAAAAAAAAAAAA",'
          '"sha256":"ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",'
          '"mime":"image/png","size":12,"name":"photo.png"}';
      final parsed = parseEnvelope(envelope);
      expect(parsed.isMedia, isTrue);
      expect(parsed.media, isNotNull);
      expect(parsed.media!.name, 'photo.png');
      expect(parsed.isText, isFalse);
    });

    test('a valid JSON value that is not an object renders raw', () {
      final parsed = parseEnvelope('"just a string"');
      expect(parsed.isRaw, isTrue);
      expect(parsed.raw, '"just a string"');
    });

    test('an unknown `t` falls back to the raw string', () {
      final parsed = parseEnvelope('{"t":"mystery","b":"ignored"}');
      expect(parsed.isRaw, isTrue);
      expect(parsed.raw, '{"t":"mystery","b":"ignored"}');
      expect(parsed.text, isNull);
    });

    test('a `text` envelope without a string body renders raw', () {
      final parsed = parseEnvelope('{"t":"text","b":42}');
      expect(parsed.isRaw, isTrue);
      expect(parsed.text, isNull);
    });
  });

  group('wrapTextEnvelope (spec C3 send rule)', () {
    test('always wraps plain text as `{t:text, b}`', () {
      final wrapped = wrapTextEnvelope('hi');
      expect(wrapped, '{"t":"text","b":"hi"}');
      final parsed = parseEnvelope(wrapped);
      expect(parsed.isText, isTrue);
      expect(parsed.text, 'hi');
      expect(parsed.reply, isNull);
    });

    test('includes the reply ref only when one is given', () {
      final ref = buildReplyRef(
        id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        username: 'alice',
        excerpt: 'the original body',
      );
      final wrapped = wrapTextEnvelope('reply body', ref);
      final parsed = parseEnvelope(wrapped);
      expect(parsed.text, 'reply body');
      expect(parsed.reply, ref);
    });
  });

  group('reply refs and excerpts (spec C4)', () {
    test('buildReplyRef keeps id, author username and excerpt', () {
      final ref = buildReplyRef(
        id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        username: 'bob',
        excerpt: 'short quote',
      );
      expect(ref, <String, String>{
        'id': 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        'u': 'bob',
        'e': 'short quote',
      });
    });

    test('excerpts up to 140 chars pass through untouched', () {
      final body = 'x' * 140;
      expect(excerptOf(body), body);
      expect(excerptOf(body).length, 140);
    });

    test('excerpts longer than 140 chars are truncated to 140', () {
      final excerpt = replyExcerptFor('y' * 300);
      expect(excerpt.length, 140);
      expect(excerpt, 'y' * 140);
    });

    test('media targets quote the file name', () {
      expect(
        replyExcerptFor('irrelevant', mediaName: 'holiday.png'),
        'holiday.png',
      );
    });

    test('an unnamed media target quotes "Attachment"', () {
      expect(replyExcerptFor('body', mediaName: ''), 'Attachment');
      expect(replyExcerptFor('body', mediaName: null), 'body');
    });
  });

  group('media captions and albums (item 11.1)', () {
    /// Valid primary descriptor as a decoded map (image/png, 12 bytes).
    Map<String, Object?> primaryDescriptor() => <String, Object?>{
      't': 'media',
      'v': 1,
      'fileId': '123e4567-e89b-42d3-a456-426614174000',
      'key': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      'iv': 'AAAAAAAAAAAAAAAA',
      'sha256': 'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=',
      'mime': 'image/png',
      'size': 12,
    };

    Map<String, Object?> extraDescriptor() => <String, Object?>{
      ...primaryDescriptor(),
      'fileId': '223e4567-e89b-42d3-a456-426614174000',
      'name': 'second.png',
    };

    ParsedEnvelope parseWith(Map<String, Object?> extra) {
      final merged = <String, Object?>{...primaryDescriptor(), ...extra};
      return parseEnvelope(jsonEncode(merged));
    }

    test('a valid caption and album ride the media envelope', () {
      final parsed = parseWith(<String, Object?>{
        'cap': 'hello',
        'al': <Object?>[extraDescriptor()],
      });
      expect(parsed.isMedia, isTrue);
      expect(parsed.mediaCap, 'hello');
      expect(parsed.mediaAlbum, hasLength(1));
      expect(parsed.mediaAlbum!.single.name, 'second.png');
      // A caption at the exact limit still parses.
      expect(
        parseWith(<String, Object?>{'cap': 'x' * maxCaptionLength}).mediaCap,
        'x' * maxCaptionLength,
      );
    });

    test('an oversized or non-string caption drops only that key', () {
      final tooLong = parseWith(
        <String, Object?>{'cap': 'x' * (maxCaptionLength + 1)},
      );
      expect(tooLong.mediaCap, isNull);
      expect(tooLong.media, isNotNull);

      final wrongType = parseWith(<String, Object?>{'cap': 42});
      expect(wrongType.mediaCap, isNull);
      expect(wrongType.media, isNotNull);
    });

    test('an empty or oversized album drops the key', () {
      expect(parseWith(<String, Object?>{'al': <Object?>[]}).mediaAlbum, isNull);
      final ten = parseWith(<String, Object?>{
        'al': List<Object?>.generate(
          maxAlbumAttachments,
          (_) => extraDescriptor(),
        ),
      });
      expect(ten.mediaAlbum, isNull);
      expect(ten.media, isNotNull);
    });

    test('one bad album entry drops the album but keeps the primary', () {
      final parsed = parseWith(<String, Object?>{
        'al': <Object?>[extraDescriptor(), <String, Object?>{'t': 'media'}],
      });
      expect(parsed.mediaAlbum, isNull);
      expect(parsed.media, isNotNull);
    });
  });

  // ── Item 15.1: burn-on-read (`burn` inside the encrypted envelope) ─────

  group('burn-on-read (item 15.1)', () {
    test('a valid delay rides the text envelope and survives parse', () {
      final parsed = parseEnvelope(wrapTextEnvelope('hi', null, null, 30));
      expect(parsed.isText, isTrue);
      expect(parsed.burnSeconds, 30);

      // The bounds themselves ride.
      expect(parseEnvelope(wrapTextEnvelope('a', null, null, 1)).burnSeconds, 1);
      expect(
        parseEnvelope(wrapTextEnvelope('a', null, null, 3600)).burnSeconds,
        3600,
      );
    });

    test('junk burns nothing but still renders (drop-never-reject)', () {
      const bad = <Object?>['30', 0, 3601, -5, 0.5, null, true];
      for (final value in bad) {
        final parsed = parseEnvelope(
          jsonEncode(<String, Object?>{'t': 'text', 'b': 'hi', 'burn': value}),
        );
        expect(
          parsed.isText,
          isTrue,
          reason: 'burn=$value must still render',
        );
        expect(
          parsed.burnSeconds,
          isNull,
          reason: 'burn=$value should drop the field',
        );
      }
    });

    test('absent burn parses to no field, and wrap omits out-of-range', () {
      expect(parseEnvelope(wrapTextEnvelope('hi')).burnSeconds, isNull);

      // A bad caller still sends the message (it simply never burns).
      for (final bad in <int?>[0, -1, 3601]) {
        final wrapped = wrapTextEnvelope('hi', null, null, bad);
        expect(
          jsonDecode(wrapped),
          isNot(contains('burn')),
          reason: 'burn=$bad must not be wrapped',
        );
        expect(parseEnvelope(wrapped).burnSeconds, isNull);
      }
    });
  });
}
