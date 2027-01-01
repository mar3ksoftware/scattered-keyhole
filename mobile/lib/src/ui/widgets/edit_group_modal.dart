import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../utils/group_meta.dart';

/// Dialog for editing a group's name and description (spec A), plus the
/// moderator-gated self-destruct rules (Item 15.2).
class EditGroupModal extends StatefulWidget {
  const EditGroupModal({
    super.key,
    required this.group,
    required this.onSave,
    required this.onClose,
    this.canToggleAnnounce = false,
    this.onToggleAnnounce,
    this.canEditDetails = true,
    this.canSetSelfDestruct = false,
    this.onApplySelfDestruct,
  });

  final GroupInfo group;
  final void Function(String name, String description) onSave;
  final VoidCallback onClose;

  /// Item 12.3: announce-channel toggle, owner/admin only (hidden
  /// otherwise).
  final bool canToggleAnnounce;
  final ValueChanged<bool>? onToggleAnnounce;

  /// Item 15.2: details stay admin-only; moderators may open the dialog
  /// for the self-destruct section alone (the server enforces the same
  /// split on the underlying events).
  final bool canEditDetails;
  final bool canSetSelfDestruct;

  /// Applies both rule fields at once — `null` clears that rule (the
  /// `group:selfdestruct:changed` broadcast carries full state back).
  final void Function(int? destroyAt, int? idleDays)? onApplySelfDestruct;

  @override
  State<EditGroupModal> createState() => _EditGroupModalState();
}

class _EditGroupModalState extends State<EditGroupModal> {
  late final TextEditingController _nameController =
      TextEditingController(text: widget.group.name);
  late final TextEditingController _descriptionController =
      TextEditingController(text: widget.group.description);
  late final TextEditingController _idleController;
  bool _announce = false;
  DateTime? _destroyAt;

  @override
  void initState() {
    super.initState();
    _announce = widget.group.announceOnly;
    final destroyAt = widget.group.destroyAt;
    _destroyAt = destroyAt == null
        ? null
        : DateTime.fromMillisecondsSinceEpoch(destroyAt);
    final idleDays = widget.group.idleDays;
    _idleController = TextEditingController(
      text: idleDays != null && idleDays > 0 ? '$idleDays' : '',
    );
  }

  @override
  void dispose() {
    _nameController.dispose();
    _descriptionController.dispose();
    _idleController.dispose();
    super.dispose();
  }

  bool get _canSave => canSaveGroupEdit(
        _nameController.text,
        _descriptionController.text,
      );

  void _save() {
    if (!_canSave) return;
    widget.onSave(_nameController.text, _descriptionController.text);
  }

  /// Both rules always travel together; `null` clears that rule.
  (int?, int?)? get _selfDestructPatch => parseSelfDestructForm(
        destroyAt: _destroyAt,
        idleInput: _idleController.text,
        now: DateTime.now(),
      );

  Future<void> _pickDeadline() async {
    final now = DateTime.now();
    final initial = _destroyAt;
    final initialDate =
        initial != null && initial.isAfter(now) ? initial : now.add(const Duration(hours: 1));
    final date = await showDatePicker(
      context: context,
      initialDate: initialDate,
      firstDate: now,
      lastDate: now.add(selfDestructHorizon),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(initialDate),
    );
    if (time == null || !mounted) return;
    setState(() {
      _destroyAt = DateTime(date.year, date.month, date.day, time.hour, time.minute);
    });
  }

  @override
  Widget build(BuildContext context) {
    final patch = _selfDestructPatch;
    final showSelfDestruct =
        widget.canSetSelfDestruct && widget.onApplySelfDestruct != null;
    final deadlineLabel = _destroyAt == null
        ? 'No deadline'
        : _formatDeadline(_destroyAt!);

    return AlertDialog(
      title: const Text('Edit group'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (widget.canEditDetails) ...[
              TextField(
                key: const Key('edit-group-name'),
                controller: _nameController,
                onChanged: (_) => setState(() {}),
                maxLength: maxGroupNameLength,
                decoration: const InputDecoration(labelText: 'Group name'),
              ),
              const SizedBox(height: 8),
              TextField(
                key: const Key('edit-group-description'),
                controller: _descriptionController,
                onChanged: (_) => setState(() {}),
                maxLength: maxGroupDescriptionLength,
                maxLines: 3,
                decoration: const InputDecoration(labelText: 'Description'),
              ),
            ],
            if (widget.canToggleAnnounce && widget.onToggleAnnounce != null)
              SwitchListTile(
                key: const Key('announce-toggle'),
                contentPadding: EdgeInsets.zero,
                title: const Text('Announcements only', style: TextStyle(fontSize: 14)),
                subtitle: const Text(
                  'Only owner and admins can post; members just read.',
                  style: TextStyle(fontSize: 11),
                ),
                value: _announce,
                onChanged: (value) {
                  setState(() => _announce = value);
                  widget.onToggleAnnounce!(value);
                },
              ),
            if (showSelfDestruct) ...[
              const SizedBox(height: 8),
              const Text(
                'Self-destruct',
                key: Key('self-destruct-title'),
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 4),
              Row(
                children: [
                  Expanded(
                    child: Text(
                      deadlineLabel,
                      key: const Key('self-destruct-deadline'),
                      style: const TextStyle(fontSize: 12),
                    ),
                  ),
                  TextButton(
                    key: const Key('self-destruct-pick'),
                    onPressed: _pickDeadline,
                    child: const Text('Choose…'),
                  ),
                  if (_destroyAt != null)
                    TextButton(
                      key: const Key('self-destruct-clear'),
                      onPressed: () => setState(() => _destroyAt = null),
                      child: const Text('Clear'),
                    ),
                ],
              ),
              TextField(
                key: const Key('self-destruct-idle'),
                controller: _idleController,
                onChanged: (_) => setState(() {}),
                keyboardType: TextInputType.number,
                decoration: InputDecoration(
                  labelText: 'Destroy after idle days',
                  hintText: '0-$maxSelfDestructIdleDays (off)',
                  counterText: '',
                ),
              ),
              if (patch == null)
                const Padding(
                  key: Key('self-destruct-hint'),
                  padding: EdgeInsets.only(top: 4),
                  child: Text(
                    'Pick a future date within 400 days and an idle window '
                    'of 0–365 days (0 or empty clears the rule).',
                    style: TextStyle(fontSize: 11),
                  ),
                ),
              const SizedBox(height: 4),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  key: const Key('self-destruct-apply'),
                  onPressed: patch == null
                      ? null
                      : () => widget.onApplySelfDestruct!(patch.$1, patch.$2),
                  child: const Text('Apply self-destruct'),
                ),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: widget.onClose,
          child: const Text('Cancel'),
        ),
        if (widget.canEditDetails)
          ElevatedButton(
            onPressed: _canSave ? _save : null,
            child: const Text('Save'),
          ),
      ],
    );
  }

  static String _formatDeadline(DateTime at) {
    String two(int value) => value.toString().padLeft(2, '0');
    return '${at.year}-${two(at.month)}-${two(at.day)} ${two(at.hour)}:${two(at.minute)}';
  }
}

/// Shows the edit-group dialog.
Future<void> showEditGroupModal(
  BuildContext context, {
  required GroupInfo group,
  required void Function(String name, String description) onSave,
  bool canToggleAnnounce = false,
  ValueChanged<bool>? onToggleAnnounce,
  bool canEditDetails = true,
  bool canSetSelfDestruct = false,
  void Function(int? destroyAt, int? idleDays)? onApplySelfDestruct,
}) async {
  await showDialog<void>(
    context: context,
    builder: (dialogContext) => EditGroupModal(
      group: group,
      canToggleAnnounce: canToggleAnnounce,
      onToggleAnnounce: onToggleAnnounce,
      canEditDetails: canEditDetails,
      canSetSelfDestruct: canSetSelfDestruct,
      onApplySelfDestruct: (destroyAt, idleDays) {
        onApplySelfDestruct?.call(destroyAt, idleDays);
        Navigator.of(dialogContext).pop();
      },
      onSave: (name, description) {
        onSave(name, description);
        Navigator.of(dialogContext).pop();
      },
      onClose: () => Navigator.of(dialogContext).pop(),
    ),
  );
}
