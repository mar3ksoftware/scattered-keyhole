import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

/// Item 12.4 — reason chips only (enum, no free text): the server stores
/// a salted hash row and answers with a generic ack.
Future<void> showReportDialog(
  BuildContext context, {
  required ChatController controller,
  required String kind,
  required String target,
  String? targetId,
}) {
  return showDialog<void>(
    context: context,
    builder: (dialogContext) => ReportDialog(
      controller: controller,
      kind: kind,
      target: target,
      targetId: targetId,
    ),
  );
}

const _reasons = <(String, String)>[
  ('spam', 'Spam'),
  ('abuse', 'Abuse'),
  ('other', 'Other'),
];

class ReportDialog extends StatefulWidget {
  const ReportDialog({
    super.key,
    required this.controller,
    required this.kind,
    required this.target,
    this.targetId,
  });

  final ChatController controller;
  final String kind;
  final String target;
  final String? targetId;

  @override
  State<ReportDialog> createState() => _ReportDialogState();
}

class _ReportDialogState extends State<ReportDialog> {
  String? _reason;
  bool _sent = false;

  void _submit() {
    final reason = _reason;
    if (reason == null || _sent) return;
    widget.controller.sendReport(
      ReportSendPayload(
        kind: widget.kind,
        target: widget.target,
        targetId: widget.targetId,
        reason: reason,
      ),
    );
    setState(() => _sent = true);
    Future<void>.delayed(const Duration(milliseconds: 700), () {
      if (mounted) Navigator.of(context).pop();
    });
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.kind == 'user' ? 'Report user' : 'Report message'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            widget.target,
            style: const TextStyle(fontSize: 13, color: AppColors.textMuted),
          ),
          const SizedBox(height: 8),
          const Text(
            'Only a hashed record is stored — no reason text, no content.',
            style: TextStyle(fontSize: 12, color: AppColors.textMuted),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            children: [
              for (final entry in _reasons)
                ChoiceChip(
                  key: Key('report-reason-${entry.$1}'),
                  label: Text(entry.$2, style: const TextStyle(fontSize: 13)),
                  selected: _reason == entry.$1,
                  onSelected: _sent
                      ? null
                      : (_) => setState(() => _reason = entry.$1),
                ),
            ],
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(
          key: const Key('report-submit'),
          onPressed: _reason == null || _sent ? null : _submit,
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.danger,
            foregroundColor: Colors.white,
          ),
          child: Text(_sent ? 'Sent ✓' : 'Report'),
        ),
      ],
    );
  }
}
