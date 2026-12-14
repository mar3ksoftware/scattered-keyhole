import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/connection_status.dart';
import '../widgets/create_group_sheet.dart';
import '../widgets/join_group_sheet.dart';
import '../widgets/empty_state.dart';
import '../widgets/mobile_settings_sheet.dart';
import '../widgets/pinned_messages_sheet.dart';
import '../widgets/profile_editor_sheet.dart';
import '../widgets/profile_quick_view_sheet.dart';
import '../widgets/starred_messages_sheet.dart';
import '../widgets/user_avatar.dart';

/// The master list: connection header, Users/Groups tabs, the roster and
/// the identity footer. Used full-screen on phones and as the left pane in
/// the two-pane layout.
class ConversationList extends StatefulWidget {
  const ConversationList({
    super.key,
    required this.controller,
    required this.onSelectPeer,
    required this.onSelectGroup,
  });

  final ChatController controller;
  final ValueChanged<String> onSelectPeer;
  final ValueChanged<String> onSelectGroup;

  @override
  State<ConversationList> createState() => _ConversationListState();
}

class _ConversationListState extends State<ConversationList> {
  bool _showGroups = false;

  /// Users seen within this window render under "ACTIVE NOW".
  static const int _activeWindowMs = 60 * 1000;

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final me = controller.me;
        final others = <UserInfo>[
          for (final user in controller.users)
            if (user.username != me?.username) user,
        ];
        final groups = controller.groups;
        final status = controller.connectionStatus;
        final selectedPeer = controller.selectedPeer;
        final selectedGroup = controller.selectedGroup;

        return DecoratedBox(
          decoration: const BoxDecoration(color: AppColors.surfaceGlass),
          child: Column(
            children: [
              _buildHeader(status),
              const Divider(height: 1),
              if (status != ConnectionStatus.connected)
                ConnectionBanner(status: status),
              _buildTabs(userCount: others.length, groupCount: groups.length),
              const Divider(height: 1),
              Expanded(
                child: _showGroups
                    ? _buildGroups(
                        groups: groups,
                        selectedGroup: selectedGroup,
                      )
                    : _buildUsers(
                        users: others,
                        selectedPeer: selectedPeer,
                      ),
              ),
              const Divider(height: 1),
              _buildFooter(me),
            ],
          ),
        );
      },
    );
  }

  Widget _buildHeader(ConnectionStatus status) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Row(
        children: [
          const Icon(
            Icons.lock_outline,
            size: 18,
            color: AppColors.accentSoft,
          ),
          const SizedBox(width: 8),
          const Expanded(
            child: Text(
              'Scattered Keyhole',
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 17,
                fontWeight: FontWeight.w600,
                letterSpacing: -0.2,
                color: AppColors.textPrimary,
              ),
            ),
          ),
          ConnectionBadge(status: status),
          IconButton(
            key: const Key('open-settings'),
            style: IconButton.styleFrom(
              minimumSize: const Size(36, 36),
              padding: EdgeInsets.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            icon: const Icon(
              Icons.settings_outlined,
              size: 22,
              color: AppColors.textSecondary,
            ),
            onPressed: () => showMobileSettingsSheet(
              context,
              controller: widget.controller,
            ),
          ),
          IconButton(
            key: const Key('open-starred'),
            style: IconButton.styleFrom(
              minimumSize: const Size(36, 36),
              padding: EdgeInsets.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            icon: const Icon(
              Icons.star_outline,
              size: 22,
              color: AppColors.textSecondary,
            ),
            onPressed: () => showStarredMessagesSheet(
              context,
              controller: widget.controller,
            ),
          ),
          IconButton(
            key: const Key('open-pinned'),
            style: IconButton.styleFrom(
              minimumSize: const Size(36, 36),
              padding: EdgeInsets.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            icon: const Icon(
              Icons.push_pin_outlined,
              size: 22,
              color: AppColors.textSecondary,
            ),
            onPressed: () => showPinnedMessagesSheet(
              context,
              controller: widget.controller,
              onSelectPeer: widget.onSelectPeer,
              onSelectGroup: widget.onSelectGroup,
            ),
          ),
          IconButton(
            // Profile editor entry point (C9): app bar settings affordance.
            style: IconButton.styleFrom(
              minimumSize: const Size(36, 36),
              padding: EdgeInsets.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            icon: const Icon(
              Icons.manage_accounts_outlined,
              size: 22,
              color: AppColors.textSecondary,
            ),
            onPressed: () => showProfileEditorSheet(
              context,
              controller: widget.controller,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildTabs({required int userCount, required int groupCount}) {
    return Row(
      children: [
        Expanded(
          child: _ListTab(
            label: 'Users ($userCount)',
            active: !_showGroups,
            onTap: () => setState(() => _showGroups = false),
          ),
        ),
        Expanded(
          child: _ListTab(
            label: 'Groups ($groupCount)',
            active: _showGroups,
            onTap: () => setState(() => _showGroups = true),
          ),
        ),
      ],
    );
  }

  Widget _buildUsers({
    required List<UserInfo> users,
    required String? selectedPeer,
  }) {
    final controller = widget.controller;
    final now = DateTime.now().millisecondsSinceEpoch;
    final active = <UserInfo>[
      for (final user in users)
        if (now - (user.lastActiveAt ?? user.joinedAt) < _activeWindowMs) user,
    ];
    final idle = <UserInfo>[
      for (final user in users)
        if (now - (user.lastActiveAt ?? user.joinedAt) >= _activeWindowMs) user,
    ];
    // Offline conversation partners: peers we have exchanged messages with
    // who are neither online nor ourselves, newest conversation first.
    final onlineNames = <String>{for (final user in users) user.username};
    final me = controller.me?.username;
    final conversations = <MapEntry<String, int>>[];
    for (final peer in controller.conversationPeers) {
      if (peer == me || onlineNames.contains(peer)) continue;
      var lastTs = 0;
      for (final message in controller.messagesForPeer(peer)) {
        if (message.timestamp > lastTs) lastTs = message.timestamp;
      }
      conversations.add(MapEntry(peer, lastTs));
    }
    conversations.sort((a, b) => b.value.compareTo(a.value));
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 6),
          child: Row(
            children: [
              const Text(
                'ONLINE',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  letterSpacing: 0.8,
                  color: AppColors.textMuted,
                ),
              ),
              const Spacer(),
              IconButton(
                // Start a DM with anyone in the directory, online or not.
                key: const Key('new-message'),
                tooltip: 'New message',
                style: IconButton.styleFrom(
                  minimumSize: const Size(28, 28),
                  padding: EdgeInsets.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                icon: const Icon(
                  Icons.edit_outlined,
                  size: 16,
                  color: AppColors.textMuted,
                ),
                onPressed: _promptNewMessage,
              ),
              const SizedBox(width: 8),
              _CountPill(count: users.length),
            ],
          ),
        ),
        Expanded(
          child: users.isEmpty && conversations.isEmpty
              ? const EmptyState(
                  icon: Icons.person_outline,
                  title: 'No other users online',
                  subtitle: 'People show up here while they are connected.',
                )
              : ListView(
                  padding: const EdgeInsets.fromLTRB(10, 2, 10, 10),
                  children: [
                    if (users.isNotEmpty && active.isNotEmpty) ...[
                      const _SectionHeader(label: 'ACTIVE NOW'),
                      for (final user in active)
                        _buildUserRow(
                          user,
                          selectedPeer: selectedPeer,
                          isActive: true,
                        ),
                    ],
                    if (users.isNotEmpty && idle.isNotEmpty) ...[
                      const _SectionHeader(label: 'IDLE'),
                      for (final user in idle)
                        _buildUserRow(
                          user,
                          selectedPeer: selectedPeer,
                          isActive: false,
                        ),
                    ],
                    if (conversations.isNotEmpty) ...[
                      const _SectionHeader(label: 'CONVERSATIONS'),
                      for (final entry in conversations)
                        _buildConversationRow(
                          entry.key,
                          selectedPeer: selectedPeer,
                        ),
                    ],
                  ],
                ),
        ),
      ],
    );
  }

  /// Offline conversation partner row (no roster entry: they are not
  /// connected, so presence/unread come from stored messages instead).
  Widget _buildConversationRow(
    String username, {
    required String? selectedPeer,
  }) {
    final controller = widget.controller;
    final target = ConversationTarget.dm(username);
    final displayName = controller.displayNameOf(username);
    return _RosterRow(
      key: ValueKey('offline-$username'),
      selected: selectedPeer == username,
      onTap: () => widget.onSelectPeer(username),
      onLongPress: () => showProfileQuickViewSheet(
        context,
        controller: controller,
        username: username,
      ),
      leading: _userLeading(username, active: false),
      title: displayName,
      subtitle: displayName == username ? null : username,
      badge: controller.unreadBadgeFor(target),
      mention: controller.hasMentionFor(target),
    );
  }

  /// Small dialog: type a username from the directory to open the DM.
  Future<void> _promptNewMessage() async {
    final username = await showDialog<String>(
      context: context,
      builder: (dialogContext) =>
          _NewMessageDialog(controller: widget.controller),
    );
    if (username != null && mounted) {
      widget.onSelectPeer(username);
    }
  }

  /// One roster row: display name title (username subtitle when they differ)
  /// plus the C7 unread badge / mention accent.
  Widget _buildUserRow(
    UserInfo user, {
    required String? selectedPeer,
    required bool isActive,
  }) {
    final controller = widget.controller;
    final target = ConversationTarget.dm(user.username);
    final displayName = controller.displayNameOf(user.username);
    return _RosterRow(
      key: ValueKey(user.userId),
      selected: selectedPeer == user.username,
      onTap: () => widget.onSelectPeer(user.username),
      onLongPress: () => showProfileQuickViewSheet(
        context,
        controller: controller,
        username: user.username,
      ),
      leading: _userLeading(user.username, active: isActive),
      title: displayName,
      subtitle: displayName == user.username ? null : user.username,
      badge: controller.unreadBadgeFor(target),
      mention: controller.hasMentionFor(target),
    );
  }

  Widget _buildGroups({
    required List<GroupInfo> groups,
    required String? selectedGroup,
  }) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 4),
          child: SizedBox(
            height: 44,
            width: double.infinity,
            child: Material(
              color: AppColors.accentTint,
              borderRadius: BorderRadius.circular(12),
              child: InkWell(
                borderRadius: BorderRadius.circular(12),
                onTap: _showCreateGroupSheet,
                child: const Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.add, size: 17, color: AppColors.accentSoft),
                    SizedBox(width: 6),
                    Text(
                      'Create Group',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: AppColors.accentSoft,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        // Item 12.1: paste-to-join entry point.
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
          child: SizedBox(
            height: 40,
            width: double.infinity,
            child: Material(
              color: AppColors.fill,
              borderRadius: BorderRadius.circular(12),
              child: InkWell(
                borderRadius: BorderRadius.circular(12),
                onTap: _showJoinGroupSheet,
                child: const Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.login, size: 16, color: AppColors.textSecondary),
                    SizedBox(width: 6),
                    Text(
                      'Join a group',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
        Expanded(
          child: groups.isEmpty
              ? const EmptyState(
                  icon: Icons.group_outlined,
                  title: 'No groups yet',
                  subtitle: 'Create a group to message several people at once.',
                )
              : ListView(
                  padding: const EdgeInsets.fromLTRB(10, 4, 10, 10),
                  children: [
                    for (final group in groups)
                      _buildGroupRow(group, selectedGroup: selectedGroup),
                  ],
                ),
        ),
      ],
    );
  }

  Widget _buildGroupRow(
    GroupInfo group, {
    required String? selectedGroup,
  }) {
    final controller = widget.controller;
    final target = ConversationTarget.group(group.groupId);
    return _RosterRow(
      key: ValueKey(group.groupId),
      selected: selectedGroup == group.groupId,
      onTap: () => widget.onSelectGroup(group.groupId),
      leading: _groupLeading(group),
      title: group.name,
      subtitle: group.members.length == 1
          ? '1 member'
          : '${group.members.length} members',
      badge: controller.unreadBadgeFor(target),
      mention: controller.hasMentionFor(target),
    );
  }

  /// E2EE avatar (item 10.1) plus the presence dot in the corner. Preview
  /// is off: the row tap opens the conversation instead.
  Widget _userLeading(String username, {required bool active}) {
    return SizedBox(
      width: 30,
      height: 30,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          UserAvatar(
            source: widget.controller,
            username: username,
            size: 30,
            previewEnabled: false,
          ),
          Positioned(
            right: -1,
            bottom: -1,
            child: _PresenceDot(active: active),
          ),
        ],
      ),
    );
  }

  /// Group rows show up to three member avatars (only members that have
  /// one, mirroring the web group list); the `#` badge stays otherwise.
  Widget _groupLeading(GroupInfo group) {
    final controller = widget.controller;
    final withAvatar = <String>[
      for (final member in group.members)
        if (controller.avatarOf(member.username) != null) member.username,
    ];
    if (withAvatar.isEmpty) return const _HashBadge();
    final shown = withAvatar.take(3).toList();
    return SizedBox(
      width: 38,
      height: 30,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          for (var i = 0; i < shown.length; i++)
            Positioned(
              left: i * 7.5,
              child: Container(
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: AppColors.surface, width: 1.5),
                ),
                child: UserAvatar(
                  source: controller,
                  username: shown[i],
                  size: 20,
                  previewEnabled: false,
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildFooter(ActiveUser? me) {
    final username = me?.username ?? '…';
    final accountLabel = me?.isGuest == true ? 'Guest' : 'Account';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 6, 8),
      child: Row(
        children: [
          Flexible(
            child: Text(
              username,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w500,
                color: AppColors.textPrimary,
              ),
            ),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: AppColors.surfaceAlt,
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              accountLabel,
              style: const TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w500,
                color: AppColors.textSecondary,
              ),
            ),
          ),
          const Spacer(),
          IconButton(
            tooltip: 'Logout',
            onPressed: () => widget.controller.logout(),
            icon: const Icon(Icons.logout, size: 20),
          ),
        ],
      ),
    );
  }

  void _showCreateGroupSheet() {
    showCreateGroupSheet(context, controller: widget.controller);
  }

  void _showJoinGroupSheet() {
    showJoinGroupSheet(context, controller: widget.controller);
  }
}

// ── Row building blocks ──────────────────────────────────────────────────

/// Dialog body for [_promptNewMessage]: owns its text controller so
/// disposal happens with the widget, not while the route animates out.
class _NewMessageDialog extends StatefulWidget {
  const _NewMessageDialog({required this.controller});

  final ChatController controller;

  @override
  State<_NewMessageDialog> createState() => _NewMessageDialogState();
}

class _NewMessageDialogState extends State<_NewMessageDialog> {
  final TextEditingController _input = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _input.text.trim().replaceFirst(RegExp('^@'), '');
    final problem = name.isEmpty
        ? 'Enter a username'
        : name == widget.controller.me?.username
            ? 'That is you'
            : !widget.controller.directory.contains(name)
                ? 'No such user'
                : null;
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    Navigator.of(context).pop(name);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('New message'),
      content: TextField(
        controller: _input,
        autofocus: true,
        textInputAction: TextInputAction.go,
        decoration: InputDecoration(
          labelText: 'Username',
          errorText: _error,
        ),
        onSubmitted: (_) => _submit(),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: _submit,
          child: const Text('Open'),
        ),
      ],
    );
  }
}

class _ListTab extends StatelessWidget {
  const _ListTab({
    required this.label,
    required this.active,
    required this.onTap,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 44),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          border: Border(
            bottom: BorderSide(
              width: 2,
              color: active ? AppColors.accentSoft : Colors.transparent,
            ),
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
            letterSpacing: 0.1,
            color: active ? AppColors.accentSoft : AppColors.textMuted,
          ),
        ),
      ),
    );
  }
}

class _CountPill extends StatelessWidget {
  const _CountPill({required this.count});

  final int count;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(
        color: AppColors.surfaceAlt,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        '$count',
        style: const TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w500,
          color: AppColors.textSecondary,
        ),
      ),
    );
  }
}

class _PresenceDot extends StatelessWidget {
  const _PresenceDot({required this.active});

  final bool active;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 8,
      height: 8,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: active ? AppColors.online : AppColors.textMuted,
        boxShadow: active
            ? const [BoxShadow(color: Color(0x5522C55E), blurRadius: 5)]
            : null,
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 10, 8, 4),
      child: Text(
        label,
        style: const TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.8,
          color: AppColors.textMuted,
        ),
      ),
    );
  }
}

class _HashBadge extends StatelessWidget {
  const _HashBadge();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 30,
      height: 30,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: AppColors.surfaceAlt,
        borderRadius: BorderRadius.circular(8),
      ),
      child: const Text(
        '#',
        style: TextStyle(
          fontSize: 15,
          fontWeight: FontWeight.w600,
          color: AppColors.textSecondary,
        ),
      ),
    );
  }
}

class _RosterRow extends StatelessWidget {
  const _RosterRow({
    super.key,
    required this.selected,
    required this.onTap,
    this.onLongPress,
    required this.leading,
    required this.title,
    this.subtitle,
    this.badge,
    this.mention = false,
  });

  final bool selected;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final Widget leading;
  final String title;
  final String? subtitle;

  /// Unread badge label (`99+` cap applied upstream) — null hides it (C7).
  final String? badge;

  /// True when the unread set contains a mention of us — the badge then
  /// takes the accent color (C7/C8).
  final bool mention;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 2),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(10),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          onLongPress: onLongPress,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            curve: Curves.easeOut,
            constraints: const BoxConstraints(minHeight: 44),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            decoration: BoxDecoration(
              color: selected ? AppColors.accentTint : Colors.transparent,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: selected ? AppColors.accentBorder : Colors.transparent,
              ),
            ),
            child: Row(
              children: [
                leading,
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        title,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w500,
                          color: AppColors.textPrimary,
                        ),
                      ),
                      if (subtitle != null)
                        Text(
                          subtitle!,
                          style: const TextStyle(
                            fontSize: 12,
                            color: AppColors.textMuted,
                          ),
                        ),
                    ],
                  ),
                ),
                if (badge != null)
                  Container(
                    key: const Key('unread-badge'),
                    margin: const EdgeInsets.only(left: 8),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: mention ? AppColors.accentDeep : AppColors.surfaceAlt,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      badge!,
                      key: const Key('unread-badge-label'),
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: mention
                            ? Colors.white
                            : AppColors.textSecondary,
                      ),
                    ),
                  ),
                if (selected)
                  const Icon(
                    Icons.check_rounded,
                    size: 18,
                    color: AppColors.accentSoft,
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
