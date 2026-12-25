import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../../calls/call_hand.dart';
import '../../calls/call_transport.dart';
import '../../models/call.dart';
import '../theme/app_theme.dart';

/// Banner shown under the header while a 1:1 call is ringing.
///
/// Tapping elsewhere does not dismiss it: the only ways out are Accept or
/// Reject, matching the web client's call banner.
class IncomingCallBanner extends StatelessWidget {
  const IncomingCallBanner({
    super.key,
    required this.peerName,
    required this.onAccept,
    required this.onReject,
  });

  final String peerName;
  final VoidCallback onAccept;
  final VoidCallback onReject;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const Key('incoming-call-banner'),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
      decoration: const BoxDecoration(
        color: AppColors.surfaceGlass,
        border: Border(bottom: BorderSide(color: AppColors.border)),
      ),
      child: Row(
        children: [
          const Icon(Icons.call, size: 18, color: AppColors.accentSoft),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Incoming call from $peerName',
              key: const Key('incoming-call-label'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 13,
                color: AppColors.textSecondary,
              ),
            ),
          ),
          TextButton(
            key: const Key('accept-call'),
            onPressed: onAccept,
            child: const Text('Accept'),
          ),
          TextButton(
            key: const Key('reject-call'),
            onPressed: onReject,
            style: TextButton.styleFrom(foregroundColor: AppColors.dangerSoft),
            child: const Text('Reject'),
          ),
        ],
      ),
    );
  }
}

/// Full-height call surface covering the conversation while a call is
/// dialing or connected.
///
/// While `calling` there is no remote video yet, so the peer name and a
/// "Calling…" label take its place; the local preview and the End call
/// button are shown in both states.
class CallOverlay extends StatelessWidget {
  const CallOverlay({
    super.key,
    required this.state,
    required this.peerName,
    required this.transport,
    required this.onEnd,
    this.muted = false,
    this.onToggleMute,
    this.cameraOff = false,
    this.onToggleCamera,
    this.onPttDown,
    this.onPttUp,
    this.speakerOn = false,
    this.onToggleSpeaker,
    this.onDetails,
    this.onMinimize,
    this.localPreview,
    this.sharing = false,
    this.onToggleShare,
    this.hand,
    this.onToggleHand,
    this.onChat,
    this.peerSharing = false,
  });

  final CallState state;
  final String peerName;

  /// Live media handle; null only in tests that fake the transport.
  final CallTransport? transport;
  final VoidCallback onEnd;
  final bool muted;
  final VoidCallback? onToggleMute;

  /// Local camera state for the preview placeholder and the toggle label.
  final bool cameraOff;
  final VoidCallback? onToggleCamera;
  final VoidCallback? onPttDown;
  final VoidCallback? onPttUp;
  final bool speakerOn;
  final VoidCallback? onToggleSpeaker;
  final VoidCallback? onDetails;
  final VoidCallback? onMinimize;

  /// Re-bound local preview (camera ↔ screen while sharing); falls back to
  /// the transport's raw capture stream when null.
  final MediaStream? localPreview;

  /// Whether *we* are sharing (button label flips to "Stop sharing").
  final bool sharing;
  final VoidCallback? onToggleShare;

  /// Hand pair; null hides the raise-hand control.
  final CallHandPair? hand;
  final VoidCallback? onToggleHand;

  /// Opens the in-call chat bottom sheet.
  final VoidCallback? onChat;

  /// Whether the peer is sharing their screen (badge under the name).
  final bool peerSharing;

  @override
  Widget build(BuildContext context) {
    final connected = state == CallState.connected;
    return Material(
      key: const Key('call-overlay'),
      color: AppColors.background,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (connected)
            _CallVideo(
              stream: transport?.remoteStream,
              placeholder: _CallPlaceholder(
                label: peerName,
                detail: 'Waiting for video…',
                icon: Icons.person_outline,
              ),
            )
          else
            _CallPlaceholder(
              label: peerName,
              detail: 'Calling…',
              icon: Icons.person_outline,
            ),
          Positioned(
            top: 16,
            right: 16,
            child: _LocalPreview(
              stream: localPreview ?? transport?.localStream,
              cameraOff: cameraOff,
            ),
          ),
          if (onMinimize != null)
            Positioned(
              top: 16,
              left: 16,
              child: IconButton(
                key: const Key('minimize-call'),
                tooltip: 'Minimize',
                onPressed: onMinimize,
                icon: const Icon(Icons.minimize, size: 20, color: AppColors.textSecondary),
              ),
            ),
          if (connected)
            Positioned(
              top: 20,
              left: 56,
              right: 136,
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      peerName,
                      key: const Key('call-peer-name'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textPrimary,
                      ),
                    ),
                  ),
                  if (hand?.peer == true)
                    const Padding(
                      padding: EdgeInsets.only(left: 6),
                      child: Tooltip(
                        message: 'Hand raised',
                        child: Icon(
                          Icons.back_hand,
                          key: Key('call-peer-hand'),
                          size: 18,
                          color: AppColors.warning,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          if (connected && peerSharing)
            Positioned(
              top: 44,
              left: 56,
              right: 136,
              child: Text(
                '$peerName is sharing',
                key: const Key('call-peer-sharing'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 12,
                  color: AppColors.accentSoft,
                ),
              ),
            ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 40,
            child: Center(
              child: ElevatedButton.icon(
                key: const Key('end-call'),
                onPressed: onEnd,
                icon: const Icon(Icons.call_end, size: 20),
                label: const Text('End call'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.danger,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 24,
                    vertical: 14,
                  ),
                ),
              ),
            ),
          ),
          if (onToggleSpeaker != null)
            Positioned(
              left: 16,
              bottom: 144,
              child: TextButton(
                key: const Key('speaker-toggle'),
                onPressed: onToggleSpeaker,
                style: TextButton.styleFrom(foregroundColor: AppColors.textSecondary),
                child: Text(speakerOn ? 'Speaker on' : 'Speaker off'),
              ),
            ),
          if (onDetails != null)
            Positioned(
              left: 16,
              bottom: 192,
              child: TextButton(
                key: const Key('call-details'),
                onPressed: onDetails,
                style: TextButton.styleFrom(foregroundColor: AppColors.textSecondary),
                child: const Text('Details'),
              ),
            ),
          if (onToggleMute != null)
            Positioned(
              left: 16,
              bottom: 48,
              child: TextButton(
                key: const Key('mute-toggle'),
                onPressed: onToggleMute,
                style: TextButton.styleFrom(foregroundColor: AppColors.textSecondary),
                child: Text(muted ? 'Unmute mic' : 'Mute mic'),
              ),
            ),
          if (onToggleCamera != null)
            Positioned(
              left: 16,
              bottom: 96,
              child: TextButton(
                key: const Key('camera-toggle'),
                onPressed: onToggleCamera,
                style: TextButton.styleFrom(foregroundColor: AppColors.textSecondary),
                child: Text(cameraOff ? 'Camera on' : 'Camera off'),
              ),
            ),
          if (connected && onChat != null)
            Positioned(
              right: 16,
              bottom: 96,
              child: TextButton(
                key: const Key('call-chat'),
                onPressed: onChat,
                style: TextButton.styleFrom(
                  foregroundColor: AppColors.textSecondary,
                ),
                child: const Text('Chat'),
              ),
            ),
          if (connected && onToggleShare != null)
            Positioned(
              right: 16,
              bottom: 144,
              child: TextButton(
                key: const Key('call-share-toggle'),
                onPressed: onToggleShare,
                style: TextButton.styleFrom(
                  foregroundColor:
                      sharing ? AppColors.accentSoft : AppColors.textSecondary,
                ),
                child: Text(sharing ? 'Stop sharing' : 'Share screen'),
              ),
            ),
          if (connected && onToggleHand != null && hand != null)
            Positioned(
              right: 16,
              bottom: 192,
              child: TextButton(
                key: const Key('call-hand-toggle'),
                onPressed: onToggleHand,
                style: TextButton.styleFrom(
                  foregroundColor: hand?.self == true
                      ? AppColors.warning
                      : AppColors.textSecondary,
                ),
                child: Text(hand?.self == true ? 'Hand raised' : 'Raise hand'),
              ),
            ),
          if (onPttDown != null)
            Positioned(
              right: 16,
              bottom: 48,
              child: GestureDetector(
                onTapDown: (_) => onPttDown?.call(),
                onTapUp: (_) => onPttUp?.call(),
                onTapCancel: () => onPttUp?.call(),
                child: Container(
                  key: const Key('ptt-button'),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: BoxDecoration(
                    color: AppColors.surfaceAlt,
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: AppColors.border),
                  ),
                  child: const Text('Hold to talk', style: TextStyle(fontSize: 12)),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Corner preview of our own camera, mirrored like a selfie view.
///
/// While the camera is toggled off the tile switches to a labelled
/// placeholder instead of the (black) local track.
class _LocalPreview extends StatelessWidget {
  const _LocalPreview({required this.stream, this.cameraOff = false});

  final MediaStream? stream;
  final bool cameraOff;

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: SizedBox(
        width: 96,
        height: 128,
        child: ColoredBox(
          color: AppColors.surfaceAlt,
          child: cameraOff
              ? const _CameraOffPlaceholder()
              : _CallVideo(
                  stream: stream,
                  mirror: true,
                  placeholder: const Center(
                    child: Icon(
                      Icons.videocam_off_outlined,
                      size: 20,
                      color: AppColors.textMuted,
                    ),
                  ),
                ),
        ),
      ),
    );
  }
}

/// "Camera off" state shown in place of the local video tile.
class _CameraOffPlaceholder extends StatelessWidget {
  const _CameraOffPlaceholder();

  @override
  Widget build(BuildContext context) {
    return const Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.videocam_off_outlined,
            size: 22,
            color: AppColors.textMuted,
          ),
          SizedBox(height: 6),
          Text(
            'Camera off',
            key: Key('camera-off-label'),
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w500,
              color: AppColors.textMuted,
            ),
          ),
        ],
      ),
    );
  }
}

/// Centered status block used before any video is available.
class _CallPlaceholder extends StatelessWidget {
  const _CallPlaceholder({
    required this.label,
    required this.detail,
    required this.icon,
  });

  final String label;
  final String detail;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 88,
            height: 88,
            decoration: const BoxDecoration(
              color: AppColors.surfaceAlt,
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 40, color: AppColors.textSecondary),
          ),
          const SizedBox(height: 16),
          Text(
            label,
            key: const Key('call-peer-label'),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 18,
              fontWeight: FontWeight.w600,
              color: AppColors.textPrimary,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            detail,
            key: const Key('call-status-detail'),
            style: const TextStyle(
              fontSize: 13,
              color: AppColors.textMuted,
            ),
          ),
        ],
      ),
    );
  }
}

/// Renders [stream] once it exists, falling back to [placeholder] otherwise.
///
/// The renderer is created lazily: widget tests run without a WebRTC platform
/// channel and only ever pass a null stream.
class _CallVideo extends StatefulWidget {
  const _CallVideo({
    required this.stream,
    required this.placeholder,
    this.mirror = false,
  });

  final MediaStream? stream;
  final Widget placeholder;
  final bool mirror;

  @override
  State<_CallVideo> createState() => _CallVideoState();
}

class _CallVideoState extends State<_CallVideo> {
  RTCVideoRenderer? _renderer;
  bool _initialized = false;

  @override
  void initState() {
    super.initState();
    _bind();
  }

  @override
  void didUpdateWidget(covariant _CallVideo oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.stream, widget.stream)) _bind();
  }

  Future<void> _bind() async {
    final stream = widget.stream;
    if (stream == null) {
      final stale = _renderer;
      final wasInitialized = _initialized;
      _renderer = null;
      _initialized = false;
      if (stale != null) {
        // `srcObject=` throws on a renderer that never finished initialize().
        if (wasInitialized) stale.srcObject = null;
        try {
          await stale.dispose();
        } catch (_) {
          // Already gone — nothing to release.
        }
      }
      if (mounted) setState(() {});
      return;
    }

    final renderer = _renderer ?? RTCVideoRenderer();
    _renderer = renderer;
    try {
      if (!_initialized) {
        await renderer.initialize();
        _initialized = true;
      }
      renderer.srcObject = stream;
    } catch (_) {
      // No platform renderer available (denied permission, missing channel):
      // fall back to the placeholder instead of crashing the overlay.
      _renderer = null;
      _initialized = false;
      try {
        await renderer.dispose();
      } catch (_) {
        // Nothing to release.
      }
      if (mounted) setState(() {});
      return;
    }
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    final renderer = _renderer;
    final wasInitialized = _initialized;
    _renderer = null;
    _initialized = false;
    if (renderer != null) {
      // Never touch srcObject on a renderer that failed to initialize.
      if (wasInitialized) renderer.srcObject = null;
      unawaited(renderer.dispose());
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final renderer = _renderer;
    if (renderer == null) return widget.placeholder;
    return RTCVideoView(
      renderer,
      objectFit: RTCVideoViewObjectFit.RTCVideoViewObjectFitCover,
      mirror: widget.mirror,
      placeholderBuilder: (_) => widget.placeholder,
    );
  }
}
