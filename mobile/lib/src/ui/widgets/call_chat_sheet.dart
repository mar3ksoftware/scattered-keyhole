import 'package:flutter/material.dart';

import '../../calls/call_chat.dart';
import '../theme/app_theme.dart';

/// Bottom sheet with the in-call transcript and a composer (Item 13).
///
/// Messages live in the controller only and are wiped when the call ends;
/// nothing here is persisted or rendered outside the live call.
Future<void> showCallChatSheet(
  BuildContext context, {
  required String title,
  required Listenable listenable,
  required List<CallChatMessage> Function() readMessages,
  required Future<bool> Function(String text) onSend,
  required String Function(String username) nameOf,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (sheetContext) => CallChatSheet(
      title: title,
      listenable: listenable,
      readMessages: readMessages,
      onSend: onSend,
      nameOf: nameOf,
    ),
  );
}

class CallChatSheet extends StatefulWidget {
  const CallChatSheet({
    super.key,
    required this.title,
    required this.listenable,
    required this.readMessages,
    required this.onSend,
    required this.nameOf,
  });

  final String title;

  /// Controller: the transcript getter hands out fresh copies, so the
  /// sheet re-reads it on every notification instead of caching a list.
  final Listenable listenable;
  final List<CallChatMessage> Function() readMessages;
  final Future<bool> Function(String text) onSend;
  final String Function(String username) nameOf;

  @override
  State<CallChatSheet> createState() => _CallChatSheetState();
}

class _CallChatSheetState extends State<CallChatSheet> {
  final TextEditingController _composer = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _composer.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    if (_sending) return;
    final text = _composer.text;
    if (text.trim().isEmpty) return;
    setState(() => _sending = true);
    final sent = await widget.onSend(text);
    if (!mounted) return;
    if (sent) _composer.clear();
    setState(() => _sending = false);
  }

  @override
  Widget build(BuildContext context) {
    // Reverse list + reverse viewport: newest at the bottom, pinned there.
    return ListenableBuilder(
      listenable: widget.listenable,
      builder: (context, _) => _body(context),
    );
  }

  Widget _body(BuildContext context) {
    final messages = widget.readMessages();
    return Padding(
      padding:
          EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      widget.title,
                      key: const Key('call-chat-title'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w600,
                        color: AppColors.textPrimary,
                      ),
                    ),
                  ),
                  IconButton(
                    key: const Key('call-chat-close'),
                    onPressed: () => Navigator.of(context).pop(),
                    icon: const Icon(
                      Icons.close,
                      size: 20,
                      color: AppColors.textSecondary,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              if (messages.isEmpty)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 12),
                  child: Text(
                    'No messages yet — they vanish with the call.',
                    key: Key('call-chat-empty'),
                    style: TextStyle(fontSize: 12, color: AppColors.textMuted),
                  ),
                )
              else
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxHeight: MediaQuery.of(context).size.height * 0.4,
                  ),
                  child: ListView.builder(
                    reverse: true,
                    padding: EdgeInsets.zero,
                    itemCount: messages.length,
                    itemBuilder: (context, index) {
                      final message = messages[messages.length - 1 - index];
                      return Padding(
                        padding: const EdgeInsets.symmetric(vertical: 3),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Flexible(
                              child: Text(
                                message.self
                                    ? message.text
                                    : '${widget.nameOf(message.fromUsername)}: '
                                        '${message.text}',
                                key: Key('call-chat-message-$index'),
                                style: TextStyle(
                                  fontSize: 13,
                                  color: message.self
                                      ? AppColors.textPrimary
                                      : AppColors.textSecondary,
                                ),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
                  ),
                ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('call-chat-input'),
                      controller: _composer,
                      maxLength: callChatMaxChars,
                      minLines: 1,
                      maxLines: 3,
                      buildCounter: (_, {
                        required currentLength,
                        required maxLength,
                        required isFocused,
                      }) =>
                          null,
                      decoration: const InputDecoration(
                        counterText: '',
                        hintText: 'Message the call…',
                        isDense: true,
                        border: OutlineInputBorder(),
                      ),
                      onSubmitted: (_) => _send(),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton(
                    key: const Key('call-chat-send'),
                    onPressed: _sending ? null : _send,
                    icon: const Icon(Icons.send, size: 20),
                    color: AppColors.accentSoft,
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
