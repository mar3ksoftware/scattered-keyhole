import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../../models/models.dart';
import '../../utils/group_meta.dart';
import 'conversation_settings_menu.dart';

/// Shows the disappearing-messages settings as a bottom sheet.
///
/// Returns the selected preset in seconds, or `null` when dismissed or when
/// an Edit group action was taken.
Future<int?> showConversationSettingsSheet(
  BuildContext context, {
  int timerSeconds = 0,
  bool disabled = false,
  bool privacyOnly = false,
  bool canEditGroup = false,
  VoidCallback? onEditGroup,
  VoidCallback? onOpenMedia,
  VoidCallback? onOpenInvites,
  String? topology,
  void Function(String topology)? onTopology,
  bool? persistent,
  void Function(bool persistent)? onPersistent,
  ChatController? controller,
  ConversationTarget? target,
  GroupInfo? group,
}) async {
  int resolvedTimer = timerSeconds;
  bool resolvedDisabled = disabled;
  bool resolvedPrivacyOnly = privacyOnly;
  bool resolvedCanEdit = canEditGroup;
  VoidCallback? resolvedEdit = onEditGroup;
  VoidCallback? resolvedMedia = onOpenMedia;
  VoidCallback? resolvedInvites = onOpenInvites;

  if (controller != null && target != null) {
    resolvedTimer = controller.timerSecondsFor(target);
    resolvedPrivacyOnly = controller.privacyOnly;
    resolvedDisabled = !isAdminOf(
      controller.groups,
      controller.me?.username,
      target,
    );
  }
  if (group != null) {
    // description not needed here
  }

  final result = await showModalBottomSheet<int?>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (sheetContext) {
      return Container(
        decoration: const BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
        ),
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 20),
        // The menu grew (media, invites, edit, topology); keep it usable
        // on short screens instead of clipping the lower controls.
        child: SingleChildScrollView(
          child: ConversationSettingsMenu(
            timerSeconds: resolvedTimer,
            disabled: resolvedDisabled,
            privacyOnly: resolvedPrivacyOnly,
            canEditGroup: resolvedCanEdit,
            onEditGroup: resolvedEdit == null
                ? null
                : () {
                    Navigator.of(sheetContext).pop();
                    resolvedEdit();
                  },
            onOpenMedia: resolvedMedia == null
                ? null
                : () {
                    Navigator.of(sheetContext).pop();
                    resolvedMedia();
                  },
            onOpenInvites: resolvedInvites == null
                ? null
                : () {
                    Navigator.of(sheetContext).pop();
                    resolvedInvites();
                  },
            topology: topology,
            onTopology: onTopology,
            persistent: persistent,
            onPersistent: onPersistent,
            onSelect: (seconds) => Navigator.of(sheetContext).pop(seconds),
          ),
        ),
      );
    },
  );
  return result;
}
