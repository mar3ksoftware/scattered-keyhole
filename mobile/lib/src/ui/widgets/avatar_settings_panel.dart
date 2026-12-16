// ── Avatar settings (item 10.1) ─────────────────────────────────────────────
//
// Settings > Account: avatar preview, choose/remove control and the privacy
// disclosure. Kept out of the settings sheet so it renders and tests on its
// own; the pipeline (crop/resize/re-encode/encrypt/upload) runs inside
// controller.setAvatar and failures surface through the app error banner.

import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'user_avatar.dart';

class AvatarSettingsPanel extends StatefulWidget {
  const AvatarSettingsPanel({super.key, required this.controller});

  final ChatController controller;

  @override
  State<AvatarSettingsPanel> createState() => _AvatarSettingsPanelState();
}

class _AvatarSettingsPanelState extends State<AvatarSettingsPanel> {
  Future<void> _choosePhoto() async {
    final picked = await FilePicker.pickFile(
      type: FileType.custom,
      allowedExtensions: const <String>['jpg', 'jpeg', 'png', 'webp'],
    );
    if (picked == null) return;
    final Uint8List bytes;
    try {
      bytes = await picked.readAsBytes();
    } on Exception {
      return;
    }
    await widget.controller.setAvatar(bytes);
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    final username = controller.me?.username ?? '';
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final hasAvatar =
            username.isNotEmpty && controller.avatarOf(username) != null;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                UserAvatar(source: controller, username: username, size: 56),
                const SizedBox(width: 12),
                const Expanded(
                  child: Text(
                    'Avatar',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            // Wrap (not Row): the buttons keep their natural size and
            // stack on narrow sheets instead of overflowing.
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton(
                  key: const Key('avatar-choose'),
                  onPressed: _choosePhoto,
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.accent,
                    foregroundColor: Colors.white,
                    textStyle: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  child: const Text('Choose photo'),
                ),
                OutlinedButton(
                  key: const Key('avatar-remove'),
                  onPressed:
                      hasAvatar
                          ? () => widget.controller.removeAvatar()
                          : null,
                  style: OutlinedButton.styleFrom(
                    textStyle: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  child: const Text('Remove avatar'),
                ),
              ],
            ),
            const SizedBox(height: 8),
            const Text(
              'Your avatar is encrypted on your device before upload. The '
              'server stores only an unreadable blob it cannot decrypt, and '
              'it never learns which image is yours. Contacts decrypt it '
              'with keys exchanged in chat. Avatars are off until you '
              'choose one.',
              style: TextStyle(fontSize: 12, color: AppColors.textMuted),
            ),
          ],
        );
      },
    );
  }
}
