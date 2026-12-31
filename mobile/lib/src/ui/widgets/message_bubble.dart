import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../../utils/mentions.dart';
import '../theme/app_theme.dart';
import 'media_attachment.dart';
import 'poll_bubble.dart';
import 'report_dialog.dart';
import 'thread_view_sheet.dart';
import 'user_avatar.dart';

/// One render-ready message, normalized from either wire model so the
/// bubble and list only deal with a single shape.
class MessageView {
  const MessageView({
    required this.text,
    required this.isOwn,
    required this.timestamp,
    this.sender,
    this.author,
    this.decryptionFailed = false,
    this.media,
    this.mediaCap,
    this.mediaAlbum,
    this.poll,
    this.id,
    this.body,
    this.reply,
    this.edited = false,
    this.deleted = false,
    this.isSystem = false,
    this.burnSeconds,
  });

  factory MessageView.fromPrivate(DecryptedMessage message) {
    return MessageView(
      text: message.plaintext,
      isOwn: message.isOwn,
      timestamp: message.timestamp,
      author: message.fromUsername,
      decryptionFailed: message.decryptionFailed,
      media: message.media,
      mediaCap: message.mediaCap,
      mediaAlbum: message.mediaAlbum,
      poll: message.poll,
      id: message.id,
      body: message.body,
      reply: message.reply,
      edited: message.edited,
      deleted: message.deleted,
      isSystem: message.isSystem,
      burnSeconds: message.burnSeconds,
    );
  }

  factory MessageView.fromGroup(DecryptedGroupMessage message) {
    return MessageView(
      text: message.plaintext,
      isOwn: message.isOwn,
      timestamp: message.timestamp,
      sender: message.fromUsername,
      author: message.fromUsername,
      decryptionFailed: message.decryptionFailed,
      media: message.media,
      mediaCap: message.mediaCap,
      mediaAlbum: message.mediaAlbum,
      poll: message.poll,
      id: message.id,
      body: message.body,
      reply: message.reply,
      edited: message.edited,
      deleted: message.deleted,
      isSystem: message.isSystem,
    );
  }

  /// Raw decrypted payload — the `[Encrypted]` / `[Decryption failed]`
  /// placeholder or the legacy plaintext when the envelope did not parse.
  final String text;

  final bool isOwn;
  final int timestamp;

  /// Sender shown above peer bubbles in group chats.
  final String? sender;

  /// Author username of the message (both directions) — used for reply refs.
  final String? author;

  /// True while the plaintext is still ciphertext or failed to decrypt —
  /// the controller already fills [text] with `[Encrypted]` /
  /// `[Decryption failed]`.
  final bool decryptionFailed;

  /// Attachment descriptor for media messages, null for plain text.
  final MediaDescriptor? media;

  /// Item 11.1: caption + album extras for media envelopes (absent otherwise).
  final String? mediaCap;
  final List<MediaDescriptor>? mediaAlbum;

  /// Poll definition for poll messages, null for anything else (B1).
  final PollDefinition? poll;

  /// Wire id (sender-generated UUID); null for locally constructed views.
  final String? id;

  /// Envelope-unwrapped body; falls back to [text] when null.
  final String? body;

  /// Reply ref `{id, u, e}` carried by the envelope (C4).
  final Map<String, dynamic>? reply;

  /// True once an edit was applied (C6) — renders ` (edited)` after the time.
  final bool edited;

  /// Tombstoned message (C6) — renders `This message was deleted`.
  final bool deleted;

  /// Tier-4 system control message (rendered centered/muted).
  final bool isSystem;

  /// Item 15.1: burn-on-read delay in seconds (DM incoming only); null
  /// when the message carries no valid `burn`.
  final int? burnSeconds;

  /// Body as rendered: the envelope body when known, the raw payload else.
  String get displayText => body ?? text;
}

/// Read-receipt tick state for own DM bubbles (C2).
enum MessageReadState {
  /// Not a tick-bearing bubble (group messages, peer messages).
  none,

  /// Single muted check — sent, no receipt yet.
  sent,

  /// Double check in accent color — a receipt covers this timestamp.
  read,
}

/// Rounded chat bubble with a soft shadow: indigo for our own messages,
/// zinc for everyone else's. Long-press opens the Reply/React/Edit/Delete
/// menu (C4–C6); reaction pills and read ticks render below the content.
class MessageBubble extends StatelessWidget {
  const MessageBubble({
    super.key,
    required this.text,
    required this.isOwn,
    required this.timestamp,
    this.sender,
    this.decryptionFailed = false,
    this.media,
    this.mediaCap,
    this.mediaAlbum,
    this.poll,
    this.controller,
    this.id,
    this.author,
    this.body,
    this.reply,
    this.edited = false,
    this.deleted = false,
    this.isSystem = false,
    this.burnSeconds,
    this.reactions,
    this.readState = MessageReadState.none,
    this.segments,
    this.target,
    this.onReply,
    this.onEdit,
    this.onPin,
    this.onUnpin,
    this.canPin = false,
    this.isPinnedMessage = false,
  });

  factory MessageBubble.fromView(
    MessageView view, {
    ChatController? controller,
    ConversationTarget? target,
    MessageReadState readState = MessageReadState.none,
    List<BodySegment>? segments,
    void Function(MessageView view)? onReply,
    void Function(MessageView view)? onEdit,
    void Function(MessageView view)? onPin,
    void Function(MessageView view)? onUnpin,
    bool canPin = false,
    bool isPinnedMessage = false,
  }) {
    return MessageBubble(
      text: view.text,
      isOwn: view.isOwn,
      timestamp: view.timestamp,
      sender: view.sender,
      author: view.author,
      decryptionFailed: view.decryptionFailed,
      media: view.media,
      mediaCap: view.mediaCap,
      mediaAlbum: view.mediaAlbum,
      poll: view.poll,
      controller: controller,
      id: view.id,
      body: view.body,
      reply: view.reply,
      edited: view.edited,
      deleted: view.deleted,
      isSystem: view.isSystem,
      burnSeconds: view.burnSeconds,
      reactions: view.id == null ? null : controller?.reactionsFor(view.id!),
      readState: readState,
      segments: segments,
      target: target,
      onReply: onReply,
      onEdit: onEdit,
      onPin: onPin,
      onUnpin: onUnpin,
      canPin: canPin,
      isPinnedMessage: isPinnedMessage,
    );
  }

  final String text;
  final bool isOwn;
  final int timestamp;
  final String? sender;
  final String? author;
  final bool decryptionFailed;
  final MediaDescriptor? media;

  /// Item 11.1: caption + album extras for media envelopes (absent otherwise).
  final String? mediaCap;
  final List<MediaDescriptor>? mediaAlbum;

  final PollDefinition? poll;
  final ChatController? controller;

  /// Wire id — required for reactions and delete (C5/C6).
  final String? id;

  final String? body;

  /// Reply ref `{id, u, e}` (C4).
  final Map<String, dynamic>? reply;
  final bool edited;
  final bool deleted;
  final bool isSystem;

  /// Item 15.1: burn-on-read delay in seconds; renders the flame chip on
  /// incoming burn-marked messages (set only by `MessageView.fromPrivate`).
  final int? burnSeconds;

  /// Aggregated reactions: emoji → usernames (C5).
  final Map<String, Set<String>>? reactions;

  final MessageReadState readState;

  /// Mention segments of the body already split for the current user (C8);
  /// null renders the body as plain text.
  final List<BodySegment>? segments;

  /// Conversation this message belongs to — routed to react/edit/delete.
  final ConversationTarget? target;

  /// Reply action from the long-press menu (C4).
  final void Function(MessageView view)? onReply;

  /// Edit action from the long-press menu (C6).
  final void Function(MessageView view)? onEdit;

  /// Pin action from the long-press menu (spec B).
  final void Function(MessageView view)? onPin;

  /// Unpin action from the long-press menu (spec B).
  final void Function(MessageView view)? onUnpin;

  /// Whether the current user may pin in this conversation.
  final bool canPin;

  /// Whether this message is the currently pinned one.
  final bool isPinnedMessage;

  String get _time {
    final date = DateTime.fromMillisecondsSinceEpoch(timestamp);
    final hour = date.hour.toString().padLeft(2, '0');
    final minute = date.minute.toString().padLeft(2, '0');
    return '$hour:$minute';
  }

  String get _displayText => body ?? text;

  ConversationTarget? get _target => target;

  bool get _hasActions => id != null && _target != null && controller != null;

  /// `Reply` / `React` are available on everything but tombstones (C4–C6).
  bool get _canReply => !deleted && onReply != null;
  bool get _canReact => !deleted && _hasActions;

  /// Edit: own, text, not a tombstone (C6). Delete: own, not a tombstone.
  bool get _canEdit =>
      !deleted &&
      isOwn &&
      media == null &&
      poll == null &&
      !decryptionFailed &&
      onEdit != null;
  bool get _canDelete => !deleted && isOwn && _hasActions;

  bool get _canRedact {
    if (deleted || !_hasActions) return false;
    if (isOwn) return false;
    final target = _target;
    if (target == null || !target.isGroup) return false;
    final controller = this.controller;
    if (controller == null) return false;
    GroupInfo? group;
    for (final g in controller.groups) {
      if (g.groupId == target.groupId) {
        group = g;
        break;
      }
    }
    if (group == null) return false;
    // Item 12.2: moderators inherit the delete-anywhere power.
    return groupRoleAtLeast(group, controller.me?.username, 'moderator');
  }

  /// Item 12.4: reason-chips report for someone else's live message.
  bool get _canReport =>
      !deleted && !isOwn && controller != null && (sender?.isNotEmpty ?? false);

  bool get _senderIsAdmin {
    final target = _target;
    if (target == null || !target.isGroup) return false;
    final controller = this.controller;
    final s = sender;
    if (controller == null || s == null) return false;
    for (final g in controller.groups) {
      if (g.groupId == target.groupId) {
        for (final m in g.members) {
          if (m.username == s) return m.isAdmin;
        }
        return g.createdBy == s; // owner is admin
      }
    }
    return false;
  }

  bool get _canPinMessage => !isPinnedMessage && canPin && onPin != null;
  bool get _canUnpinMessage => isPinnedMessage && canPin && onUnpin != null;

  bool get _menuEnabled =>
      _canReply ||
      _canReact ||
      _canEdit ||
      _canDelete ||
      _canRedact ||
      _canReport ||
      _canPinMessage ||
      _canUnpinMessage;

  MessageView _view() {
    return MessageView(
      text: text,
      isOwn: isOwn,
      timestamp: timestamp,
      sender: sender,
      author: author,
      decryptionFailed: decryptionFailed,
      media: media,
      poll: poll,
      id: id,
      body: body,
      reply: reply,
      edited: edited,
      deleted: deleted,
    );
  }

  String? get _myUsername => controller?.me?.username;

  // ── Body rendering ───────────────────────────────────────────────────

  Widget _replyBlock() {
    final ref = reply;
    if (ref == null) return const SizedBox.shrink();
    final username = ref['u'];
    final excerpt = ref['e'];
    final authorName = username is String
        ? (controller?.displayNameOf(username) ?? username)
        : '';
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.only(left: 8),
      decoration: BoxDecoration(
        border: Border(
          left: BorderSide(color: AppColors.accentSoft.withValues(alpha: 0.6), width: 2),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            authorName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w600,
              color: isOwn ? const Color(0xB3FFFFFF) : AppColors.accentSoft,
            ),
          ),
          if (excerpt is String)
            Text(
              excerpt,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12,
                height: 1.3,
                color: isOwn ? const Color(0x99FFFFFF) : AppColors.textMuted,
              ),
            ),
        ],
      ),
    );
  }

  Widget _bodyText() {
    final style = TextStyle(
      fontSize: 14,
      height: 1.4,
      color: isOwn ? Colors.white : AppColors.textBody,
    );
    final segs = segments;
    final hasMention = segs != null && segs.any((segment) => segment.isMention);
    if (!hasMention) {
      return Text(_displayText, style: style);
    }
    return Text.rich(
      TextSpan(
        children: [
          for (final segment in segs)
            segment.isMention
                ? TextSpan(
                    text: segment.text,
                    style: TextStyle(
                      fontSize: 14,
                      height: 1.4,
                      fontWeight: FontWeight.w600,
                      color: isOwn ? Colors.white : AppColors.accentSoft,
                    ),
                  )
                : TextSpan(text: segment.text, style: style),
        ],
      ),
    );
  }

  Widget _content() {
    if (media != null && !decryptionFailed && controller != null) {
      return MediaAttachment(
        descriptor: media!,
        album: mediaAlbum,
        caption: mediaCap,
        controller: controller!,
      );
    }
    final pollDefinition = poll;
    if (pollDefinition != null && !decryptionFailed) {
      return _pollContent(pollDefinition);
    }
    if (decryptionFailed) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(
            Icons.lock_outline,
            size: 13,
            color: isOwn ? const Color(0xB3FFFFFF) : AppColors.textMuted,
          ),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              text,
              style: TextStyle(
                fontSize: 13,
                fontStyle: FontStyle.italic,
                height: 1.4,
                color: isOwn ? const Color(0xB3FFFFFF) : AppColors.textSecondary,
              ),
            ),
          ),
        ],
      );
    }
    // No reply → no inner column, so the bubble stays a single Column
    // (keeps existing widget finders working).
    if (reply == null || media != null) return _bodyText();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        _replyBlock(),
        _bodyText(),
      ],
    );
  }

  // ── Polls (B1/B3) ───────────────────────────────────────────────────

  /// Props-driven poll card: tallies and the closed flag come from the
  /// controller, the vote/close actions are routed to it as well (C3/C4,
  /// Item 12.3).
  Widget _pollContent(PollDefinition pollDefinition) {
    final controller = this.controller;
    final messageId = id;
    final convo = _target;
    if (controller == null || messageId == null) {
      // Local view without a controller: render the definition read-only.
      return PollBubble(
        poll: pollDefinition,
        tallies: const <String, PollBallot>{},
        closed: false,
        myUsername: null,
        canVote: false,
        canClose: false,
      );
    }
    final tallies = controller.pollTalliesFor(messageId);
    final closed = controller.isPollClosed(messageId);
    final canVote = !closed && !deleted && convo != null;
    final canClose = isOwn && !closed && !deleted && convo != null;
    return PollBubble(
      poll: pollDefinition,
      tallies: tallies,
      closed: closed,
      myUsername: controller.me?.username,
      canVote: canVote,
      canClose: canClose,
      onVote: canVote ? (ballot) => controller.votePoll(convo, messageId, ballot) : null,
      onClose: canClose ? () => controller.closePoll(convo, messageId) : null,
    );
  }

  // ── Reactions (C5) ───────────────────────────────────────────────────

  List<String> get _pillEmojis {
    final agg = reactions;
    if (agg == null) return const <String>[];
    return [
      for (final emoji in reactionEmojis)
        if ((agg[emoji] ?? const <String>{}).isNotEmpty) emoji,
    ];
  }

  void _togglePill(String emoji) {
    final ctl = controller;
    final convo = _target;
    final messageId = id;
    if (ctl == null || convo == null || messageId == null) return;
    // Tapping our own pill removes it; additions go through the picker (C5).
    final mine = (reactions?[emoji] ?? const <String>{}).contains(_myUsername);
    if (!mine) return;
    ctl.toggleReaction(convo, messageId, emoji);
  }

  Widget _reactionPills() {
    final agg = reactions;
    if (deleted || agg == null) return const SizedBox.shrink();
    final pills = _pillEmojis;
    if (pills.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: EdgeInsets.only(top: 3, left: isOwn ? 0 : 4, right: isOwn ? 4 : 0),
      child: Wrap(
        spacing: 4,
        runSpacing: 4,
        children: [
          for (final emoji in pills)
            _ReactionPill(
              emoji: emoji,
              count: (agg[emoji] ?? const <String>{}).length,
              mine: (agg[emoji] ?? const <String>{}).contains(_myUsername),
              onTap: () => _togglePill(emoji),
            ),
        ],
      ),
    );
  }

  // ── Time / edited / read ticks (C2, C6) ──────────────────────────────

  Widget _metaRow() {
    return Padding(
      padding: EdgeInsets.only(left: isOwn ? 0 : 4, right: isOwn ? 4 : 0),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          // Item 15.1: the flame marks any live burn message (own or
          // incoming) — the sender sees that it will burn, the recipient
          // that it burns on view. Tombstones drop the chip.
          if (burnSeconds != null && !deleted)
            const Padding(
              padding: EdgeInsets.only(right: 4),
              child: Text(
                '🔥',
                style: TextStyle(fontSize: 11),
              ),
            ),
          Text(
            _time,
            style: const TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w400,
              color: AppColors.textMuted,
            ),
          ),
          if (edited)
            const Text(
              ' (edited)',
              style: TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w400,
                color: AppColors.textMuted,
              ),
            ),
          if (readState == MessageReadState.sent)
            const Padding(
              padding: EdgeInsets.only(left: 4),
              child: Text(
                '✓',
                style: TextStyle(fontSize: 11, color: AppColors.textMuted),
              ),
            ),
          if (readState == MessageReadState.read)
            const Padding(
              padding: EdgeInsets.only(left: 4),
              child: Text(
                '✓✓',
                style: TextStyle(fontSize: 11, color: AppColors.accentSoft),
              ),
            ),
        ],
      ),
    );
  }

  // ── Long-press menu / picker / delete dialog (C4–C6) ─────────────────

  Future<void> _openMenu(BuildContext context) async {
    final action = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (_canReply)
                ListTile(
                  title: const Text('Reply'),
                  onTap: () => Navigator.pop(sheetContext, 'reply'),
                ),
              if (_canReact)
                ListTile(
                  title: const Text('React'),
                  onTap: () => Navigator.pop(sheetContext, 'react'),
                ),
              if (_canEdit)
                ListTile(
                  title: const Text('Edit'),
                  onTap: () => Navigator.pop(sheetContext, 'edit'),
                ),
              if (_canDelete)
                ListTile(
                  title: const Text(
                    'Delete',
                    style: TextStyle(color: AppColors.dangerSoft),
                  ),
                  onTap: () => Navigator.pop(sheetContext, 'delete'),
                ),
              if (_canRedact)
                ListTile(
                  title: const Text(
                    'Delete for everyone',
                    style: TextStyle(color: AppColors.dangerSoft),
                  ),
                  onTap: () => Navigator.pop(sheetContext, 'redact'),
                ),
              if (_canPinMessage)
                ListTile(
                  title: const Text('Pin message'),
                  onTap: () => Navigator.pop(sheetContext, 'pin'),
                ),
              if (_canUnpinMessage)
                ListTile(
                  title: const Text('Unpin message'),
                  onTap: () => Navigator.pop(sheetContext, 'unpin'),
                ),
              if (id != null)
                ListTile(
                  title: Text(
                    (controller?.starredIds.contains(id) ?? false) ? 'Unstar' : 'Star',
                  ),
                  onTap: () => Navigator.pop(sheetContext, 'star'),
                ),
              if (id != null)
                ListTile(
                  title: const Text('View thread'),
                  onTap: () => Navigator.pop(sheetContext, 'thread'),
                ),
              if (_canReport)
                ListTile(
                  key: const Key('message-report-button'),
                  title: const Text(
                    'Report',
                    style: TextStyle(color: AppColors.dangerSoft),
                  ),
                  onTap: () => Navigator.pop(sheetContext, 'report'),
                ),
            ],
          ),
        );
      },
    );
    switch (action) {
      case 'reply':
        onReply?.call(_view());
      case 'react':
        if (context.mounted) await _openPicker(context);
      case 'edit':
        onEdit?.call(_view());
      case 'delete':
        if (context.mounted) await _confirmDelete(context);
      case 'redact':
        final target = _target;
        final id = _view().id;
        if (target != null && id != null) controller?.redactMessage(target, id);
      case 'pin':
        onPin?.call(_view());
      case 'unpin':
        onUnpin?.call(_view());
      case 'star':
        final convo = _target;
        final messageId = id;
        if (convo != null && messageId != null) {
          final key = convo.isGroup ? 'group:${convo.groupId}' : 'dm:${_view().author ?? ""}';
          controller?.starMessage(messageId, key, !(controller?.starredIds.contains(messageId) ?? false));
        }
      case 'thread':
        if (context.mounted) {
          showThreadViewSheet(
            context,
            controller: controller!,
            target: _target,
            parent: _view(),
          );
        }
      case 'report':
        if (context.mounted && controller != null) {
          await showReportDialog(
            context,
            controller: controller!,
            kind: 'message',
            target: sender ?? '',
            targetId: id,
          );
        }
      default:
        break;
    }
  }

  Future<void> _openPicker(BuildContext context) async {
    final emoji = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 14, 12, 16),
            child: Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                // Fixed quick-picker set, spec order (C5).
                for (final candidate in reactionEmojis)
                  InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () => Navigator.pop(sheetContext, candidate),
                    child: Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(candidate, style: const TextStyle(fontSize: 22)),
                    ),
                  ),
              ],
            ),
          ),
        );
      },
    );
    final convo = _target;
    final messageId = id;
    if (emoji == null || convo == null || messageId == null) return;
    controller?.toggleReaction(convo, messageId, emoji);
  }

  Future<void> _confirmDelete(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          title: const Text('Delete message for everyone?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('Delete'),
            ),
          ],
        );
      },
    );
    if (confirmed != true) return;
    final convo = _target;
    final messageId = id;
    if (convo == null || messageId == null) return;
    controller?.deleteMessage(convo, messageId);
  }

  @override
  Widget build(BuildContext context) {
    if (isSystem) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Center(
          child: Text(
            text,
            style: const TextStyle(
              fontSize: 12,
              fontStyle: FontStyle.italic,
              color: AppColors.textMuted,
            ),
          ),
        ),
      );
    }
    final showSender = sender != null && !isOwn;
    return LayoutBuilder(
      builder: (context, constraints) {
        final maxWidth = (constraints.maxWidth * 0.72).clamp(160.0, 340.0);
        return GestureDetector(
          onLongPress:
              _menuEnabled ? () => _openMenu(context) : null,
          behavior: HitTestBehavior.opaque,
          child: Column(
            crossAxisAlignment:
                isOwn ? CrossAxisAlignment.end : CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (showSender)
                Padding(
                  padding: const EdgeInsets.only(left: 4, bottom: 3),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (controller != null) ...[
                        UserAvatar(
                          source: controller!,
                          username: sender!,
                          size: 16,
                        ),
                        const SizedBox(width: 4),
                      ],
                      Text(
                        sender!,
                        style: const TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w500,
                          color: AppColors.textMuted,
                        ),
                      ),
                      if (_senderIsAdmin)
                        Container(
                          margin: const EdgeInsets.only(left: 6),
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                          decoration: BoxDecoration(
                            color: AppColors.accentTint,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: const Text(
                            'admin',
                            style: TextStyle(
                              fontSize: 9,
                              fontWeight: FontWeight.w500,
                              color: AppColors.accentSoft,
                            ),
                          ),
                        ),
                      if (id != null && (controller?.starredIds.contains(id) ?? false))
                        const Padding(
                          padding: EdgeInsets.only(left: 4),
                          child: Icon(Icons.star, size: 12, color: AppColors.accentSoft),
                        ),
                    ],
                  ),
                ),
              Container(
                constraints: BoxConstraints(maxWidth: maxWidth),
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
                decoration: BoxDecoration(
                  color: isOwn ? AppColors.accentDeep : AppColors.surfaceAlt,
                  borderRadius: BorderRadius.only(
                    topLeft: const Radius.circular(16),
                    topRight: const Radius.circular(16),
                    bottomLeft: Radius.circular(isOwn ? 16 : 4),
                    bottomRight: Radius.circular(isOwn ? 4 : 16),
                  ),
                  boxShadow: const [
                    BoxShadow(
                      color: Color(0x40000000),
                      offset: Offset(0, 2),
                      blurRadius: 6,
                    ),
                  ],
                ),
                child: deleted
                    ? const Text(
                        'This message was deleted',
                        style: TextStyle(
                          fontSize: 14,
                          height: 1.4,
                          fontStyle: FontStyle.italic,
                          color: AppColors.textMuted,
                        ),
                      )
                    : _content(),
              ),
              _reactionPills(),
              const SizedBox(height: 3),
              _metaRow(),
            ],
          ),
        );
      },
    );
  }
}

/// One aggregated reaction below a bubble: emoji, plus the count when more
/// than one distinct user reacted (C5).
class _ReactionPill extends StatelessWidget {
  const _ReactionPill({
    required this.emoji,
    required this.count,
    required this.mine,
    required this.onTap,
  });

  final String emoji;
  final int count;
  final bool mine;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
          color: mine ? AppColors.accentTint : AppColors.surface,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(
            color: mine ? AppColors.accentBorder : AppColors.border,
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(emoji, style: const TextStyle(fontSize: 12)),
            if (count > 1) ...[
              const SizedBox(width: 3),
              Text(
                '$count',
                style: TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                  color: mine ? AppColors.accentSoft : AppColors.textSecondary,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
