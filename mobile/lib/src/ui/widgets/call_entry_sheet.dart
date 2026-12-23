import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

/// Call entry sheet (Item 13, decision 7): the header's call button opens
/// this sheet instead of dialing blind — a primary `Call <peer>` action on
/// top of the RAM-only redial list (up to 3 shown; the full list is capped
/// at 10 and wiped on logout, never persisted).
Future<void> showCallEntrySheet(
  BuildContext context, {
  required ChatController controller,
  required String peer,
}) {
  return showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => CallEntrySheet(
      controller: controller,
      peer: peer,
    ),
  );
}

class CallEntrySheet extends StatelessWidget {
  const CallEntrySheet({
    super.key,
    required this.controller,
    required this.peer,
  });

  final ChatController controller;

  /// Username of the peer the header button was pressed for.
  final String peer;

  static const int _shownRecents = 3;

  @override
  Widget build(BuildContext context) {
    final peerName = controller.displayNameOf(peer);
    final recents = controller.recentCalls;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Call $peerName',
              key: const Key('call-entry-title'),
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: ElevatedButton.icon(
                key: const Key('call-entry-dial'),
                onPressed: () {
                  Navigator.of(context).pop();
                  controller.startCall(peer);
                },
                icon: const Icon(Icons.call, size: 20),
                label: Text('Call $peerName'),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppColors.accent,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.symmetric(vertical: 14),
                ),
              ),
            ),
            if (recents.isNotEmpty) ...[
              const SizedBox(height: 16),
              const Text(
                'Recent calls',
                key: Key('recent-calls-label'),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textMuted,
                ),
              ),
              const SizedBox(height: 4),
              for (final recent in recents.take(_shownRecents))
                ListTile(
                  key: Key('recent-call-${recent.peer}'),
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: const Icon(
                    Icons.history,
                    size: 18,
                    color: AppColors.textSecondary,
                  ),
                  title: Text(
                    controller.displayNameOf(recent.peer),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 14,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  onTap: () {
                    Navigator.of(context).pop();
                    controller.startCall(recent.peer);
                  },
                ),
            ],
          ],
        ),
      ),
    );
  }
}
