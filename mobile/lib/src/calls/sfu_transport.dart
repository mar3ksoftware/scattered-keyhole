// ── SFU group call transport ──────────────────────────────────────────────
//
// Group rooms whose topology is `sfu` do not use peer-to-peer mesh links: the
// server hands out short-lived LiveKit credentials and the client joins a
// media room where the SFU forwards tracks. The controller talks to that room
// through this interface so widget tests never need the platform channels the
// LiveKit SDK opens.

import 'dart:typed_data';

import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;
import 'package:livekit_client/livekit_client.dart' as lk;

import 'speaker.dart';

/// One remote participant of an SFU room, reduced to what the call surface
/// renders (name plus the subscribed camera/screen tracks, when there are
/// any).
class SfuParticipant {
  const SfuParticipant({
    required this.identity,
    required this.name,
    this.videoTrack,
    this.screenTrack,
  });

  final String identity;
  final String name;
  final lk.VideoTrack? videoTrack;

  /// Subscribed screen-share track — renders as its own tile (Item 13).
  final lk.VideoTrack? screenTrack;
}

/// Narrow view of a LiveKit room.
abstract interface class SfuTransport {
  /// Fires whenever the participant list or any subscribed track changes.
  void Function()? get onChanged;
  set onChanged(void Function()? value);

  /// Fires with the loudest room speaker's userId (or null) — LiveKit's own
  /// levels drive the speaker ring. Client-side only, nothing on the wire.
  void Function(String? userId)? get onSpeaking;
  set onSpeaking(void Function(String? userId)? value);

  /// Joins the room described by [url] and [token] and publishes our mic and
  /// camera. Throws when the connection or capture fails.
  Future<void> connect(String url, String token);

  /// Remote participants, in the order the SDK reports them.
  List<SfuParticipant> get participants;

  /// Our own camera track for the corner preview, when publishing succeeded.
  lk.VideoTrack? get localVideoTrack;

  /// Our own screen-share stream while sharing; null otherwise (Item 13).
  webrtc.MediaStream? get localScreenStream;

  /// Publishes (true) or unpublishes (false) our camera so peers stop
  /// receiving video while the camera is off.
  Future<void> setVideoEnabled(bool enabled);

  /// Publishes or mutes our microphone (control-bar mute, Item 13).
  Future<void> setMicrophoneEnabled(bool enabled);

  /// Swaps to the chosen input device (Item 13, decision 6). The Dart SDK
  /// exposes no `switchActiveDevice`, so the track is re-published with the
  /// device id in its capture options — a brief mute, still no wire signal.
  /// Returns false when the room is down or the platform refuses.
  Future<bool> setInputDevice(String kind, String deviceId);

  /// Starts or stops our screen share as a native LiveKit publication
  /// (Item 13). Throws when the platform denies the picker — the caller
  /// treats that as a cancelled picker, not an error.
  Future<void> setScreenShareEnabled(bool enabled);

  /// Registers the SFrame shared key for this call (Item 13, decision 4).
  /// The provider keeps one active key; the adoption rule (strictly smaller
  /// generator) is what prevents split-brain.
  Future<void> setKey(Uint8List key);

  /// Leaves the room and releases every SDK resource.
  Future<void> dispose();
}

/// Builds the production transport; tests inject a fake factory instead.
SfuTransport defaultSfuTransport() => LiveKitSfuTransport();

/// [SfuTransport] backed by `livekit_client`.
class LiveKitSfuTransport implements SfuTransport {
  lk.Room? _room;
  lk.EventsListener<lk.RoomEvent>? _listener;
  lk.BaseKeyProvider? _keyProvider;
  final Map<String, lk.RemoteParticipant> _remotes =
      <String, lk.RemoteParticipant>{};

  @override
  void Function()? onChanged;

  @override
  void Function(String? userId)? onSpeaking;

  /// Builds the SFrame key provider for one call.
  ///
  /// The web client's `ExternalE2EEKeyProvider` derives keys with **HKDF**;
  /// the native factory defaults to PBKDF2, which would silently disagree
  /// across platforms (same 32 key bytes, different AES keys). Forcing HKDF
  /// keeps both sides on the SDK's cross-platform derivation; salt and key
  /// size stay at the SDK defaults both platforms share.
  static Future<lk.BaseKeyProvider> _createKeyProvider() async {
    final options = webrtc.KeyProviderOptions(
      sharedKey: true,
      ratchetSalt: Uint8List.fromList('LKFrameEncryptionKey'.codeUnits),
      ratchetWindowSize: 16,
      keyDerivationAlgorithm: webrtc.KeyDerivationAlgorithm.kHKDF,
    );
    final provider =
        await webrtc.frameCryptorFactory.createDefaultKeyProvider(options);
    return lk.BaseKeyProvider(provider, options);
  }

  @override
  Future<void> connect(String url, String token) async {
    final keyProvider = await _createKeyProvider();
    _keyProvider = keyProvider;
    final room = lk.Room(
      roomOptions: lk.RoomOptions(
        e2eeOptions: lk.E2EEOptions(keyProvider: keyProvider),
      ),
    );
    _room = room;

    final listener = room.createListener();
    _listener = listener;
    listener.on<lk.ParticipantConnectedEvent>((event) {
      _remotes[event.participant.identity] = event.participant;
      onChanged?.call();
    });
    listener.on<lk.ParticipantDisconnectedEvent>((event) {
      _remotes.remove(event.participant.identity);
      onChanged?.call();
    });
    // Subscription changes arrive separately from participant changes; both
    // can bring a new video tile into the surface.
    listener.on<lk.TrackSubscribedEvent>((_) => onChanged?.call());
    listener.on<lk.TrackUnsubscribedEvent>((_) => onChanged?.call());
    // Item 13: LiveKit's own levels drive the speaker ring (decision 5).
    listener.on<lk.ActiveSpeakersChangedEvent>((event) {
      final levels = <String, double>{};
      for (final participant in event.speakers) {
        levels[participant.identity] = participant.audioLevel;
      }
      onSpeaking?.call(pickActiveSpeaker(levels));
    });

    await room.connect(url, token);
    // Flip to encrypted publishing BEFORE the first tracks go up; a failure
    // degrades to unencrypted media (the frozen banner already discloses
    // that this server forwards call media).
    try {
      await room.setE2EEEnabled(true);
    } catch (_) {
      // E2EE stack unavailable on this platform — banner-only fallback.
    }
    for (final participant in room.remoteParticipants.values) {
      _remotes[participant.identity] = participant;
    }
    await room.localParticipant?.setMicrophoneEnabled(true);
    await room.localParticipant?.setCameraEnabled(true);
    onChanged?.call();
  }

  @override
  List<SfuParticipant> get participants {
    return <SfuParticipant>[
      for (final participant in _remotes.values)
        SfuParticipant(
          identity: participant.identity,
          name: participant.name.isEmpty
              ? participant.identity
              : participant.name,
          videoTrack: _firstTrack(participant, lk.TrackSource.camera),
          screenTrack: _firstTrack(participant, lk.TrackSource.screenShareVideo),
        ),
    ];
  }

  @override
  lk.VideoTrack? get localVideoTrack {
    final local = _room?.localParticipant;
    if (local == null) return null;
    return _firstTrack(local, lk.TrackSource.camera);
  }

  @override
  webrtc.MediaStream? get localScreenStream {
    final local = _room?.localParticipant;
    if (local == null) return null;
    return _firstTrack(local, lk.TrackSource.screenShareVideo)?.mediaStream;
  }

  @override
  Future<void> setVideoEnabled(bool enabled) async {
    final local = _room?.localParticipant;
    if (local == null) return;
    try {
      await local.setCameraEnabled(enabled);
    } catch (_) {
      // Best-effort; a rejected toggle leaves the last published state.
    }
  }

  @override
  Future<void> setMicrophoneEnabled(bool enabled) async {
    final local = _room?.localParticipant;
    if (local == null) return;
    try {
      await local.setMicrophoneEnabled(enabled);
    } catch (_) {
      // Best-effort; a rejected toggle leaves the last published state.
    }
  }

  @override
  Future<bool> setInputDevice(String kind, String deviceId) async {
    final local = _room?.localParticipant;
    if (local == null) return false;
    try {
      if (kind == 'audio') {
        await local.setMicrophoneEnabled(false);
        await local.setMicrophoneEnabled(
          true,
          audioCaptureOptions: lk.AudioCaptureOptions(
            deviceId: deviceId.isEmpty ? null : deviceId,
          ),
        );
      } else {
        await local.setCameraEnabled(false);
        await local.setCameraEnabled(
          true,
          cameraCaptureOptions: lk.CameraCaptureOptions(
            deviceId: deviceId.isEmpty ? null : deviceId,
          ),
        );
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<void> setScreenShareEnabled(bool enabled) async {
    final local = _room?.localParticipant;
    if (local == null) {
      throw StateError('SFU room is not connected');
    }
    // Screen audio stays off — mirrors the web client's `{audio: false}`.
    await local.setScreenShareEnabled(enabled, captureScreenAudio: false);
  }

  @override
  Future<void> setKey(Uint8List key) async {
    final provider = _keyProvider;
    if (provider == null) {
      throw StateError('SFU room is not connected');
    }
    // The web client feeds the raw 32 bytes to its provider; Dart's
    // `setSharedKey(String)` stores `codeUnits`, so a Latin-1 string of the
    // same bytes reaches the native provider identically.
    await provider.setSharedKey(String.fromCharCodes(key));
  }

  /// First subscribed track of [source] — camera and screen share render as
  /// separate tiles (Item 13).
  static lk.VideoTrack? _firstTrack(
    lk.Participant<dynamic> participant,
    lk.TrackSource source,
  ) {
    for (final publication in participant.videoTrackPublications) {
      if (publication.source != source) continue;
      final track = publication.track;
      if (track is lk.VideoTrack) return track;
    }
    return null;
  }

  @override
  Future<void> dispose() async {
    final listener = _listener;
    _listener = null;
    if (listener != null) {
      try {
        await listener.dispose();
      } catch (_) {
        // A listener already torn down needs no further cleanup.
      }
    }
    final room = _room;
    _room = null;
    _remotes.clear();
    _keyProvider = null;
    if (room == null) return;
    try {
      await room.disconnect();
    } catch (_) {
      // The engine may already be closed after a network drop.
    }
    try {
      await room.dispose();
    } catch (_) {
      // Disposal is best-effort; nothing user-visible depends on it.
    }
  }
}
