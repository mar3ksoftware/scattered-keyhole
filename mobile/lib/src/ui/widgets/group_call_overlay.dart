import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:livekit_client/livekit_client.dart' as lk;

import '../../calls/call_transport.dart';
import '../../calls/sfu_transport.dart';
import '../../models/group_call.dart';
import '../theme/app_theme.dart';

/// Full-height surface shown while a group call is joining or active.
///
/// Mesh calls render one peer connection per participant; SFU calls render
/// the tracks the LiveKit room reports. Both paths fall back to a name-only
/// placeholder until a video track exists, which also keeps widget tests free
/// of platform channels.
class GroupCallOverlay extends StatelessWidget {
  const GroupCallOverlay({
    super.key,
    required this.state,
    required this.topology,
    required this.participants,
    required this.transportFor,
    required this.localStream,
    required this.sfu,
    required this.onLeave,
    this.onInvite,
    this.cameraOff = false,
    this.onToggleCamera,
    this.muted = false,
    this.onToggleMute,
    this.sharing = false,
    this.onToggleShare,
    this.handRaised = false,
    this.onToggleHand,
    this.onChat,
    this.hands = const <String, bool>{},
    this.speakingUserId,
    this.peerSharing = const <String, bool>{},
  });

  final GroupCallState state;
  final String topology;
  final List<GroupCallParticipant> participants;

  /// Mesh peer transport for [userId]; null for SFU rooms.
  final CallTransport? Function(String userId) transportFor;

  /// Shared capture stream for the local preview (mesh).
  final MediaStream? localStream;

  /// Live SFU room for `sfu`-topology calls; null for mesh.
  final SfuTransport? sfu;

  final VoidCallback onLeave;
  final VoidCallback? onInvite;

  /// Local camera state for the preview placeholder and the toggle button.
  final bool cameraOff;
  final VoidCallback? onToggleCamera;

  /// Control-bar mute state (shared with the 1:1 mute flag).
  final bool muted;
  final VoidCallback? onToggleMute;

  /// Whether we are sharing (button flips to "Stop sharing").
  final bool sharing;
  final VoidCallback? onToggleShare;

  /// Our raised-hand state; the badge rides [hands].
  final bool handRaised;
  final VoidCallback? onToggleHand;

  /// Opens the in-call chat bottom sheet.
  final VoidCallback? onChat;

  /// Raised hands keyed by wire userId (roster + relays).
  final Map<String, bool> hands;

  /// Loudest speaker (LiveKit levels / stats polling) — rings their tile.
  final String? speakingUserId;

  /// Mesh peers currently sharing, keyed by wire userId (badges).
  final Map<String, bool> peerSharing;

  @override
  Widget build(BuildContext context) {
    final joining = state == GroupCallState.joining;
    final count = participants.length + 1;
    return Material(
      key: const Key('group-call-overlay'),
      color: AppColors.background,
      child: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              child: Row(
                children: [
                  const Icon(
                    Icons.groups_outlined,
                    size: 20,
                    color: AppColors.accentSoft,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      joining ? 'Joining group call…' : 'Group call · $count',
                      key: const Key('group-call-status'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textPrimary,
                      ),
                    ),
                  ),
                  _LocalPreview(
                    stream: localStream,
                    sfu: sfu,
                    cameraOff: cameraOff,
                  ),
                ],
              ),
            ),
            if (topology == CallTopology.sfu)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Text(
                  'SFU room — this server forwards call media (less private than mesh).',
                  key: const Key('sfu-disclosure'),
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.textMuted,
                  ),
                ),
              ),
            Expanded(
              child: participants.isEmpty
                  ? Center(
                      child: Text(
                        joining
                            ? 'Waiting for the server…'
                            : 'Waiting for others to join…',
                        key: const Key('group-call-empty'),
                        style: const TextStyle(
                          fontSize: 13,
                          color: AppColors.textMuted,
                        ),
                      ),
                    )
                  : Builder(
                      builder: (context) {
                        final entries = _tileEntries();
                        return GridView.builder(
                          padding: const EdgeInsets.all(12),
                          gridDelegate:
                              const SliverGridDelegateWithFixedCrossAxisCount(
                            crossAxisCount: 2,
                            mainAxisSpacing: 8,
                            crossAxisSpacing: 8,
                            childAspectRatio: 0.8,
                          ),
                          itemCount: entries.length,
                          itemBuilder: (context, index) {
                            final entry = entries[index];
                            final participant = entry.participant;
                            return _GroupTile(
                              participant: participant,
                              stream: entry.screen
                                  ? null
                                  : transportFor(participant.userId)
                                      ?.remoteStream,
                              videoTrack: entry.screen
                                  ? entry.screenTrack
                                  : _sfuTrackFor(participant.userId),
                              isScreen: entry.screen,
                              handRaised:
                                  hands[participant.userId] == true,
                              speaking:
                                  speakingUserId == participant.userId,
                              sharingBadge: !entry.screen &&
                                  peerSharing[participant.userId] == true,
                            );
                          },
                        );
                      },
                    ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Wrap(
                      alignment: WrapAlignment.center,
                      runSpacing: 4,
                      children: [
                        if (onToggleMute != null)
                          _ControlToggle(
                            key: const Key('group-mute-toggle'),
                            icon: muted ? Icons.mic_off : Icons.mic,
                            label: muted ? 'Unmute' : 'Mute',
                            active: muted,
                            activeColor: AppColors.dangerSoft,
                            onPressed: onToggleMute,
                          ),
                        if (onToggleCamera != null)
                          _ControlToggle(
                            key: const Key('group-camera-toggle'),
                            icon: cameraOff
                                ? Icons.videocam_off_outlined
                                : Icons.videocam_outlined,
                            label: cameraOff ? 'Camera on' : 'Camera off',
                            active: !cameraOff,
                            onPressed: onToggleCamera,
                          ),
                        if (onToggleShare != null)
                          _ControlToggle(
                            key: const Key('group-share-toggle'),
                            icon: Icons.screen_share_outlined,
                            label: sharing ? 'Stop sharing' : 'Share screen',
                            active: sharing,
                            activeColor: AppColors.accentSoft,
                            onPressed: onToggleShare,
                          ),
                        if (onToggleHand != null)
                          _ControlToggle(
                            key: const Key('group-hand-toggle'),
                            icon: Icons.back_hand,
                            label: handRaised ? 'Hand raised' : 'Raise hand',
                            active: handRaised,
                            activeColor: AppColors.warning,
                            onPressed: onToggleHand,
                          ),
                        if (onChat != null)
                          _ControlToggle(
                            key: const Key('group-chat'),
                            icon: Icons.chat_bubble_outline,
                            label: 'Chat',
                            active: false,
                            onPressed: onChat,
                          ),
                      ],
                    ),
                  ),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (onInvite != null)
                        Padding(
                          padding: const EdgeInsets.only(right: 12),
                          child: ElevatedButton.icon(
                            key: const Key('invite-group-call'),
                            onPressed: onInvite,
                            icon: const Icon(Icons.person_add, size: 20),
                            label: const Text('Invite'),
                            style: ElevatedButton.styleFrom(
                              backgroundColor: AppColors.surfaceAlt,
                              foregroundColor: AppColors.textPrimary,
                              padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 14),
                            ),
                          ),
                        ),
                      ElevatedButton.icon(
                        key: const Key('leave-group-call-overlay'),
                        onPressed: onLeave,
                        icon: const Icon(Icons.call_end, size: 20),
                        label: const Text('Leave call'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.danger,
                          foregroundColor: Colors.white,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 24,
                            vertical: 14,
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  lk.VideoTrack? _sfuTrackFor(String identity) {
    final room = sfu;
    if (room == null) return null;
    for (final participant in room.participants) {
      if (participant.identity == identity) return participant.videoTrack;
    }
    return null;
  }

  /// SFU screen-share track of [identity], when the peer is sharing — it
  /// renders as its own dedicated tile (Item 13, decision 2).
  lk.VideoTrack? _sfuScreenFor(String identity) {
    final room = sfu;
    if (room == null) return null;
    for (final participant in room.participants) {
      if (participant.identity == identity) return participant.screenTrack;
    }
    return null;
  }

  /// Camera tile per participant, plus an extra screen tile for each SFU
  /// peer that is sharing their screen.
  List<_TileEntry> _tileEntries() {
    final entries = <_TileEntry>[];
    for (final participant in participants) {
      entries.add(_TileEntry(participant: participant));
      final screenTrack = _sfuScreenFor(participant.userId);
      if (screenTrack != null) {
        entries.add(_TileEntry(
          participant: participant,
          screen: true,
          screenTrack: screenTrack,
        ));
      }
    }
    return entries;
  }
}

/// One grid tile: a participant's camera (or their SFU screen share).
class _TileEntry {
  const _TileEntry({
    required this.participant,
    this.screen = false,
    this.screenTrack,
  });

  final GroupCallParticipant participant;
  final bool screen;
  final lk.VideoTrack? screenTrack;
}

/// One remote tile: video when available, name-only placeholder otherwise.
///
/// Item 13 overlays: a pulsing emerald ring on the active speaker, a hand
/// badge while the peer is raised, and an "X is sharing" badge on camera
/// tiles whose peer is sharing (the SFU screen tile itself needs none).
class _GroupTile extends StatelessWidget {
  const _GroupTile({
    required this.participant,
    required this.stream,
    required this.videoTrack,
    this.isScreen = false,
    this.handRaised = false,
    this.speaking = false,
    this.sharingBadge = false,
  });

  final GroupCallParticipant participant;
  final MediaStream? stream;
  final lk.VideoTrack? videoTrack;

  /// True for the dedicated SFU screen-share tile.
  final bool isScreen;
  final bool handRaised;
  final bool speaking;
  final bool sharingBadge;

  @override
  Widget build(BuildContext context) {
    final track = videoTrack;
    final tile = ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: ColoredBox(
        color: AppColors.surfaceAlt,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (track != null)
              lk.VideoTrackRenderer(
                track,
                fit: lk.VideoViewFit.cover,
                placeholderBuilder: (_) => const SizedBox.shrink(),
              )
            else
              _StreamView(
                stream: stream,
                placeholder: Center(
                  child: Container(
                    width: 56,
                    height: 56,
                    decoration: const BoxDecoration(
                      color: AppColors.surface,
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      Icons.person_outline,
                      size: 28,
                      color: AppColors.textSecondary,
                    ),
                  ),
                ),
              ),
            if (sharingBadge)
              Positioned(
                top: 6,
                left: 6,
                right: 6,
                child: Container(
                  key: Key('group-sharing-${participant.userId}'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                  decoration: BoxDecoration(
                    color: AppColors.surfaceGlass,
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(
                    '${participant.username} is sharing',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w500,
                      color: AppColors.accentSoft,
                    ),
                  ),
                ),
              ),
            if (handRaised)
              Positioned(
                top: 6,
                right: 6,
                child: Tooltip(
                  message: 'Hand raised',
                  child: Icon(
                    Icons.back_hand,
                    key: Key('group-hand-${participant.userId}'),
                    size: 16,
                    color: AppColors.warning,
                  ),
                ),
              ),
            Positioned(
              left: 8,
              right: 8,
              bottom: 8,
              child: Text(
                isScreen
                    ? '${participant.username} · screen'
                    : participant.username,
                key: isScreen
                    ? Key('group-screen-${participant.userId}')
                    : Key('group-participant-${participant.userId}'),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w500,
                  color: AppColors.textPrimary,
                ),
              ),
            ),
          ],
        ),
      ),
    );
    return _SpeakerRing(active: speaking, child: tile);
  }
}

/// Emerald ring with a subtle pulse around the loudest speaker's tile
/// (Item 13, decision 5 — client-side analysis only, nothing on the wire).
class _SpeakerRing extends StatefulWidget {
  const _SpeakerRing({required this.active, required this.child});

  final bool active;
  final Widget child;

  @override
  State<_SpeakerRing> createState() => _SpeakerRingState();
}

class _SpeakerRingState extends State<_SpeakerRing>
    with SingleTickerProviderStateMixin {
  static const Color _emerald = Color(0xFF10B981);
  AnimationController? _pulse;

  @override
  void initState() {
    super.initState();
    _sync();
  }

  @override
  void didUpdateWidget(covariant _SpeakerRing oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active) _sync();
  }

  void _sync() {
    if (widget.active) {
      _pulse ??= AnimationController(
        vsync: this,
        duration: const Duration(milliseconds: 900),
      )..repeat();
    } else {
      _pulse?.dispose();
      _pulse = null;
    }
  }

  @override
  void dispose() {
    _pulse?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.active) return widget.child;
    final pulse = _pulse;
    if (pulse == null) return widget.child;
    return AnimatedBuilder(
      animation: pulse,
      builder: (context, child) {
        // 0.55..1.0 opacity: a glow that breathes without being loud.
        final t = 0.55 + 0.45 * pulse.value;
        return Container(
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: _emerald.withValues(alpha: t), width: 2),
            boxShadow: [
              BoxShadow(
                color: _emerald.withValues(alpha: 0.35 * t),
                blurRadius: 8,
              ),
            ],
          ),
          child: child,
        );
      },
      child: widget.child,
    );
  }
}

/// Compact icon+label control used in the group call control bar; the
/// [active] state tints it so every toggle's state stays visible.
class _ControlToggle extends StatelessWidget {
  const _ControlToggle({
    super.key,
    required this.icon,
    required this.label,
    required this.active,
    this.onPressed,
    this.activeColor = AppColors.accentSoft,
  });

  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback? onPressed;
  final Color activeColor;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onPressed,
      borderRadius: BorderRadius.circular(8),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              icon,
              size: 20,
              color: active ? activeColor : AppColors.textSecondary,
            ),
            const SizedBox(height: 2),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 9,
                color: active ? activeColor : AppColors.textSecondary,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Corner preview of our own camera for the active call.
class _LocalPreview extends StatelessWidget {
  const _LocalPreview({
    required this.stream,
    required this.sfu,
    this.cameraOff = false,
  });

  final MediaStream? stream;
  final SfuTransport? sfu;
  final bool cameraOff;

  @override
  Widget build(BuildContext context) {
    final track = sfu?.localVideoTrack;
    return ClipRRect(
      borderRadius: BorderRadius.circular(10),
      child: SizedBox(
        width: 72,
        height: 96,
        child: ColoredBox(
          color: AppColors.surfaceAlt,
          child: cameraOff
              ? const Center(
                  child: Icon(
                    Icons.videocam_off_outlined,
                    size: 18,
                    color: AppColors.textMuted,
                  ),
                )
              : track != null
              ? lk.VideoTrackRenderer(
                  track,
                  fit: lk.VideoViewFit.cover,
                  mirrorMode: lk.VideoViewMirrorMode.mirror,
                  placeholderBuilder: (_) => const SizedBox.shrink(),
                )
              : _StreamView(
                  stream: stream,
                  mirror: true,
                  placeholder: const Center(
                    child: Icon(
                      Icons.videocam_off_outlined,
                      size: 18,
                      color: AppColors.textMuted,
                    ),
                  ),
                ),
        ),
      ),
    );
  }
}

/// Renders [stream] once it exists, falling back to [placeholder] otherwise.
class _StreamView extends StatefulWidget {
  const _StreamView({
    required this.stream,
    required this.placeholder,
    this.mirror = false,
  });

  final MediaStream? stream;
  final Widget placeholder;
  final bool mirror;

  @override
  State<_StreamView> createState() => _StreamViewState();
}

class _StreamViewState extends State<_StreamView> {
  RTCVideoRenderer? _renderer;
  bool _initialized = false;

  @override
  void initState() {
    super.initState();
    _bind();
  }

  @override
  void didUpdateWidget(covariant _StreamView oldWidget) {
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
