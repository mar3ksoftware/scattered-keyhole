import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;

import '../../state/audio_settings.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

Future<void> showAudioSettingsSheet(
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
    builder: (sheetContext) => AudioSettingsSheet(controller: controller),
  );
}

class AudioSettingsSheet extends StatefulWidget {
  const AudioSettingsSheet({super.key, required this.controller});

  final ChatController controller;

  @override
  State<AudioSettingsSheet> createState() => _AudioSettingsSheetState();
}

class _AudioSettingsSheetState extends State<AudioSettingsSheet> {
  List<webrtc.MediaDeviceInfo> _inputs = <webrtc.MediaDeviceInfo>[];
  List<webrtc.MediaDeviceInfo> _outputs = <webrtc.MediaDeviceInfo>[];

  @override
  void initState() {
    super.initState();
    _loadDevices();
  }

  Future<void> _loadDevices() async {
    try {
      final inputs = await webrtc.Helper.enumerateDevices('audioinput');
      final outputs = await webrtc.Helper.enumerateDevices('audiooutput');
      if (!mounted) return;
      setState(() {
        _inputs = inputs;
        _outputs = outputs;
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
              'Audio settings',
              key: Key('audio-settings-sheet'),
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            const Text('Call quality', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.textMuted)),
            const SizedBox(height: 6),
            SegmentedButton<AudioBitrate>(
              segments: const <ButtonSegment<AudioBitrate>>[
                ButtonSegment(value: AudioBitrate.voice, label: Text('Voice')),
                ButtonSegment(value: AudioBitrate.music, label: Text('Music')),
              ],
              selected: <AudioBitrate>{settings.bitrate},
              onSelectionChanged: (selection) {
                widget.controller.updateAudioSettings(settings.copyWith(bitrate: selection.first));
                setState(() {});
              },
            ),
            const SizedBox(height: 12),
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
            const SizedBox(height: 12),
            const Text('Devices', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.textMuted)),
            const SizedBox(height: 6),
            _DeviceDropdown(
              label: 'Microphone',
              value: settings.inputDeviceId,
              devices: _inputs,
              onChanged: (id) {
                widget.controller.updateAudioSettings(settings.copyWith(inputDeviceId: id, clearInput: id == null));
                setState(() {});
              },
            ),
            const SizedBox(height: 8),
            _DeviceDropdown(
              label: 'Speaker',
              value: settings.outputDeviceId,
              devices: _outputs,
              onChanged: null, // not supported on mobile
            ),
            const SizedBox(height: 4),
            const Text('Output device selection is not supported on this platform', style: TextStyle(fontSize: 11, color: AppColors.textMuted)),
          ],
        ),
      ),
    );
  }
}

class _DeviceDropdown extends StatelessWidget {
  const _DeviceDropdown({
    required this.label,
    required this.value,
    required this.devices,
    required this.onChanged,
  });

  final String label;
  final String? value;
  final List<webrtc.MediaDeviceInfo> devices;
  final void Function(String? id)? onChanged;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: const TextStyle(fontSize: 12, color: AppColors.textSecondary)),
        const SizedBox(height: 4),
        DropdownButtonFormField<String?>(
          initialValue: value,
          onChanged: onChanged,
          items: <DropdownMenuItem<String?>>[
            const DropdownMenuItem<String?>(value: null, child: Text('System default')),
            for (final d in devices)
              DropdownMenuItem<String?>(
                value: d.deviceId,
                child: Text(d.label.isEmpty ? d.deviceId : d.label),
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
