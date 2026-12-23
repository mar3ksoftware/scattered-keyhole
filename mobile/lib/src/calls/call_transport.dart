// ── Call media transport ──────────────────────────────────────────────────
//
// The controller drives the WebRTC handshake through this narrow interface so
// its signaling logic stays testable: `flutter_webrtc` needs a real platform
// channel (and thus a device) that widget tests do not have. The production
// implementation lives at the bottom of this file; tests substitute a fake.

import 'dart:convert';

// Prefixed: `WebRtcCallTransport` implements a method named
// `createPeerConnection`, which would otherwise shadow the package's
// top-level helper of the same name.
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;

import '../state/audio_settings.dart';

/// Data-channel label for the mesh share badge (Item 13). Created before
/// the first offer so the SDP carries the SCTP m-line from the start — no
/// renegotiation, and zero server knowledge of share state.
const String shareChannelLabel = 'sk-share';

/// Decodes one `sk-share` frame (`{t:'share', v:bool}`); null when the
/// payload is malformed (a bad frame must never break the call).
bool? decodeShareFrame(String raw) {
  try {
    final parsed = jsonDecode(raw);
    if (parsed is! Map<String, dynamic>) return null;
    if (parsed['t'] != 'share') return null;
    final value = parsed['v'];
    if (value is! bool) return null;
    return value;
  } catch (_) {
    return null;
  }
}

/// One peer connection plus its local capture stream.
///
/// Every method mirrors the corresponding step of the web client's
/// `frontend/src/lib/calls.ts` helpers, with SDP and ICE candidates crossing
/// the boundary as plain strings (the wire format).
abstract interface class CallTransport {
  /// Opens the microphone and camera. Throws when the platform denies
  /// access; the controller turns that into a user-visible error.
  ///
  /// [audioConstraints] overrides the bare `audio: true` flag with device and
  /// DSP choices when supplied (roadmap 8c). Null keeps the default.
  Future<void> getUserMedia({
    required bool audio,
    required bool video,
    Map<String, dynamic>? audioConstraints,
    Map<String, dynamic>? videoConstraints,
  });

  /// Creates the peer connection and wires its events.
  ///
  /// [onIceCandidate] receives `JSON.stringify`-shaped candidate JSON,
  /// [onTrack] fires once a remote track lands, and
  /// [onConnectionStateChange] reports `connected`, `disconnected`, `failed`
  /// or `closed`.
  ///
  /// Item 13: [onShareState] delivers the peer's screen-share badge over the
  /// `sk-share` data channel (pure P2P — the server never sees share state);
  /// [shareState] is the snapshot re-sent when that channel opens so a late
  /// receiver learns the state that changed before it was listening.
  Future<void> createPeerConnection({
    required void Function(String candidateJson) onIceCandidate,
    required void Function() onTrack,
    required void Function(String state) onConnectionStateChange,
    void Function(bool sharing)? onShareState,
    bool Function()? shareState,
  });

  /// Captures the screen for a mesh share (Item 13). Throws when the
  /// platform denies access or the user cancels the picker — the caller
  /// treats that as a cancel, not an error.
  Future<webrtc.MediaStream> getDisplayMedia();

  /// Re-acquires the camera after a share stops and merges the fresh track
  /// into the capture stream (a stopped track can never be reused).
  /// [deviceId] pins the re-acquire to the camera chosen in audio settings
  /// (Item 13, decision 6); null keeps the platform default.
  Future<webrtc.MediaStreamTrack> acquireCamera({String? deviceId});

  /// Swaps the video sender's track ([null] to clear) — same kind, same
  /// m-line, so zero renegotiation on the frozen signaling wire.
  Future<void> replaceVideoTrack(webrtc.MediaStreamTrack? track);

  /// Swaps the audio sender's track ([null] to clear) — device hot-swap
  /// (Item 13, decision 6: local replaceTrack, no wire).
  Future<void> replaceAudioTrack(webrtc.MediaStreamTrack? track);

  /// Acquires a fresh track from the chosen input device ([deviceId] empty
  /// = platform default); sibling tracks of the temp stream are stopped so
  /// nothing lingers. Throws when the platform denies access.
  Future<webrtc.MediaStreamTrack> acquireInputTrack(
    String kind,
    String deviceId,
  );

  /// Sends our share state over the `sk-share` channel; a channel that is
  /// not open yet simply drops the frame (the state is re-sent on open).
  void sendShareState(bool sharing);

  /// Inbound audio level of the remote peer (0..1), or 0 when the platform
  /// reports nothing — drives the mesh speaker ring (decision 5).
  Future<double> audioLevel();

  /// Adds every local track to the peer connection.
  ///
  /// [stream] overrides the transport's own capture stream; group calls
  /// capture once and share that stream across every peer connection.
  Future<void> addTracks({webrtc.MediaStream? stream});

  /// Applies the Opus bitrate ceiling to the live audio sender (8c).
  Future<void> applyBitrate(AudioBitrate bitrate);

  /// Enables or disables the local microphone track (mute toggle / PTT).
  void setMicEnabled(bool enabled);

  /// Enables or disables the local camera track (camera toggle). The track
  /// keeps streaming black frames while disabled so the peer connection
  /// stays intact.
  void setVideoEnabled(bool enabled);

  /// Creates a local offer and returns its SDP.
  Future<String> createOffer();

  /// Creates a local answer and returns its SDP.
  Future<String> createAnswer();

  /// Applies the local description (`offer` or `answer`).
  Future<void> setLocalDescription(String type, String sdp);

  /// Applies the remote description (`offer` or `answer`).
  Future<void> setRemoteDescription(String type, String sdp);

  /// Adds a remote ICE candidate given in wire (JSON string) form.
  Future<void> addIceCandidate(String candidateJson);

  /// Closes the peer connection and stops the local capture tracks.
  Future<void> close();

  /// Local capture stream, available after [getUserMedia].
  webrtc.MediaStream? get localStream;

  /// Stream carrying the peer's tracks, available after the first
  /// [createPeerConnection] `onTrack` event.
  webrtc.MediaStream? get remoteStream;
}

/// Production [CallTransport] backed by `flutter_webrtc`.
class WebRtcCallTransport implements CallTransport {
  /// The single STUN server both clients use (see `calls.ts`).
  static const String _stunUrl = 'stun:stun.l.google.com:19302';

  webrtc.RTCPeerConnection? _pc;
  webrtc.MediaStream? _localStream;
  webrtc.MediaStream? _remoteStream;
  webrtc.RTCDataChannel? _shareChannel;
  void Function(bool sharing)? _onShareState;
  bool Function()? _shareStateSnapshot;

  @override
  webrtc.MediaStream? get localStream => _localStream;

  @override
  webrtc.MediaStream? get remoteStream => _remoteStream;

  @override
  Future<void> getUserMedia({
    required bool audio,
    required bool video,
    Map<String, dynamic>? audioConstraints,
    Map<String, dynamic>? videoConstraints,
  }) async {
    final audioValue = audio
        ? (audioConstraints ?? true)
        : false;
    final videoValue = video
        ? (videoConstraints ?? true)
        : false;
    _localStream =
        await webrtc.navigator.mediaDevices.getUserMedia(<String, dynamic>{
      'audio': audioValue,
      'video': videoValue,
    });
  }

  @override
  Future<void> createPeerConnection({
    required void Function(String candidateJson) onIceCandidate,
    required void Function() onTrack,
    required void Function(String state) onConnectionStateChange,
    void Function(bool sharing)? onShareState,
    bool Function()? shareState,
  }) async {
    final pc = await webrtc.createPeerConnection(<String, dynamic>{
      'iceServers': <Map<String, dynamic>>[
        <String, dynamic>{'urls': _stunUrl},
      ],
    });

    pc.onIceCandidate = (candidate) {
      // The platform reports an empty candidate once gathering finishes; the
      // web client filters those out and so do we.
      final value = candidate.candidate;
      if (value == null || value.isEmpty) return;
      onIceCandidate(jsonEncode(candidate.toMap()));
    };
    pc.onTrack = (event) {
      if (event.streams.isEmpty) return;
      _remoteStream = event.streams.first;
      onTrack();
    };
    pc.onConnectionState = (state) {
      onConnectionStateChange(_connectionStateName(state));
    };

    // Item 13: the share-badge channel is created BEFORE the first offer so
    // the SDP carries the SCTP m-line from the start (mirrors calls.ts).
    _onShareState = onShareState;
    _shareStateSnapshot = shareState;
    final channel = await pc.createDataChannel(
      shareChannelLabel,
      webrtc.RTCDataChannelInit(),
    );
    _shareChannel = channel;
    channel.onDataChannelState = (state) {
      if (state != webrtc.RTCDataChannelState.RTCDataChannelOpen) return;
      final snapshot = _shareStateSnapshot;
      if (snapshot == null) return;
      sendShareState(snapshot());
    };
    channel.onMessage = _handleShareMessage;
    pc.onDataChannel = (incoming) {
      if (incoming.label != shareChannelLabel) return;
      incoming.onMessage = _handleShareMessage;
    };

    _pc = pc;
  }

  /// Decodes one `sk-share` frame (`{t:'share', v:bool}`) and drops
  /// anything malformed so a bad frame can never break the call.
  void _handleShareMessage(webrtc.RTCDataChannelMessage message) {
    if (message.isBinary) return;
    final sharing = decodeShareFrame(message.text);
    if (sharing != null) _onShareState?.call(sharing);
  }

  @override
  void sendShareState(bool sharing) {
    final channel = _shareChannel;
    if (channel == null ||
        channel.state != webrtc.RTCDataChannelState.RTCDataChannelOpen) {
      return;
    }
    try {
      channel.send(
        webrtc.RTCDataChannelMessage(
          jsonEncode(<String, Object>{'t': 'share', 'v': sharing}),
        ),
      );
    } catch (_) {
      // Channel closed between the check and the send.
    }
  }

  @override
  Future<webrtc.MediaStream> getDisplayMedia() {
    return webrtc.navigator.mediaDevices.getDisplayMedia(<String, dynamic>{
      'video': true,
    });
  }

  @override
  Future<webrtc.MediaStreamTrack> acquireCamera({String? deviceId}) async {
    final dynamic videoValue = deviceId == null || deviceId.isEmpty
        ? true
        : <String, dynamic>{
            'deviceId': <String, dynamic>{'exact': deviceId},
          };
    final temp = await webrtc.navigator.mediaDevices.getUserMedia(
      <String, dynamic>{'audio': false, 'video': videoValue},
    );
    final track = temp.getVideoTracks().firstOrNull;
    if (track == null) {
      throw StateError('Camera returned no video track');
    }
    final existing = _localStream;
    if (existing == null) {
      _localStream = temp;
    } else {
      // Keep the capture stream identity (and its audio track) intact —
      // the fresh camera joins it instead of replacing it.
      await existing.addTrack(track);
    }
    return track;
  }

  @override
  Future<void> replaceVideoTrack(webrtc.MediaStreamTrack? track) async {
    final pc = _pc;
    if (pc == null) return;
    final senders = await pc.getSenders();
    for (final sender in senders) {
      if (sender.track?.kind != 'video') continue;
      await sender.replaceTrack(track);
      return;
    }
  }

  @override
  Future<void> replaceAudioTrack(webrtc.MediaStreamTrack? track) async {
    final pc = _pc;
    if (pc == null) return;
    final senders = await pc.getSenders();
    for (final sender in senders) {
      if (sender.track?.kind != 'audio') continue;
      await sender.replaceTrack(track);
      return;
    }
  }

  @override
  Future<webrtc.MediaStreamTrack> acquireInputTrack(
    String kind,
    String deviceId,
  ) async {
    final dynamic value = deviceId.isEmpty
        ? true
        : <String, dynamic>{
            'deviceId': <String, dynamic>{'exact': deviceId},
          };
    final stream = await webrtc.navigator.mediaDevices
        .getUserMedia(<String, dynamic>{kind: value});
    final tracks =
        kind == 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
    final track = tracks.firstOrNull;
    if (track == null) {
      for (final other in stream.getTracks()) {
        try {
          await other.stop();
        } catch (_) {
          // Nothing to release.
        }
      }
      throw StateError('no $kind track acquired');
    }
    for (final other in stream.getTracks()) {
      if (identical(other, track)) continue;
      try {
        await other.stop();
      } catch (_) {
        // A sibling that already ended needs no stop.
      }
    }
    return track;
  }

  @override
  Future<double> audioLevel() async {
    final pc = _pc;
    if (pc == null) return 0;
    try {
      final reports = await pc.getStats();
      for (final report in reports) {
        if (report.type != 'inbound-rtp') continue;
        final kind = report.values['kind'] ?? report.values['mediaType'];
        if (kind != 'audio') continue;
        final level = report.values['audioLevel'];
        if (level is num) return level.clamp(0.0, 1.0).toDouble();
      }
    } catch (_) {
      // Platforms that reject getStats degrade to no speaker ring.
    }
    return 0;
  }

  @override
  Future<void> addTracks({webrtc.MediaStream? stream}) async {
    final pc = _pc;
    final source = stream ?? _localStream;
    if (pc == null || source == null) return;
    for (final track in source.getTracks()) {
      await pc.addTrack(track, source);
    }
  }

  @override
  void setMicEnabled(bool enabled) {
    final stream = _localStream;
    if (stream == null) return;
    for (final track in stream.getAudioTracks()) {
      track.enabled = enabled;
    }
  }

  @override
  void setVideoEnabled(bool enabled) {
    final stream = _localStream;
    if (stream == null) return;
    for (final track in stream.getVideoTracks()) {
      track.enabled = enabled;
    }
  }

  @override
  Future<void> applyBitrate(AudioBitrate bitrate) async {
    final pc = _pc;
    if (pc == null) return;
    final bps = bitrate == AudioBitrate.music ? 128000 : 32000;
    final senders = await pc.getSenders();
    for (final sender in senders) {
      if (sender.track?.kind != 'audio') continue;
      try {
        final params = sender.parameters;
        final encodings = params.encodings ?? <webrtc.RTCRtpEncoding>[];
        if (encodings.isEmpty) {
          encodings.add(webrtc.RTCRtpEncoding());
        }
        for (final encoding in encodings) {
          encoding.maxBitrate = bps;
        }
        params.encodings = encodings;
        await sender.setParameters(params);
      } catch (_) {
        // Best-effort; platforms differ in setParameters support.
      }
    }
  }

  @override
  Future<String> createOffer() async {
    final offer = await _requirePc().createOffer();
    return offer.sdp ?? '';
  }

  @override
  Future<String> createAnswer() async {
    final answer = await _requirePc().createAnswer();
    return answer.sdp ?? '';
  }

  @override
  Future<void> setLocalDescription(String type, String sdp) async {
    await _requirePc()
        .setLocalDescription(webrtc.RTCSessionDescription(sdp, type));
  }

  @override
  Future<void> setRemoteDescription(String type, String sdp) async {
    await _requirePc()
        .setRemoteDescription(webrtc.RTCSessionDescription(sdp, type));
  }

  @override
  Future<void> addIceCandidate(String candidateJson) async {
    final decoded = jsonDecode(candidateJson);
    if (decoded is! Map) return;
    final map = Map<String, dynamic>.from(decoded);
    final candidate = map['candidate'];
    if (candidate is! String || candidate.isEmpty) return;
    final sdpMid = map['sdpMid'];
    final sdpMLineIndex = map['sdpMLineIndex'];
    await _requirePc().addCandidate(
      webrtc.RTCIceCandidate(
        candidate,
        sdpMid is String ? sdpMid : null,
        sdpMLineIndex is num ? sdpMLineIndex.toInt() : null,
      ),
    );
  }

  @override
  Future<void> close() async {
    final pc = _pc;
    _pc = null;
    _shareChannel = null;
    _onShareState = null;
    _shareStateSnapshot = null;
    if (pc != null) {
      try {
        await pc.close();
      } catch (_) {
        // The platform may already have torn the connection down; the tracks
        // below still need stopping.
      }
    }
    final stream = _localStream;
    _localStream = null;
    if (stream != null) {
      for (final track in stream.getTracks()) {
        try {
          await track.stop();
        } catch (_) {
          // A track that already ended needs no further cleanup.
        }
      }
    }
    _remoteStream = null;
  }

  webrtc.RTCPeerConnection _requirePc() {
    final pc = _pc;
    if (pc == null) {
      throw StateError('Peer connection is not initialised');
    }
    return pc;
  }

  /// Maps the platform enum onto the web `RTCPeerConnectionState` strings.
  static String _connectionStateName(webrtc.RTCPeerConnectionState state) {
    switch (state) {
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateConnected:
        return 'connected';
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateDisconnected:
        return 'disconnected';
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateFailed:
        return 'failed';
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateClosed:
        return 'closed';
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateNew:
        return 'new';
      case webrtc.RTCPeerConnectionState.RTCPeerConnectionStateConnecting:
        return 'connecting';
    }
  }
}
