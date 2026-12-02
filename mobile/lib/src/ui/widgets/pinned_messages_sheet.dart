import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../../utils/envelope.dart';
import '../theme/app_theme.dart';

/// Bottom sheet listing every conversation's pinned message (spec B panel).
/// Tapping an entry opens that conversation; admins may unpin in place.
Future<void> showPinnedMessagesSheet(
  BuildContext context, {
  required ChatController controller,
  required ValueChanged<String> onSelectPeer,
  required ValueChanged<String> onSelectGroup,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => PinnedMessagesSheet(
      controller: controller,
      onSelectPeer: onSelectPeer,
      onSelectGroup: onSelectGroup,
    ),
  );
}

class PinnedMessagesSheet extends StatelessWidget {
  const PinnedMessagesSheet({
    super.key,
    required this.controller,
    required this.onSelectPeer,
    required this.onSelectGroup,
  });

  final ChatController controller;
  final ValueChanged<String> onSelectPeer;
  final ValueChanged<String> onSelectGroup;

  /// One resolved pin: the conversation key, its label and the message.
  _PinnedEntry? _resolve(String key, String targetId) {
    if (key.startsWith('dm:')) {
      final peer = key.substring(3);
      for (final message in controller.messagesForPeer(peer)) {
        if (message.id == targetId && !message.deleted) {
          return _PinnedEntry(
            key: key,
            targetId: targetId,
            label: controller.displayNameOf(peer),
            excerpt: replyExcerptFor(
              message.body ?? '',
              mediaName: message.media?.name,
              poll: message.poll,
            ),
            isGroup: false,
            peer: peer,
          );
        }
      }
      return null;
    }
    if (key.startsWith('group:')) {
      final groupId = key.substring(6);
      for (final message in controller.groupMessagesFor(groupId)) {
        if (message.id == targetId && !message.deleted) {
          final group = _groupById(groupId);
          return _PinnedEntry(
            key: key,
            targetId: targetId,
            label: group?.name ?? 'Group',
            excerpt: replyExcerptFor(
              message.body ?? '',
              mediaName: message.media?.name,
              poll: message.poll,
            ),
            isGroup: true,
            groupId: groupId,
            canUnpin: group?.isAdmin(controller.me?.username) ?? false,
          );
        }
      }
      return null;
    }
    return null;
  }

  GroupInfo? _groupById(String groupId) {
    for (final group in controller.groups) {
      if (group.groupId == groupId) return group;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final entries = <_PinnedEntry>[
      for (final MapEntry(:key, :value) in controller.pins.entries) ?_resolve(key, value),
    ];
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Pinned messages (${entries.length})',
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            if (entries.isEmpty)
              const Text(
                'No pinned messages yet. Ask an admin to pin a message.',
                style: TextStyle(fontSize: 13, color: AppColors.textMuted),
              )
            else
              ...entries.map(
                (entry) => Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: InkWell(
                          borderRadius: BorderRadius.circular(8),
                          onTap: () {
                            Navigator.of(context).pop();
                            if (entry.isGroup) {
                              onSelectGroup(entry.groupId!);
                            } else {
                              onSelectPeer(entry.peer!);
                            }
                          },
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  entry.label,
                                  style: const TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w600,
                                    color: AppColors.accentSoft,
                                  ),
                                ),
                                const SizedBox(height: 2),
                                Text(
                                  entry.excerpt,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontSize: 13,
                                    color: AppColors.textSecondary,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                      if (entry.canUnpin)
                        TextButton(
                          onPressed: () =>
                              controller.sendPin(entry.key, entry.targetId, false),
                          child: const Text('Unpin'),
                        ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _PinnedEntry {
  const _PinnedEntry({
    required this.key,
    required this.targetId,
    required this.label,
    required this.excerpt,
    required this.isGroup,
    this.peer,
    this.groupId,
    this.canUnpin = true,
  });

  final String key;
  final String targetId;
  final String label;
  final String excerpt;
  final bool isGroup;
  final String? peer;
  final String? groupId;

  /// DMs: either participant may unpin. Groups: admins only (mirrors web).
  final bool canUnpin;
}
