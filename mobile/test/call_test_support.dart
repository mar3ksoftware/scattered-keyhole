// Fake media transport shared by the call tests.
//
// Lives outside `lib/` on purpose: the production transport needs a WebRTC
// platform channel, which neither `flutter test` nor widget tests provide.

import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:scattered_keyhole/src/calls/call_transport.dart';
import 'package:scattered_keyhole/src/state/audio_settings.dart';

/// Track double: the abstract WebRTC track with every platform hook
/// stubbed, so share/hot-swap flows run without a platform channel.
class FakeMediaStreamTrack extends MediaStreamTrack {
  FakeMediaStreamTrack({this.kind = 'audio', this.id = 'fake-track'});

  @override
  final String kind;

  @override
  final String id;

  @override
  String get label => 'fake-$kind';

  @override
  bool enabled = true;

  @override
  bool? get muted => false;

  /// Set once [stop] runs (the OS share bar "ended" path uses it too).
  bool stopped = false;

  @override
  Future<void> stop() async {
    stopped = true;
  }

  @override
  @Deprecated('stubbed for tests')
  Future<void> dispose() async {
    stopped = true;
  }
}

/// Stream double carrying [FakeMediaStreamTrack]s; add/remove track are
/// in-memory only (the native mediaStream* calls never run in tests).
class FakeMediaStream extends MediaStream {
  FakeMediaStream({String id = 'fake-stream', String ownerTag = 'test'})
      : super(id, ownerTag);

  final List<MediaStreamTrack> tracks = <MediaStreamTrack>[];

  @override
  bool? get active => tracks.any(
        (t) => t is! FakeMediaStreamTrack || !t.stopped,
      );

  @override
  @Deprecated('stubbed for tests')
  Future<void> getMediaTracks() async {}

  @override
  Future<void> addTrack(MediaStreamTrack track, {bool addToNative = true}) async {
    tracks.add(track);
  }

  @override
  Future<void> removeTrack(MediaStreamTrack track,
      {bool removeFromNative = true}) async {
    tracks.remove(track);
  }

  @override
  List<MediaStreamTrack> getTracks() => List<MediaStreamTrack>.of(tracks);

  @override
  List<MediaStreamTrack> getAudioTracks() =>
      tracks.where((t) => t.kind == 'audio').toList();

  @override
  List<MediaStreamTrack> getVideoTracks() =>
      tracks.where((t) => t.kind == 'video').toList();
}

/// Records every transport step and lets tests drive the callbacks the real
/// peer connection would fire.
class FakeCallTransport implements CallTransport {
  /// Every method call, in order, as `name` or `name:detail`.
  final List<String> log = <String>[];

  /// SDP returned by [createOffer].
  String offerSdp = 'offer-sdp';

  /// SDP returned by [createAnswer].
  String answerSdp = 'answer-sdp';

  /// When true, [getUserMedia] throws as a denied permission would.
  bool denyMedia = false;

  /// Set once [close] runs.
  bool closed = false;

  void Function(String candidateJson)? _onIceCandidate;
  void Function()? _onTrack;
  void Function(String state)? _onConnectionStateChange;
  void Function(bool sharing)? _onShareState;
  bool Function()? _shareStateSnapshot;

  /// Last share state pushed over the (fake) `sk-share` channel.
  bool? lastSentShareState;

  /// When true, [getDisplayMedia] throws as a cancelled picker would.
  bool denyDisplayMedia = false;

  /// Stream returned by [getDisplayMedia] when sharing is allowed.
  MediaStream? displayStream;

  /// Track returned by [acquireCamera] on share stop.
  MediaStreamTrack? cameraTrack;

  /// Inbound audio level reported by [audioLevel].
  double remoteAudioLevel = 0;

  @override
  MediaStream? localStream;

  @override
  MediaStream? remoteStream;

  @override
  Future<void> getUserMedia({
    required bool audio,
    required bool video,
    Map<String, dynamic>? audioConstraints,
    Map<String, dynamic>? videoConstraints,
  }) async {
    log.add('getUserMedia:$audio:$video');
    if (videoConstraints != null) log.add('videoConstraints');
    if (denyMedia) throw Exception('permission denied');
  }

  @override
  Future<void> createPeerConnection({
    required void Function(String candidateJson) onIceCandidate,
    required void Function() onTrack,
    required void Function(String state) onConnectionStateChange,
    void Function(bool sharing)? onShareState,
    bool Function()? shareState,
  }) async {
    log.add('createPeerConnection');
    _onIceCandidate = onIceCandidate;
    _onTrack = onTrack;
    _onConnectionStateChange = onConnectionStateChange;
    _onShareState = onShareState;
    _shareStateSnapshot = shareState;
  }

  @override
  Future<MediaStream> getDisplayMedia() async {
    log.add('getDisplayMedia');
    if (denyDisplayMedia) throw Exception('picker cancelled');
    final stream = displayStream;
    if (stream == null) throw StateError('no display stream configured');
    return stream;
  }

  @override
  Future<MediaStreamTrack> acquireCamera({String? deviceId}) async {
    log.add(deviceId == null ? 'acquireCamera' : 'acquireCamera:$deviceId');
    final track = cameraTrack;
    if (track == null) throw StateError('no camera track configured');
    return track;
  }

  @override
  Future<void> replaceVideoTrack(MediaStreamTrack? track) async =>
      log.add(track == null ? 'replaceVideoTrack:null' : 'replaceVideoTrack');

  @override
  Future<void> replaceAudioTrack(MediaStreamTrack? track) async =>
      log.add(track == null ? 'replaceAudioTrack:null' : 'replaceAudioTrack');

  /// Track handed out by [acquireInputTrack]; null = platform default fake.
  MediaStreamTrack? acquiredTrack;

  /// When true, [acquireInputTrack] throws as a denied picker would.
  bool denyInputAcquire = false;

  @override
  Future<MediaStreamTrack> acquireInputTrack(String kind, String deviceId) async {
    log.add('acquireInputTrack:$kind:$deviceId');
    if (denyInputAcquire) throw Exception('permission denied');
    final track = acquiredTrack;
    if (track == null) throw StateError('no $kind track configured');
    return track;
  }

  @override
  void sendShareState(bool sharing) {
    lastSentShareState = sharing;
    log.add('sendShareState:$sharing');
  }

  @override
  Future<double> audioLevel() async => remoteAudioLevel;

  @override
  Future<void> addTracks({MediaStream? stream}) async =>
      log.add(stream == null ? 'addTracks' : 'addTracks:shared');

  @override
  Future<void> applyBitrate(AudioBitrate bitrate) async =>
      log.add('applyBitrate:${bitrate.name}');

  bool micEnabled = true;

  @override
  void setMicEnabled(bool enabled) {
    micEnabled = enabled;
    log.add('setMicEnabled:$enabled');
  }

  bool videoEnabled = true;

  @override
  void setVideoEnabled(bool enabled) {
    videoEnabled = enabled;
    log.add('setVideoEnabled:$enabled');
  }

  @override
  Future<String> createOffer() async {
    log.add('createOffer');
    return offerSdp;
  }

  @override
  Future<String> createAnswer() async {
    log.add('createAnswer');
    return answerSdp;
  }

  @override
  Future<void> setLocalDescription(String type, String sdp) async =>
      log.add('setLocalDescription:$type:$sdp');

  @override
  Future<void> setRemoteDescription(String type, String sdp) async =>
      log.add('setRemoteDescription:$type:$sdp');

  @override
  Future<void> addIceCandidate(String candidateJson) async =>
      log.add('addIceCandidate:$candidateJson');

  @override
  Future<void> close() async {
    log.add('close');
    closed = true;
  }

  // ── Test drivers ───────────────────────────────────────────────────────

  /// Fires a local ICE candidate, as the peer connection would.
  void emitIceCandidate(String candidateJson) {
    _onIceCandidate?.call(candidateJson);
  }

  /// Reports a connection state change.
  void emitConnectionState(String state) {
    _onConnectionStateChange?.call(state);
  }

  /// Reports the arrival of a remote track.
  void emitTrack() {
    _onTrack?.call();
  }

  /// Delivers a peer's share badge, as the `sk-share` channel would.
  void emitShareState(bool sharing) {
    _onShareState?.call(sharing);
  }

  /// Re-sends our snapshot, as the channel does when it opens.
  void emitShareChannelOpen() {
    final snapshot = _shareStateSnapshot;
    if (snapshot != null) sendShareState(snapshot());
  }
}
