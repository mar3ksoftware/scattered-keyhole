// ── Audio device routing ─────────────────────────────────────────────────
//
// Two different worlds pick devices here:
//
// * Calls (flutter_webrtc): desktop native exposes global
//   Helper.selectAudioInput/selectAudioOutput → SetRecordingDevice/
//   SetPlayoutDevice. The browser keeps deviceId constraints; mobile OSes
//   expose no public API, so both stay on their current paths.
// * Recordings (`record`): RecordConfig(device: InputDevice(id: ...)) does
//   real per-device routing on Linux (pactl) and the other record platforms.
//
// Device ids are implementation-specific per library: flutter_webrtc and
// record do not share an id space, so resolveRecordInputDevice bridges the
// two via the device label (both surface the OS device name).

import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as webrtc;
import 'package:record/record.dart';

import 'audio_settings.dart';

/// True on desktop native builds — the only platform where flutter_webrtc
/// offers per-device call routing.
bool get supportsWebRtcDeviceRouting =>
    !kIsWeb &&
    (Platform.isLinux || Platform.isMacOS || Platform.isWindows);

/// Routes the call's capture (mic) to [deviceId]; no-op elsewhere or when
/// the system default is selected.
Future<void> selectCallInputDevice(String? deviceId) async {
  if (!supportsWebRtcDeviceRouting ||
      deviceId == null ||
      deviceId.isEmpty) {
    return;
  }
  try {
    await webrtc.Helper.selectAudioInput(deviceId);
  } catch (_) {
    // Absent/unsupported device: keep the current routing, call stays alive.
  }
}

/// Routes call playback (speaker) to [deviceId]; no-op elsewhere or when
/// the system default is selected.
Future<void> selectCallOutputDevice(String? deviceId) async {
  if (!supportsWebRtcDeviceRouting ||
      deviceId == null ||
      deviceId.isEmpty) {
    return;
  }
  try {
    await webrtc.Helper.selectAudioOutput(deviceId);
  } catch (_) {
    // Best-effort, same as the input side.
  }
}

/// Constraints for the upcoming getUserMedia/applyConstraints: desktop
/// native routes the mic itself, everything else keeps the exact device.
Map<String, dynamic> constraintsFor(AudioSettings settings) =>
    buildAudioConstraints(
      settings,
      includeDeviceId: !supportsWebRtcDeviceRouting,
    );

/// Maps the web-style selected device id onto `record`'s InputDevice for
/// voice notes and the mic test. Returns null (platform default) when
/// nothing is selected or the device is gone.
Future<InputDevice?> resolveRecordInputDevice(
  AudioRecorder recorder,
  String? selectedId,
) async {
  if (selectedId == null || selectedId.isEmpty) return null;
  try {
    final recordDevices = await recorder.listInputDevices();
    for (final device in recordDevices) {
      if (device.id == selectedId) return device;
    }
    // Ids differ between the libraries — bridge via the label.
    String? label;
    try {
      final webrtcDevices = await webrtc.Helper.enumerateDevices('audioinput');
      for (final device in webrtcDevices) {
        if (device.deviceId == selectedId) {
          label = device.label;
          break;
        }
      }
    } catch (_) {
      return null;
    }
    if (label == null || label.trim().isEmpty) return null;
    final wanted = label.trim().toLowerCase();
    for (final device in recordDevices) {
      if (device.label.trim().toLowerCase() == wanted) return device;
    }
    return null;
  } catch (_) {
    // Enumeration denied or unsupported: fall back to the default mic.
    return null;
  }
}
