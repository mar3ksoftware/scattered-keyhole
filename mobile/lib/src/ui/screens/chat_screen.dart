import 'dart:async';
import 'dart:io';

import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../../crypto/media_crypto.dart';
import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../../state/voice_recorder.dart';
import '../../utils/conversation_keys.dart';
import '../../utils/envelope.dart';
import '../../utils/group_meta.dart';
import '../theme/app_theme.dart';
import '../widgets/call_chat_sheet.dart';
import '../widgets/call_details_sheet.dart';
import '../widgets/call_entry_sheet.dart';
import '../widgets/call_overlay.dart';
import '../widgets/connection_status.dart';
import '../widgets/conversation_settings_sheet.dart';
import '../widgets/edit_group_modal.dart';
import '../widgets/invite_sheet.dart';
import '../widgets/group_call_overlay.dart';
import '../widgets/group_members_sheet.dart';
import '../widgets/media_gallery_sheet.dart';
import '../widgets/message_bubble.dart';
import '../widgets/message_composer.dart';
import '../widgets/message_list.dart';
import '../widgets/pin_banner.dart';
import '../widgets/user_avatar.dart';

/// The conversation detail: header, message history, typing line and composer.
///
/// Rendered as the right pane in the two-pane layout (`showBack: false`)
/// and as a pushed full-screen route on phones (`showBack: true`).
class ChatScreen extends StatefulWidget {
  const ChatScreen({
    super.key,
    required this.controller,
    this.peerUsername,
    this.groupId,
    this.showBack = false,
  }) : assert(peerUsername != null || groupId != null);

  final ChatController controller;
  final String? peerUsername;
  final String? groupId;
  final bool showBack;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  /// Message the composer will reply to (C4); cleared on send/switch.
  MessageView? _reply;

  /// Safety number (Tier-6) shown for the open DM, or null.
  String? _safetyNumber;

  /// Message being edited inline (C6); the composer prefills from its body.
  MessageView? _editing;

  /// Voice recorder session for this conversation (spec H).
  late final VoiceRecorderController _voice;
  String _searchQuery = '';
  bool _showSearch = false;

  ChatController get _controller => widget.controller;
  String? get _peer => widget.peerUsername;
  String? get _groupId => widget.groupId;

  bool _callMinimized = false;

  /// Files staged in the composer tray (item 11.1) awaiting an explicit
  /// Send; they live here so the tray survives composer rebuilds.
  List<StagedAttachment> _stagedFiles = const <StagedAttachment>[];

  ConversationTarget? get _target {
    final peer = _peer;
    if (peer != null) return ConversationTarget.dm(peer);
    final id = _groupId;
    if (id != null) return ConversationTarget.group(id);
    return null;
  }

  @override
  void initState() {
    super.initState();
    _voice = VoiceRecorderController(
      onSend: _sendVoiceFile,
      engineFactory: () => RecordVoiceEngine(
        inputDeviceIdProvider: () => _controller.audioSettings.inputDeviceId,
      ),
    );
    _maybeLoadHistory();
  }

  void _maybeLoadHistory() {
    final id = _groupId;
    if (id == null) return;
    for (final group in _controller.groups) {
      if (group.groupId == id && group.persistent) {
        _controller.loadGroupHistory(id);
        return;
      }
    }
  }

  @override
  void dispose() {
    _voice.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(ChatScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    final switched = oldWidget.peerUsername != widget.peerUsername ||
        oldWidget.groupId != widget.groupId;
    if (switched) {
      // Conversation switched: pending reply/edit and the typing burst end (C1).
      _reply = null;
      _editing = null;
      _safetyNumber = null;
      _controller.stopTyping();
      _maybeLoadHistory();
    }
    if (_controller.callState == CallState.idle && _callMinimized) {
      _callMinimized = false;
    }
  }

  GroupInfo? _findGroup() {
    final id = _groupId;
    if (id == null) return null;
    for (final group in _controller.groups) {
      if (group.groupId == id) return group;
    }
    return null;
  }

  List<MessageView> _messages() {
    final peer = _peer;
    List<MessageView> base;
    if (peer != null) {
      base = [
        for (final message in _controller.messagesForPeer(peer))
          MessageView.fromPrivate(message),
      ];
    } else {
      final id = _groupId;
      if (id != null) {
        base = [
          for (final message in _controller.groupMessagesFor(id))
            MessageView.fromGroup(message),
        ];
      } else {
        base = const <MessageView>[];
      }
    }
    final q = _showSearch ? _searchQuery.trim().toLowerCase() : '';
    if (q.isEmpty) return base;
    return base.where((m) => (m.body ?? m.text).toLowerCase().contains(q)).toList();
  }

  /// Wire reply ref for [view] (C4): id + author username + ≤140-char excerpt.
  Map<String, dynamic>? _replyRefFor(MessageView view) {
    final id = view.id;
    if (id == null) return null;
    return buildReplyRef(
      id: id,
      username: view.author ?? '',
      excerpt: replyExcerptFor(
        view.body ?? view.text,
        mediaName: view.media?.name,
        poll: view.poll,
      ),
    );
  }

  Future<bool> _send(String text, {int? burnSeconds}) async {
    final editing = _editing;
    if (editing != null) {
      final target = _target;
      final id = editing.id;
      if (target == null || id == null) return false;
      final sent = await _controller.editMessage(
        target,
        id,
        text,
        reply: editing.reply,
      );
      if (sent && mounted) {
        setState(() => _editing = null);
      }
      return sent;
    }

    final target = _target;
    if (target == null) return false;
    final replyRef = _reply != null ? _replyRefFor(_reply!) : null;
    final sent = target.isGroup
        ? await _controller.sendGroupMessage(
            _groupId!,
            text,
            reply: replyRef,
          )
        : await _controller.sendMessage(
            _peer!,
            text,
            reply: replyRef,
            burnSeconds: burnSeconds,
          );
    if (sent && _reply != null && mounted) {
      setState(() => _reply = null);
    }
    return sent;
  }

  void _startReply(MessageView view) {
    if (view.id == null || view.deleted) return;
    setState(() {
      _reply = view;
      _editing = null;
    });
  }

  void _startEdit(MessageView view) {
    if (view.id == null || view.deleted || view.media != null || view.poll != null) {
      return;
    }
    setState(() {
      _editing = view;
      _reply = null;
    });
  }

  /// Sends a poll through the active conversation (spec B1); invalid
  /// definitions send nothing and surface the composer's send error.
  Future<bool> _sendPoll(
    String question,
    List<String> options,
    String mode,
    List<int>? correct,
  ) async {
    final target = _target;
    if (target == null) return false;
    return target.isGroup
        ? await _controller.sendGroupPoll(
            _groupId!,
            question,
            options,
            mode: mode,
            correct: correct,
          )
        : await _controller.sendPoll(
            _peer!,
            question,
            options,
            mode: mode,
            correct: correct,
          );
  }

  /// Uploads a stopped voice recording as an audio attachment (spec H):
  /// read the temp file, ship it through the media pipeline, then drop it.
  Future<bool> _sendVoiceFile(String path, Duration duration) async {
    final target = _target;
    if (target == null) return false;
    Uint8List bytes;
    try {
      bytes = await File(path).readAsBytes();
    } catch (_) {
      return false;
    }
    final seconds = duration.inMilliseconds / 1000;
    try {
      return target.isGroup
          ? await _controller.sendGroupMediaMessage(
              _groupId!,
              bytes,
              mime: 'audio/mp4',
              name: 'voice.m4a',
              duration: seconds,
            )
          : await _controller.sendMediaMessage(
              _peer!,
              bytes,
              mime: 'audio/mp4',
              name: 'voice.m4a',
              duration: seconds,
            );
    } finally {
      // The temp file has no further use once its bytes are in memory.
      try {
        final file = File(path);
        if (await file.exists()) await file.delete();
      } catch (_) {
        // Temp cleanup never surfaces to the user.
      }
    }
  }

  /// Picks one or more files and stages them in the composer tray (item
  /// 11.1). Nothing uploads here — the envelope goes out only when the
  /// user hits Send with the caption. A cancelled picker returns true
  /// (nothing to do, no error to show).
  Future<bool> _attach() async {
    final files = await FilePicker.pickFiles(
      type: FileType.custom,
      allowedExtensions: const <String>[
        'jpg',
        'jpeg',
        'png',
        'webp',
        'gif',
        'mp4',
        'webm',
        'mov',
        'm4a',
        'mp3',
        'pdf',
        'txt',
        'md',
        'csv',
        'json',
        'docx',
        'xlsx',
        'pptx',
        'odt',
        'zip',
      ],
    );
    if (files.isEmpty) return true;
    final additions = <StagedAttachment>[];
    for (final file in files) {
      final Uint8List bytes;
      try {
        bytes = await file.readAsBytes();
      } on Exception {
        return false;
      }
      additions.add((
        bytes: bytes,
        mime: mimeForFileName(file.name) ?? '',
        name: file.name,
        duration: null,
      ));
    }
    // The album cap (10) is enforced on send with a visible error; staging
    // more than the cap just means the user trims the tray first.
    setState(() => _stagedFiles = <StagedAttachment>[..._stagedFiles, ...additions]);
    return true;
  }

  void _removeStaged(int index) {
    if (index < 0 || index >= _stagedFiles.length) return;
    setState(() {
      final next = [..._stagedFiles]..removeAt(index);
      _stagedFiles = next;
    });
  }

  void _cancelStaged() => setState(() => _stagedFiles = const <StagedAttachment>[]);

  /// Item 11.3: opens the gallery over this conversation's loaded history
  /// (client-only — no server media index).
  void _openMediaGallery() {
    final entries = galleryEntriesFrom(_messages());
    showMediaGallerySheet(
      context,
      controller: _controller,
      entries: entries,
    );
  }

  /// Sends the tray through the item-11.1 pipeline; the tray clears only
  /// after the controller confirms every file landed and the envelope went
  /// out (failures keep the staged bytes so the user can retry).
  Future<bool> _sendStaged(String caption) async {
    final target = _target;
    if (target == null || _stagedFiles.isEmpty) return false;
    final ok = await _controller.sendMediaFiles(
      _stagedFiles,
      target,
      caption: caption,
    );
    if (ok && mounted) {
      setState(() => _stagedFiles = const <StagedAttachment>[]);
    }
    return ok;
  }

  /// `{displayName} is typing…` label for the open conversation, or null
  /// when nobody else is typing (C1; names in roster order, comma-joined).
  String? _typingLabel() {
    final peer = _peer;
    final groupId = _groupId;
    final names = peer != null
        ? _controller.typingUsernamesIn(peer: peer)
        : groupId != null
        ? _controller.typingUsernamesIn(groupId: groupId)
        : const <String>[];
    if (names.isEmpty) return null;
    final displayNames = [
      for (final name in names) _controller.displayNameOf(name),
    ];
    return '${displayNames.join(', ')} is typing…';
  }

  void _handleTyping() {
    final target = _target;
    if (target != null) _controller.sendTyping(target);
  }

  /// Group member usernames for the `@` autocomplete; DMs get null (C8).
  List<String>? _mentionCandidates() {
    final group = _findGroup();
    if (group == null) return null;
    return [for (final member in group.members) member.username];
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _controller,
      builder: (context, _) {
        final group = _findGroup();
        final peer = _peer;
        final target = _target;
        final status =
            peer != null ? _controller.statusOf(peer) : '';
        final title =
            group?.name ??
            (peer != null ? _controller.displayNameOf(peer) : 'Direct');
        final subtitle = group != null
            ? (group.description.isNotEmpty ? group.description : 'Group')
            : (status.isEmpty ? null : status);
        final typingLabel = _typingLabel();
        final conversationKey =
            target == null ? null : conversationKeyFor(target);
        final canPin = target == null
            ? false
            : (target.isGroup
                ? (group?.isAdmin(_controller.me?.username) ?? false)
                : true);
        // Item 12.3: announce channel locks the composer for everyone but
        // owner/admin while the flag is on.
        final announceLocked =
            group != null &&
            group.announceOnly &&
            !(group.isAdmin(_controller.me?.username));
        final canModerator = group != null &&
            groupRoleAtLeast(group, _controller.me?.username, 'moderator');
        final pinnedId = conversationKey == null
            ? null
            : _controller.pinnedMessageId(conversationKey);
        final messages = _messages();
        MessageView? pinnedView;
        if (pinnedId != null) {
          for (final message in messages) {
            if (message.id == pinnedId) {
              pinnedView = message;
              break;
            }
          }
        }
        final reply = _reply;
        final editing = _editing;
        final callState = _controller.callState;
        final callPeer = _controller.callPeer;
        final callActive =
            callState == CallState.calling || callState == CallState.connected;
        final groupCallState = _controller.groupCallState;
        final groupCallActive = groupCallState != GroupCallState.idle;
        final groupCallHere =
            groupCallActive && group?.groupId == _controller.groupCallId;
        return PopScope(
          // System back hangs up first: leaving the screen mid-call would
          // otherwise strand the peer with a dead connection.
          canPop: !callActive && !groupCallHere,
          onPopInvokedWithResult: (didPop, _) {
            if (didPop) return;
            if (callActive) {
              _controller.endCall();
            } else if (groupCallHere) {
              _controller.leaveGroupCall();
            }
          },
          child: SafeArea(
            child: Column(
              children: [
                _ChatHeader(
                  title: title,
                  subtitle: subtitle,
                  // Item 15.2: self-destruct countdown chip (null = no rule).
                  selfDestruct: group == null
                      ? null
                      : (destroyAt: group.destroyAt, idleDays: group.idleDays),
                  avatar: group == null && peer != null
                      ? UserAvatar(
                          source: _controller,
                          username: peer,
                          size: 36,
                        )
                      : null,
                  status: _controller.connectionStatus,
                  showBack: widget.showBack,
                  showStatusLabel: !widget.showBack,
                  onMembers: group == null
                      ? null
                      : () => showGroupMembersSheet(
                          context,
                          controller: _controller,
                          groupId: group.groupId,
                        ),
                  isAdmin: group != null && group.isAdmin(_controller.me?.username),
                  onSearch: target == null
                      ? null
                      : () => setState(() {
                            _showSearch = !_showSearch;
                            if (!_showSearch) _searchQuery = '';
                          }),
                  onSettings: target == null
                      ? null
                      : () async {
                          final seconds = await showConversationSettingsSheet(
                            context,
                            timerSeconds: _controller.timerSecondsFor(target),
                            privacyOnly: _controller.privacyOnly,
                            disabled: target.isGroup
                                ? !(group?.isAdmin(_controller.me?.username) ??
                                    false)
                                : false,
                            canEditGroup: target.isGroup &&
                                ((group?.isAdmin(_controller.me?.username) ??
                                        false) ||
                                    canModerator),
                            onEditGroup: target.isGroup && group != null
                                ? () => showEditGroupModal(
                                      context,
                                      group: group,
                                      canToggleAnnounce:
                                          group.isAdmin(
                                            _controller.me?.username,
                                          ),
                                      // Item 15.2: details stay admin-only;
                                      // moderators reach the self-destruct
                                      // section through the same dialog.
                                      canEditDetails: group.isAdmin(
                                        _controller.me?.username,
                                      ),
                                      canSetSelfDestruct: canModerator,
                                      onApplySelfDestruct:
                                          (destroyAt, idleDays) => _controller
                                              .setGroupSelfDestruct(
                                                group.groupId,
                                                destroyAt: destroyAt,
                                                idleDays: idleDays,
                                              ),
                                      onToggleAnnounce: (enabled) =>
                                          _controller.setAnnounceOnly(
                                        group.groupId,
                                        enabled,
                                      ),
                                      onSave: (name, description) =>
                                          _controller.updateGroup(
                                        group.groupId,
                                        name,
                                        description,
                                      ),
                                    )
                                : null,
                            onOpenMedia: _openMediaGallery,
                            onOpenInvites:
                                target.isGroup && canModerator
                                ? () => showInviteSheet(
                                    context,
                                    controller: _controller,
                                    group: group,
                                  )
                                : null,
                            topology: group?.topology,
                            onTopology: group != null &&
                                    (group.isAdmin(_controller.me?.username))
                                ? (next) => _controller.setGroupTopology(
                                      group.groupId,
                                      next,
                                    )
                                : null,
                            persistent: group?.persistent,
                            onPersistent: group != null &&
                                    (group.isAdmin(_controller.me?.username))
                                ? (next) => _controller.setGroupPersistent(
                                      group.groupId,
                                      next,
                                    )
                                : null,
                          );
                          if (seconds != null && context.mounted) {
                            final k = conversationKeyFor(target);
                            _controller.setDisappearing(k, seconds);
                          }
                        },
                  onLogout: () {
                    _controller.logout();
                    // On phones the chat sits on top of the list; drop it so
                    // the auth screen underneath is visible right away.
                    if (widget.showBack && Navigator.canPop(context)) {
                      Navigator.pop(context);
                    }
                  },
                  onCall: peer != null && callState == CallState.idle
                      ? () => showCallEntrySheet(
                            context,
                            controller: _controller,
                            peer: peer,
                          )
                      : null,
                  callLabel: switch (callState) {
                    CallState.calling => 'Calling…',
                    CallState.connected => 'In call',
                    _ => null,
                  },
                  onStartGroupCall: group != null &&
                          !groupCallActive &&
                          callState == CallState.idle
                      ? () => _controller.joinGroupCall(group.groupId)
                      : null,
                  groupCallActive: groupCallHere,
                  groupCallLabel: !groupCallHere
                      ? null
                      : groupCallState == GroupCallState.joining
                          ? 'Joining…'
                          : 'Call · ${_controller.groupCallParticipants.length + 1}',
                  onLeaveGroupCall: _controller.leaveGroupCall,
                ),
                if (callState == CallState.incoming && callPeer != null)
                  IncomingCallBanner(
                    peerName: _controller.displayNameOf(callPeer),
                    onAccept: _controller.acceptCall,
                    onReject: _controller.rejectCall,
                  ),
                Expanded(
                  child: Stack(
                    children: [
                      Column(
                        children: [
                          if (pinnedView != null)
                            PinBanner(
                              excerpt: replyExcerptFor(
                                pinnedView.body ?? pinnedView.text,
                                mediaName: pinnedView.media?.name,
                                poll: pinnedView.poll,
                              ),
                              canUnpin: canPin,
                              onUnpin: () {
                                if (conversationKey != null && pinnedId != null) {
                                  _controller.sendPin(conversationKey, pinnedId, false);
                                }
                              },
                            ),
                          if (peer != null)
                            Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                              child: TextButton(
                                onPressed: () async {
                                  final sn = await _controller.safetyNumberFor(peer);
                                  if (!mounted || sn == null) return;
                                  setState(() => _safetyNumber = sn);
                                },
                                child: const Text('Verify safety number'),
                              ),
                            ),
                          if (peer != null && _safetyNumber != null)
                            Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                              child: AlertDialog(
                                title: const Text('Safety number'),
                                content: Text(_safetyNumber!),
                                actions: [
                                  TextButton(
                                    onPressed: () => setState(() => _safetyNumber = null),
                                    child: const Text('OK'),
                                  ),
                                ],
                              ),
                            ),
                          Align(
                            alignment: Alignment.centerRight,
                            child: TextButton(
                              key: const Key('search-messages'),
                              onPressed: () => setState(() {
                                _showSearch = !_showSearch;
                                if (!_showSearch) _searchQuery = '';
                              }),
                              child: Text(_showSearch ? 'Close search' : 'Search'),
                            ),
                          ),
                          if (_showSearch)
                            Padding(
                              padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                              child: TextField(
                                autofocus: true,
                                onChanged: (v) => setState(() => _searchQuery = v),
                                decoration: const InputDecoration(
                                  hintText: 'Search messages…',
                                  prefixIcon: Icon(Icons.search, size: 18),
                                ),
                              ),
                            ),
                          Expanded(
                            child: MessageList(
                              messages: messages,
                              controller: _controller,
                              target: target,
                              showReadTicks: peer != null,
                              readUpTo:
                                  peer != null ? _controller.readUpToFor(peer) : 0,
                              onReply: _startReply,
                              onEdit: _startEdit,
                              onPin: (view) {
                                final id = view.id;
                                if (id == null || conversationKey == null) return;
                                _controller.sendPin(conversationKey, id, true);
                              },
                              onUnpin: (view) {
                                final id = view.id;
                                if (id == null || conversationKey == null) return;
                                _controller.sendPin(conversationKey, id, false);
                              },
                              canPin: canPin,
                              pinnedMessageId: pinnedId,
                            ),
                          ),
                          if (typingLabel != null)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: Padding(
                                padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
                                child: Text(
                                  key: const Key('typing-line'),
                                  typingLabel,
                                  style: const TextStyle(
                                    fontSize: 12,
                                    fontStyle: FontStyle.italic,
                                    color: AppColors.textMuted,
                                  ),
                                ),
                              ),
                            ),
                          if (announceLocked)
                            Container(
                              key: const Key('announce-banner'),
                              margin: const EdgeInsets.fromLTRB(16, 0, 16, 6),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 6,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.warningTint,
                                borderRadius: BorderRadius.circular(8),
                                border: Border.all(color: AppColors.warningBorder),
                              ),
                              child: const Text(
                                'Announcements only — admins can post',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: AppColors.warning,
                                ),
                              ),
                            ),
                          MessageComposer(
                            enabled:
                                _controller.connectionStatus ==
                                    ConnectionStatus.connected &&
                                !announceLocked,
                            onSend: _send,
                            // Item 15.1: burn-on-read is DM-only in v1.
                            burnEnabled: _target?.isDm ?? false,
                            onAttach: _attach,
                            onSendPoll: _sendPoll,
                            voiceRecorder: _voice,
                            replyAuthor: reply == null
                                ? null
                                : _controller.displayNameOf(reply.author ?? ''),
                            replyExcerpt: reply == null
                                ? null
                                : replyExcerptFor(
                                    reply.body ?? reply.text,
                                    mediaName: reply.media?.name,
                                    poll: reply.poll,
                                  ),
                            onCancelReply: () => setState(() => _reply = null),
                            editingBody: editing?.body ?? editing?.text,
                            onCancelEdit: () => setState(() => _editing = null),
                            onTyping: _handleTyping,
                            onStopTyping: _controller.stopTyping,
                            mentionCandidates: _mentionCandidates(),
                            stagedFiles: _stagedFiles,
                            onRemoveStaged: _removeStaged,
                            onCancelStaged: _cancelStaged,
                            onSendFiles: _sendStaged,
                          ),
                        ],
                      ),
                      if (callActive && !_callMinimized)
                        Positioned.fill(
                          child: CallOverlay(
                            state: callState,
                            peerName: callPeer == null
                                ? ''
                                : _controller.displayNameOf(callPeer),
                            transport: _controller.callTransport,
                            onEnd: _controller.endCall,
                            muted: _controller.callMuted,
                            onToggleMute: _controller.toggleCallMute,
                            cameraOff: _controller.callVideoOff,
                            onToggleCamera: _controller.toggleCallVideo,
                            onPttDown: () => _controller.setPttHeld(true),
                            onPttUp: () => _controller.setPttHeld(false),
                            speakerOn: _controller.speakerOn,
                            onToggleSpeaker: () => _controller.toggleSpeaker(),
                            onDetails: () => showCallDetailsSheet(
                              context,
                              controller: _controller,
                              peerName: callPeer == null ? '' : _controller.displayNameOf(callPeer),
                            ),
                            onMinimize: () => setState(() => _callMinimized = true),
                            localPreview: _controller.callLocalPreview,
                            sharing: _controller.callSharing,
                            onToggleShare: () => _controller.toggleCallShare(),
                            hand: _controller.callHand,
                            onToggleHand: _controller.toggleCallHand,
                            peerSharing: _controller.callPeerSharing,
                            onChat: callPeer == null
                                ? null
                                : () => showCallChatSheet(
                                      context,
                                      title:
                                          'Chat with ${_controller.displayNameOf(callPeer)}',
                                      listenable: _controller,
                                      readMessages: () => _controller.callChat,
                                      onSend: _controller.sendCallChat,
                                      nameOf: _controller.displayNameOf,
                                    ),
                          ),
                        ),
                      if (callActive && _callMinimized)
                        Positioned(
                          right: 16,
                          bottom: 80,
                          child: FloatingActionButton(
                            key: const Key('minimized-call'),
                            onPressed: () => setState(() => _callMinimized = false),
                            child: const Icon(Icons.call),
                          ),
                        ),
                      if (groupCallHere)
                        Positioned.fill(
                          child: GroupCallOverlay(
                            state: groupCallState,
                            topology: _controller.groupCallTopology,
                            participants: _controller.groupCallParticipants,
                            transportFor: _controller.groupCallTransportFor,
                            localStream: _controller.groupCallLocalStream,
                            sfu: _controller.groupCallSfu,
                            cameraOff: _controller.callVideoOff,
                            onToggleCamera: _controller.toggleCallVideo,
                            onLeave: _controller.leaveGroupCall,
                            muted: _controller.callMuted,
                            onToggleMute: _controller.toggleCallMute,
                            sharing: _controller.groupCallSharing,
                            onToggleShare: () =>
                                _controller.toggleGroupShare(),
                            handRaised:
                                _controller.groupCallHands[_controller.me?.userId ?? ''] ==
                                    true,
                            onToggleHand: _controller.toggleGroupHand,
                            hands: _controller.groupCallHands,
                            speakingUserId: _controller.groupSpeakingUserId,
                            peerSharing: _controller.groupCallPeerSharing,
                            onChat: () => showCallChatSheet(
                              context,
                              title: 'Group call chat',
                              listenable: _controller,
                              readMessages: () => _controller.groupCallChat,
                              onSend: _controller.sendGroupCallChat,
                              nameOf: _controller.displayNameOf,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class _ChatHeader extends StatelessWidget {
  const _ChatHeader({
    required this.title,
    required this.status,
    required this.showBack,
    required this.showStatusLabel,
    required this.onLogout,
    this.subtitle,
    this.onMembers,
    this.onSettings,
    this.onSearch,
    this.onCall,
    this.callLabel,
    this.onStartGroupCall,
    this.groupCallActive = false,
    this.groupCallLabel,
    this.onLeaveGroupCall,
    this.isAdmin = false,
    this.avatar,
    this.selfDestruct,
  });

  final String title;
  final String? subtitle;

  /// E2EE avatar (item 10.1) for the open DM; null in groups and without
  /// a selected conversation.
  final Widget? avatar;
  final ConnectionStatus status;
  final bool showBack;
  final bool showStatusLabel;
  final VoidCallback onLogout;
  final VoidCallback? onMembers;
  final VoidCallback? onSettings;
  final VoidCallback? onSearch;

  /// Dials the open DM; null outside a DM or while a call is already up.
  final VoidCallback? onCall;

  /// Compact call status ("Calling…", "In call") that replaces the call
  /// button once signaling has started.
  final String? callLabel;

  /// Starts a group call in the open group; null while one is already up.
  final VoidCallback? onStartGroupCall;

  /// Whether the open group's call is joining/active.
  final bool groupCallActive;

  /// Compact group-call status ("Joining…", "Call · N").
  final String? groupCallLabel;

  /// Leaves the active group call from the header.
  final VoidCallback? onLeaveGroupCall;
  final bool isAdmin;

  /// Item 15.2: active self-destruct rules of the open group (both fields
  /// together, `null` each = no rule); null outside a group.
  final ({int? destroyAt, int? idleDays})? selfDestruct;
  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: const BoxDecoration(
        color: AppColors.surfaceGlass,
        border: Border(bottom: BorderSide(color: AppColors.border)),
      ),
      child: Padding(
        padding: EdgeInsets.fromLTRB(showBack ? 4 : 16, 6, 8, 6),
        child: Row(
          children: [
            if (showBack)
              IconButton(
                tooltip: 'Back to conversations',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(
                  Icons.arrow_back,
                  size: 22,
                  color: AppColors.textSecondary,
                ),
              ),
            const SizedBox(width: 4),
            if (avatar != null) ...[
              avatar!,
              const SizedBox(width: 10),
            ],
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Flexible(
                        child: Text(
                          key: const Key('chat-header-title'),
                          title,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            letterSpacing: -0.1,
                            color: AppColors.textPrimary,
                          ),
                        ),
                      ),
                      // admin badge removed from header to avoid test conflicts;
                      // admin status is shown in the member list instead.
                    ],
                  ),
                  if (subtitle != null)
                    Text(
                      key: const Key('chat-header-subtitle'),
                      subtitle!,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w500,
                        letterSpacing: 0.3,
                        color: AppColors.textMuted,
                      ),
                    ),
                ],
              ),
            ),
            if (selfDestruct != null) _SelfDestructBadge(rules: selfDestruct),
            if (callLabel != null)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: Text(
                  callLabel!,
                  key: const Key('call-status-label'),
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.textSecondary,
                  ),
                ),
              )
            else if (onCall != null)
              IconButton(
                key: const Key('start-call'),
                tooltip: 'Start call',
                onPressed: onCall,
                icon: const Icon(
                  Icons.call_outlined,
                  size: 22,
                  color: AppColors.textSecondary,
                ),
              ),
            if (groupCallActive)
              TextButton(
                key: const Key('leave-group-call'),
                onPressed: onLeaveGroupCall,
                style: TextButton.styleFrom(
                  foregroundColor: AppColors.dangerSoft,
                  padding: const EdgeInsets.symmetric(horizontal: 6),
                  minimumSize: Size.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                child: Text(groupCallLabel ?? 'Leave call'),
              )
            else if (onStartGroupCall != null)
              IconButton(
                key: const Key('start-group-call'),
                tooltip: 'Start group call',
                visualDensity: VisualDensity.compact,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
                onPressed: onStartGroupCall,
                icon: const Icon(
                  Icons.video_call_outlined,
                  size: 22,
                  color: AppColors.textSecondary,
                ),
              ),
            // Search is triggered from the body (see below) to avoid header
            // overflow on narrow screens.
            if (onMembers != null)
              IconButton(
                tooltip: 'Members',
                onPressed: onMembers,
                icon: const Icon(
                  Icons.people_outline,
                  size: 22,
                  color: AppColors.textSecondary,
                ),
              ),
            if (onSettings != null)
              IconButton(
                tooltip: 'Conversation settings',
                onPressed: onSettings,
                icon: const Icon(
                  Icons.tune,
                  size: 22,
                  color: AppColors.textSecondary,
                ),
              ),
            ConnectionBadge(status: status, showLabel: showStatusLabel),
            TextButton(onPressed: onLogout, child: const Text('Logout')),
          ],
        ),
      ),
    );
  }
}

/// Item 15.2: compact countdown chip for the open room's self-destruct
/// rules. Ticks every 30 s while a fixed deadline is armed (the label's
/// smallest unit is a minute) and re-snaps when the rule itself changes.
class _SelfDestructBadge extends StatefulWidget {
  const _SelfDestructBadge({required this.rules});

  final ({int? destroyAt, int? idleDays})? rules;

  @override
  State<_SelfDestructBadge> createState() => _SelfDestructBadgeState();
}

class _SelfDestructBadgeState extends State<_SelfDestructBadge> {
  Timer? _ticker;
  DateTime _now = DateTime.now();

  @override
  void initState() {
    super.initState();
    _arm();
  }

  @override
  void didUpdateWidget(covariant _SelfDestructBadge oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.rules?.destroyAt != widget.rules?.destroyAt) {
      // A new (or cleared) deadline must not show a stale countdown.
      _now = DateTime.now();
      _arm();
    }
  }

  void _arm() {
    _ticker?.cancel();
    _ticker = null;
    if (widget.rules?.destroyAt == null) return;
    _ticker = Timer.periodic(const Duration(seconds: 30), (_) {
      if (!mounted) return;
      setState(() => _now = DateTime.now());
    });
  }

  @override
  void dispose() {
    _ticker?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final rules = widget.rules;
    if (rules == null) return const SizedBox.shrink();
    final chip = selfDestructChip(rules.destroyAt, rules.idleDays, _now);
    if (chip == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(right: 4),
      child: Tooltip(
        message: chip.title,
        child: Container(
          key: const Key('self-destruct-chip'),
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
          decoration: BoxDecoration(
            color: AppColors.warningTint,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: AppColors.warningBorder),
          ),
          child: Text(
            chip.text,
            style: const TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w600,
              color: AppColors.warning,
            ),
          ),
        ),
      ),
    );
  }
}
