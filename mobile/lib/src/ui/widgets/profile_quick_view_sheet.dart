import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'report_dialog.dart';

Future<void> showProfileQuickViewSheet(
  BuildContext context, {
  required ChatController controller,
  required String username,
}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => ProfileQuickViewSheet(
      controller: controller,
      username: username,
    ),
  );
}

class ProfileQuickViewSheet extends StatelessWidget {
  const ProfileQuickViewSheet({
    super.key,
    required this.controller,
    required this.username,
  });

  final ChatController controller;
  final String username;

  @override
  Widget build(BuildContext context) {
    final profile = controller.profileFor(username);
    final online = controller.users.any((u) => u.username == username);
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 48,
                  height: 48,
                  decoration: BoxDecoration(
                    color: AppColors.accentTint,
                    shape: BoxShape.circle,
                  ),
                  child: Center(
                    child: Text(
                      username.isEmpty ? '?' : username[0].toUpperCase(),
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w600,
                        color: AppColors.accentSoft,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        profile?.displayName ?? username,
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      Text(
                        username,
                        style: const TextStyle(
                          fontSize: 12,
                          color: AppColors.textMuted,
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  width: 10,
                  height: 10,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: online ? AppColors.online : AppColors.textMuted,
                  ),
                ),
              ],
            ),
            if (profile?.status != null && (profile!.status ?? '').isNotEmpty) ...[
              const SizedBox(height: 12),
              Text(
                profile.status!,
                style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
              ),
            ],
            const SizedBox(height: 16),
            Text(
              online ? 'Online' : 'Offline',
              style: TextStyle(
                fontSize: 12,
                color: online ? AppColors.online : AppColors.textMuted,
              ),
            ),
            // Item 12.4: device-local block + hashed report.
            const SizedBox(height: 16),
            ListenableBuilder(
              listenable: controller,
              builder: (context, _) {
                final isBlocked = controller.blocked.contains(username);
                return Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(
                      key: const Key('profile-block-button'),
                      onPressed: () async {
                        if (isBlocked) {
                          await controller.unblockUser(username);
                        } else {
                          await controller.blockUser(username);
                        }
                      },
                      child: Text(isBlocked ? 'Unblock' : 'Block'),
                    ),
                    const SizedBox(width: 8),
                    TextButton(
                      key: const Key('profile-report-button'),
                      style: TextButton.styleFrom(
                        foregroundColor: AppColors.dangerSoft,
                      ),
                      onPressed: () => showReportDialog(
                        context,
                        controller: controller,
                        kind: 'user',
                        target: username,
                      ),
                      child: const Text('Report'),
                    ),
                  ],
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}
