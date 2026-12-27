import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'avatar_settings_panel.dart';
import 'devices_sheet.dart';

/// Unified settings entry point for mobile (Discord-like).
///
/// Consolidates account, audio and privacy settings into one bottom sheet
/// with tab navigation, so users don't have to hunt for separate menus.
Future<void> showMobileSettingsSheet(
  BuildContext context, {
  required ChatController controller,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => MobileSettingsSheet(controller: controller),
  );
}

class MobileSettingsSheet extends StatefulWidget {
  const MobileSettingsSheet({super.key, required this.controller});

  final ChatController controller;

  @override
  State<MobileSettingsSheet> createState() => _MobileSettingsSheetState();
}

class _MobileSettingsSheetState extends State<MobileSettingsSheet> {
  int _tab = 0;
  List<webrtc.MediaDeviceInfo> _microphones = <webrtc.MediaDeviceInfo>[];
  List<webrtc.MediaDeviceInfo> _cameras = <webrtc.MediaDeviceInfo>[];

  @override
  void initState() {
    super.initState();
    _loadDevices();
  }

  /// Labels fill in only after a permission grant; enumeration itself can
  /// fail (no platform channel in tests) — the pickers then stay empty.
  Future<void> _loadDevices() async {
    try {
      final microphones = await webrtc.Helper.enumerateDevices('audioinput');
      final cameras = await webrtc.Helper.enumerateDevices('videoinput');
      if (!mounted) return;
      setState(() {
        _microphones = microphones;
        _cameras = cameras;
      });
    } catch (_) {
      // Enumeration can fail without permission.
    }
  }

  @override
  Widget build(BuildContext context) {
    final settings = widget.controller.audioSettings;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Settings',
              key: Key('mobile-settings-sheet'),
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            // Tab bar (wraps so four tabs fit narrow test surfaces too)
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                _Tab(label: 'Account', selected: _tab == 0, onTap: () => setState(() => _tab = 0)),
                _Tab(label: 'Audio', selected: _tab == 1, onTap: () => setState(() => _tab = 1)),
                _Tab(label: 'Privacy', selected: _tab == 2, onTap: () => setState(() => _tab = 2)),
                _Tab(label: 'Devices', selected: _tab == 3, onTap: () => setState(() => _tab = 3)),
              ],
            ),
            const SizedBox(height: 16),
            if (_tab == 0) ...[
              Text('Signed in as ${widget.controller.me?.username ?? "guest"}',
                  style: const TextStyle(fontSize: 13, color: AppColors.textSecondary)),
              const SizedBox(height: 8),
              const Text('Use the profile editor to change your display name and status.',
                  style: TextStyle(fontSize: 12, color: AppColors.textMuted)),
              const SizedBox(height: 16),
              AvatarSettingsPanel(controller: widget.controller),
            ],
            if (_tab == 1) ...[
              Text('Bitrate: ${settings.bitrate.name}', style: const TextStyle(fontSize: 13, color: AppColors.textSecondary)),
              const SizedBox(height: 8),
              SwitchListTile(
                title: const Text('Echo cancellation'),
                value: settings.echoCancellation,
                onChanged: (v) {
                  widget.controller.updateAudioSettings(settings.copyWith(echoCancellation: v));
                  setState(() {});
                },
              ),
              SwitchListTile(
                title: const Text('Noise suppression'),
                value: settings.noiseSuppression,
                onChanged: (v) {
                  widget.controller.updateAudioSettings(settings.copyWith(noiseSuppression: v));
                  setState(() {});
                },
              ),
              SwitchListTile(
                title: const Text('Auto gain control'),
                value: settings.autoGainControl,
                onChanged: (v) {
                  widget.controller.updateAudioSettings(settings.copyWith(autoGainControl: v));
                  setState(() {});
                },
              ),
              // Item 13, decision 6: device hot-swap is local-only — the
              // selection persists and is replaceTrack-ed into a live call.
              const SizedBox(height: 12),
              const Text(
                'Audio devices',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textMuted,
                ),
              ),
              const SizedBox(height: 6),
              _DevicePicker(
                label: 'Microphone',
                key: const Key('microphone-picker'),
                value: settings.inputDeviceId,
                devices: _microphones,
                onChanged: (id) {
                  unawaited(widget.controller.setInputDevice('audio', id));
                  setState(() {});
                },
              ),
              const SizedBox(height: 8),
              _DevicePicker(
                label: 'Camera',
                key: const Key('camera-picker'),
                value: settings.cameraDeviceId,
                devices: _cameras,
                onChanged: (id) {
                  unawaited(widget.controller.setInputDevice('video', id));
                  setState(() {});
                },
              ),
            ],
            if (_tab == 2) ...[
              const Text('Privacy & data', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: AppColors.textPrimary)),
              const SizedBox(height: 8),
              const Text('Messages are end-to-end encrypted. Ephemeral rooms leave no trace. Persistent rooms store ciphertext only (opt-in, host-controlled).',
                  style: TextStyle(fontSize: 12, color: AppColors.textMuted)),
              const SizedBox(height: 12),
              SwitchListTile(
                key: const Key('privacy-mode'),
                title: const Text('Privacy mode (this device)'),
                subtitle: const Text(
                  'When on, conversations without a timer disappear after 24 hours - text, images, voice notes and video clips included. You can still pick another timer per conversation. Turn it off to keep messages by default.',
                ),
                value: widget.controller.privacyOnly,
                onChanged: (v) {
                  widget.controller.setPrivacyOnly(v);
                  setState(() {});
                },
              ),
              SwitchListTile(
                title: const Text('Mute all notifications'),
                value: widget.controller.notifMuted,
                onChanged: (v) {
                  widget.controller.setNotifMuted(v);
                  setState(() {});
                },
              ),
              // Item 12.4: device-local block list — never synced.
              const SizedBox(height: 12),
              ListenableBuilder(
                listenable: widget.controller,
                builder: (context, _) {
                  final blocked = widget.controller.blocked;
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Expanded(
                            child: Text(
                              'Blocked users (this device)',
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: AppColors.textPrimary,
                              ),
                            ),
                          ),
                          Text(
                            '${blocked.length}',
                            style: const TextStyle(
                              fontSize: 12,
                              color: AppColors.textMuted,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      const Text(
                        'Stored only here — the server never learns who you block. '
                        'Blocked senders are dropped on arrival.',
                        style: TextStyle(fontSize: 12, color: AppColors.textMuted),
                      ),
                      if (blocked.isNotEmpty)
                        for (final name in blocked)
                          Row(
                            key: Key('blocked-$name'),
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Expanded(
                                child: Text(
                                  name,
                                  style: const TextStyle(
                                    fontSize: 13,
                                    color: AppColors.textBody,
                                  ),
                                ),
                              ),
                              TextButton(
                                onPressed: () =>
                                    widget.controller.unblockUser(name),
                                child: const Text('Unblock'),
                              ),
                            ],
                          ),
                    ],
                  );
                },
              ),
            ],
            if (_tab == 3) DevicesSheet(controller: widget.controller),
          ],
        ),
      ),
    );
  }
}

/// Dropdown for one input device (Item 13); null = platform default.
class _DevicePicker extends StatelessWidget {
  const _DevicePicker({
    super.key,
    required this.label,
    required this.value,
    required this.devices,
    required this.onChanged,
  });

  final String label;
  final String? value;
  final List<webrtc.MediaDeviceInfo> devices;
  final void Function(String? id) onChanged;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: const TextStyle(fontSize: 12, color: AppColors.textSecondary),
        ),
        const SizedBox(height: 4),
        DropdownButtonFormField<String?>(
          initialValue: value,
          onChanged: onChanged,
          items: <DropdownMenuItem<String?>>[
            const DropdownMenuItem<String?>(
              value: null,
              child: Text('System default'),
            ),
            for (final d in devices)
              DropdownMenuItem<String?>(
                value: d.deviceId,
                child: Text(
                  d.label.isEmpty ? d.deviceId : d.label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
          ],
          decoration: const InputDecoration(
            border: OutlineInputBorder(),
            contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          ),
        ),
      ],
    );
  }
}

class _Tab extends StatelessWidget {
  const _Tab({required this.label, required this.selected, required this.onTap});

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? AppColors.accentTint : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: selected ? AppColors.accentSoft : AppColors.border),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w500,
            color: selected ? AppColors.accentSoft : AppColors.textSecondary,
          ),
        ),
      ),
    );
  }
}
