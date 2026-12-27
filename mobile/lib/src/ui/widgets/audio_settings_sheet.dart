import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;
import 'package:record/record.dart';

import '../../state/audio_devices.dart';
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
  final AudioRecorder _recorder = AudioRecorder();
  final AudioPlayer _player = AudioPlayer();
  double _micLevel = 0;
  bool _testingMic = false;
  bool _testingSpeaker = false;
  bool _pollingLevel = false;

  @override
  void initState() {
    super.initState();
    _loadDevices();
    _startLevelPolling();
  }

  void _startLevelPolling() {
    _pollingLevel = true;
    Future<void>.microtask(() async {
      while (_pollingLevel && mounted) {
        try {
          final amp = await _recorder.getAmplitude();
          final sample = (amp.current / -10).clamp(0.0, 1.0);
          if (mounted) {
            setState(() => _micLevel = smoothMicLevel(_micLevel, sample));
          }
        } catch (_) {}
        await Future<void>.delayed(const Duration(milliseconds: 200));
      }
    });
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
  void dispose() {
    _pollingLevel = false;
    _recorder.dispose();
    _player.dispose();
    super.dispose();
  }

  Future<void> _testMicrophone() async {
    if (_testingMic) return;
    setState(() => _testingMic = true);
    try {
      final path = '/tmp/mic_test.m4a';
      final device = await resolveRecordInputDevice(
        _recorder,
        widget.controller.audioSettings.inputDeviceId,
      );
      await _recorder.start(RecordConfig(device: device), path: path);
      await Future<void>.delayed(const Duration(seconds: 2));
      await _recorder.stop();
      await _player.play(DeviceFileSource(path));
    } catch (_) {
      // Best-effort.
    } finally {
      if (mounted) setState(() => _testingMic = false);
    }
  }

  Future<void> _testSpeaker() async {
    if (_testingSpeaker) return;
    setState(() => _testingSpeaker = true);
    try {
      // Generate a 0.5s 440 Hz sine wave as a WAV file in memory.
      const sampleRate = 44100;
      const duration = 0.5;
      final numSamples = (sampleRate * duration).toInt();
      final samples = List<int>.filled(numSamples, 0);
      for (var i = 0; i < numSamples; i++) {
        final t = i / sampleRate;
        final value = (32767 * 0.3 * math.sin(t * 440 * 2 * math.pi)).round();
        samples[i] = value;
      }
      // Build WAV header (44 bytes) + 16-bit PCM data.
      final data = Uint8List(44 + numSamples * 2);
      final bd = ByteData.view(data.buffer);
      // RIFF header
      data[0] = 0x52; data[1] = 0x49; data[2] = 0x46; data[3] = 0x46; // 'RIFF'
      bd.setUint32(4, 36 + numSamples * 2, Endian.little);
      data[8] = 0x57; data[9] = 0x41; data[10] = 0x56; data[11] = 0x45; // 'WAVE'
      data[12] = 0x66; data[13] = 0x6D; data[14] = 0x74; data[15] = 0x20; // 'fmt '
      bd.setUint32(16, 16, Endian.little);
      bd.setUint16(20, 1, Endian.little); // PCM
      bd.setUint16(22, 1, Endian.little); // mono
      bd.setUint32(24, sampleRate, Endian.little);
      bd.setUint32(28, sampleRate * 2, Endian.little);
      bd.setUint16(32, 2, Endian.little);
      bd.setUint16(34, 16, Endian.little);
      data[36] = 0x64; data[37] = 0x61; data[38] = 0x74; data[39] = 0x61; // 'data'
      bd.setUint32(40, numSamples * 2, Endian.little);
      for (var i = 0; i < numSamples; i++) {
        bd.setInt16(44 + i * 2, samples[i], Endian.little);
      }
      await _player.play(BytesSource(data, mimeType: 'audio/wav'));
      await Future<void>.delayed(const Duration(milliseconds: 600));
    } catch (_) {
      // Best-effort.
    } finally {
      if (mounted) setState(() => _testingSpeaker = false);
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
            const Text('Audio devices', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.textMuted)),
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
              onChanged: supportsWebRtcDeviceRouting
                  ? (id) {
                      unawaited(selectCallOutputDevice(id));
                      widget.controller.updateAudioSettings(
                        settings.copyWith(
                          outputDeviceId: id,
                          clearOutput: id == null,
                        ),
                      );
                      setState(() {});
                    }
                  : null,
            ),
            if (!supportsWebRtcDeviceRouting) ...[
              const SizedBox(height: 4),
              const Text(
                'Output device selection is not supported on this platform',
                style: TextStyle(fontSize: 11, color: AppColors.textMuted),
              ),
            ],
            const SizedBox(height: 12),
            const Text('Test audio', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.textMuted)),
            const SizedBox(height: 6),
            const Text('Microphone level', style: TextStyle(fontSize: 11, color: AppColors.textSecondary)),
            const SizedBox(height: 4),
            LinearProgressIndicator(value: _micLevel),
            const SizedBox(height: 8),
            Row(
              children: [
                ElevatedButton(
                  onPressed: _testingMic ? null : _testMicrophone,
                  child: Text(_testingMic ? 'Recording...' : 'Test mic (2s)'),
                ),
                const SizedBox(width: 8),
                ElevatedButton(
                  onPressed: _testingSpeaker ? null : _testSpeaker,
                  child: Text(_testingSpeaker ? 'Playing...' : 'Test speaker'),
                ),
              ],
            ),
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
