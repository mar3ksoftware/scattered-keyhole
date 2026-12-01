import 'package:flutter/material.dart';

import '../../state/audio_settings.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

Future<void> showCallDetailsSheet(
  BuildContext context, {
  required ChatController controller,
  required String peerName,
}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => CallDetailsSheet(
      controller: controller,
      peerName: peerName,
    ),
  );
}

class CallDetailsSheet extends StatelessWidget {
  const CallDetailsSheet({
    super.key,
    required this.controller,
    required this.peerName,
  });

  final ChatController controller;
  final String peerName;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Call details',
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            _row('Peer', peerName),
            _row('Quality', controller.audioSettings.bitrate == AudioBitrate.music ? 'Music (128 kbps)' : 'Voice (32 kbps)'),
            _row('Microphone', controller.callMuted ? 'Muted' : 'Live'),
            _row('Speaker', controller.speakerOn ? 'On' : 'Off'),
            const SizedBox(height: 16),
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton(
                  onPressed: () {
                    controller.toggleCallMute();
                    Navigator.of(context).pop();
                  },
                  child: Text(controller.callMuted ? 'Unmute' : 'Mute'),
                ),
                const SizedBox(width: 8),
                TextButton(
                  onPressed: () {
                    controller.toggleSpeaker();
                    Navigator.of(context).pop();
                  },
                  child: Text(controller.speakerOn ? 'Speaker off' : 'Speaker on'),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: () {
                    controller.endCall();
                    Navigator.of(context).pop();
                  },
                  child: const Text('End call'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _row(String label, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: const TextStyle(fontSize: 13, color: AppColors.textMuted)),
          Text(value, style: const TextStyle(fontSize: 13, color: AppColors.textPrimary)),
        ],
      ),
    );
  }
}
