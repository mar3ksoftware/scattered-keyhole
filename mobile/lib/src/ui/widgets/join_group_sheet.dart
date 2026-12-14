import 'package:flutter/material.dart';

import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

/// Bottom sheet for paste-to-join (Item 12.1): the link's key is hashed
/// on-device and only the digest reaches the server.
void showJoinGroupSheet(
  BuildContext context, {
  required ChatController controller,
  String? initialText,
}) {
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (sheetContext) =>
        JoinGroupSheet(controller: controller, initialText: initialText),
  );
}

class JoinGroupSheet extends StatefulWidget {
  const JoinGroupSheet({
    super.key,
    required this.controller,
    this.initialText,
  });

  final ChatController controller;
  final String? initialText;

  @override
  State<JoinGroupSheet> createState() => _JoinGroupSheetState();
}

class _JoinGroupSheetState extends State<JoinGroupSheet> {
  late final TextEditingController _textController = TextEditingController(
    text: widget.initialText ?? '',
  );
  bool _submitting = false;

  @override
  void dispose() {
    _textController.dispose();
    super.dispose();
  }

  Future<void> _join() async {
    if (_submitting) return;
    final raw = _textController.text.trim();
    if (raw.isEmpty) return;
    setState(() => _submitting = true);
    final ok = await widget.controller.joinGroupViaLink(raw);
    if (!mounted) return;
    setState(() => _submitting = false);
    if (ok) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      child: SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 36,
                height: 4,
                decoration: BoxDecoration(
                  color: AppColors.borderStrong,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            const SizedBox(height: 14),
            const Text(
              'Join a group',
              style: TextStyle(
                fontSize: 18,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 6),
            const Text(
              'Paste an invite link you received. The key is hashed on this '
              'device — the server never sees it.',
              style: TextStyle(fontSize: 12, color: AppColors.textMuted),
            ),
            const SizedBox(height: 12),
            TextField(
              key: const Key('join-link-field'),
              controller: _textController,
              minLines: 2,
              maxLines: 4,
              style: const TextStyle(fontSize: 13, color: AppColors.textBody),
              decoration: InputDecoration(
                hintText: 'sk://join?room=…&key=…',
                isDense: true,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10),
                  borderSide: const BorderSide(color: AppColors.border),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10),
                  borderSide: const BorderSide(color: AppColors.border),
                ),
                focusedBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10),
                  borderSide: const BorderSide(
                    color: AppColors.accent,
                    width: 1.5,
                  ),
                ),
              ),
            ),
            const SizedBox(height: 12),
            FilledButton(
              key: const Key('join-submit'),
              onPressed: _submitting ? null : _join,
              child: Text(_submitting ? 'Joining…' : 'Join group'),
            ),
          ],
        ),
      ),
    );
  }
}
