import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'message_bubble.dart';

Future<void> showThreadViewSheet(
  BuildContext context, {
  required ChatController controller,
  required ConversationTarget? target,
  required MessageView parent,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => ThreadViewSheet(
      controller: controller,
      target: target,
      parent: parent,
    ),
  );
}

class ThreadViewSheet extends StatelessWidget {
  const ThreadViewSheet({
    super.key,
    required this.controller,
    required this.target,
    required this.parent,
  });

  final ChatController controller;
  final ConversationTarget? target;
  final MessageView parent;

  @override
  Widget build(BuildContext context) {
    final messages = target?.isGroup == true
        ? controller.groupMessagesFor(target!.groupId!).cast<dynamic>()
        : (target?.isDm == true ? controller.messagesForPeer(target!.username!).cast<dynamic>() : <dynamic>[]);
    final replies = messages.where((m) {
      final reply = (m as dynamic).reply;
      if (reply is! Map) return false;
      return reply['id'] == parent.id;
    }).toList();

    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Thread',
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: AppColors.fill,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                parent.body ?? parent.text,
                style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
              ),
            ),
            const SizedBox(height: 12),
            Text(
              replies.isEmpty ? 'No replies yet.' : '${replies.length} replies',
              style: const TextStyle(fontSize: 12, color: AppColors.textMuted),
            ),
            if (replies.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final r in replies)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: AppColors.fill,
                      borderRadius: BorderRadius.circular(8),
                    ),
                    child: Text(
                      (r as dynamic).plaintext?.toString() ?? '',
                      style: const TextStyle(fontSize: 13, color: AppColors.textSecondary),
                    ),
                  ),
                ),
            ],
            const SizedBox(height: 16),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('Close'),
            ),
          ],
        ),
      ),
    );
  }
}
