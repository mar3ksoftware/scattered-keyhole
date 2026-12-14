import 'package:flutter/material.dart';

import '../../utils/timer.dart';
import '../theme/app_theme.dart';

/// Inline panel mirroring the web `ConversationSettingsMenu`: a titled list of
/// the four disappearing-message presets (radio style with a checkmark on the
/// current value) plus an optional admin-only `Edit group` entry.
class ConversationSettingsMenu extends StatelessWidget {
  const ConversationSettingsMenu({
    super.key,
    this.timerSeconds = 0,
    this.disabled = false,
    this.privacyOnly = false,
    this.onSelect,
    this.onSelectTimer,
    this.canEditGroup = false,
    this.onEditGroup,
    this.onOpenMedia,
    this.onOpenInvites,
    this.topology,
    this.onTopology,
    this.persistent,
    this.onPersistent,
  });

  final int timerSeconds;
  final bool disabled;

  /// Privacy-only mode: the "Off" option is unavailable and the 24h
  /// default is spelled out, so the menu never shows a hidden default.
  final bool privacyOnly;
  final void Function(int seconds)? onSelect;
  final void Function(int seconds)? onSelectTimer;
  final bool canEditGroup;
  final VoidCallback? onEditGroup;

  /// Item 11.3: opens the conversation's media gallery; null hides it.
  final VoidCallback? onOpenMedia;

  /// Item 12.1: opens the invite manager; provided for moderator+ in
  /// groups, null hides the entry.
  final VoidCallback? onOpenInvites;

  /// Current call topology for group conversations; null hides the section.
  final String? topology;

  /// Admin-only topology switch; null hides the section for non-admins.
  final void Function(String topology)? onTopology;

  /// Current persistence flag for group conversations; null hides the section.
  final bool? persistent;

  /// Admin-only persistence toggle; null hides it for non-admins.
  final void Function(bool persistent)? onPersistent;

  void _select(int seconds) {
    if (disabled) return;
    (onSelect ?? onSelectTimer)?.call(seconds);
  }

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
        const Padding(
          padding: EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Text(
            'Disappearing messages',
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: AppColors.textMuted,
            ),
          ),
        ),
        if (privacyOnly)
          const Padding(
            padding: EdgeInsets.fromLTRB(12, 0, 12, 4),
            child: Text(
              'Privacy mode: conversations without a timer disappear after 24 hours.',
              style: TextStyle(fontSize: 11, color: AppColors.textMuted),
            ),
          ),
        for (final option in timerOptions)
          TextButton(
            // Privacy mode makes "Off" unavailable: everything without an
            // explicit timer expires (see privacyOnly).
            onPressed: disabled || (privacyOnly && option.seconds == 0)
                ? null
                : () => _select(option.seconds),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(option.label),
                if (timerSeconds == option.seconds) const Text('✓'),
              ],
            ),
          ),
        if (onOpenMedia != null)
          TextButton(
            key: const Key('media-gallery-button'),
            onPressed: onOpenMedia,
            child: const Text('Media & files'),
          ),
        if (onOpenInvites != null)
          TextButton(
            key: const Key('invites-button'),
            onPressed: onOpenInvites,
            child: const Text('Invites'),
          ),
        if (canEditGroup)
          TextButton(
            onPressed: onEditGroup,
            child: const Text('Edit group'),
          ),
        if (onTopology != null && topology != null) ...[
          const Divider(height: 16),
          const Padding(
            padding: EdgeInsets.fromLTRB(12, 4, 12, 4),
            child: Text(
              'Call topology',
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: AppColors.textMuted,
              ),
            ),
          ),
          for (final option in const <(String, String)>[
            ('mesh', 'Mesh (up to 6)'),
            ('sfu', 'SFU (larger, less private)'),
          ])
            TextButton(
              key: Key('topology-switch-${option.$1}'),
              onPressed: disabled ? null : () => onTopology!(option.$1),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(option.$2),
                  if (topology == option.$1) const Text('✓'),
                ],
              ),
            ),
        ],
        if (onPersistent != null) ...[
          const Divider(height: 16),
          TextButton(
            key: const Key('persistent-toggle'),
            onPressed: disabled ? null : () => onPersistent!(persistent != true),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text('Persistent history'),
                if (persistent == true) const Text('✓'),
              ],
            ),
          ),
        ],
      ],
    ),
    );
  }
}
