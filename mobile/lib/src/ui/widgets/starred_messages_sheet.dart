import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

Future<void> showStarredMessagesSheet(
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
    builder: (sheetContext) => StarredMessagesSheet(controller: controller),
  );
}

class StarredMessagesSheet extends StatelessWidget {
  const StarredMessagesSheet({super.key, required this.controller});

  final ChatController controller;

  @override
  Widget build(BuildContext context) {
    final ids = controller.starredIds;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Starred messages (${ids.length})',
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            if (ids.isEmpty)
              const Text(
                'No starred messages yet. Long-press a message and tap Star.',
                style: TextStyle(fontSize: 13, color: AppColors.textMuted),
              )
            else
              ...ids.map(
                (id) => Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text(
                    id,
                    style: const TextStyle(
                      fontSize: 11,
                      fontFamily: 'monospace',
                      color: AppColors.textSecondary,
                    ),
                  ),
                ),
              ),
            const SizedBox(height: 8),
            const Text(
              'Open the original conversation to read the full message.',
              style: TextStyle(fontSize: 11, color: AppColors.textMuted),
            ),
          ],
        ),
      ),
    );
  }
}
