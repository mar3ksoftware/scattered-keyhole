// Fake SFU transport for group-call tests.
//
// The production LiveKit transport needs platform channels, so tests inject
// this fake factory instead and drive the room state directly.

import 'dart:typed_data';

import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;
import 'package:livekit_client/livekit_client.dart' as lk;
import 'package:scattered_keyhole/src/calls/sfu_transport.dart';

class FakeSfuTransport implements SfuTransport {
  final List<String> log = <String>[];
  bool connected = false;
  bool disposed = false;
  bool failConnect = false;

  final List<SfuParticipant> _participants = <SfuParticipant>[];

  @override
  void Function()? onChanged;

  @override
  void Function(String? userId)? onSpeaking;

  @override
  Future<void> connect(String url, String token) async {
    log.add('connect:$url:$token');
    if (failConnect) throw Exception('connect failed');
    connected = true;
  }

  @override
  List<SfuParticipant> get participants =>
      List<SfuParticipant>.unmodifiable(_participants);

  @override
  lk.VideoTrack? get localVideoTrack => null;

  @override
  webrtc.MediaStream? get localScreenStream => null;

  bool videoEnabled = true;

  @override
  Future<void> setVideoEnabled(bool enabled) async {
    videoEnabled = enabled;
    log.add('setVideoEnabled:$enabled');
  }

  bool microphoneEnabled = true;

  @override
  Future<void> setMicrophoneEnabled(bool enabled) async {
    microphoneEnabled = enabled;
    log.add('setMicrophoneEnabled:$enabled');
  }

  bool screenShareEnabled = false;

  @override
  Future<void> setScreenShareEnabled(bool enabled) async {
    if (failScreenShare) throw Exception('picker cancelled');
    screenShareEnabled = enabled;
    log.add('setScreenShareEnabled:$enabled');
  }

  /// When true, [setScreenShareEnabled] throws as a cancelled picker would.
  bool failScreenShare = false;

  /// Last device swap requested via [setInputDevice], as `kind:deviceId`.
  String? lastInputDevice;

  @override
  Future<bool> setInputDevice(String kind, String deviceId) async {
    lastInputDevice = '$kind:$deviceId';
    log.add('setInputDevice:$kind:$deviceId');
    return true;
  }

  /// Key registered via [setKey], for assertions.
  Uint8List? lastKey;

  @override
  Future<void> setKey(Uint8List key) async {
    lastKey = Uint8List.fromList(key);
    log.add('setKey:${key.length}');
  }

  @override
  Future<void> dispose() async {
    log.add('dispose');
    disposed = true;
  }

  /// Test driver: replaces the participant list and notifies the controller.
  void setParticipants(List<SfuParticipant> next) {
    _participants
      ..clear()
      ..addAll(next);
    onChanged?.call();
  }

  /// Test driver: reports the loudest speaker, as LiveKit levels would.
  void emitSpeaking(String? userId) {
    onSpeaking?.call(userId);
  }
}
