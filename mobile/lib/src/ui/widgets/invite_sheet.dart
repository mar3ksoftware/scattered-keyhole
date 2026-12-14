import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'package:share_plus/share_plus.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';

/// Bottom sheet for moderator+ invite management (Item 12.1): create a
/// link (key generated here, only its hash reaches the server), show it
/// as text + QR, revoke active invites and decide queued join requests.
void showInviteSheet(
  BuildContext context, {
  required ChatController controller,
  required GroupInfo group,
}) {
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    builder: (sheetContext) =>
        InviteSheet(controller: controller, group: group),
  );
}

class InviteSheet extends StatefulWidget {
  const InviteSheet({super.key, required this.controller, required this.group});

  final ChatController controller;
  final GroupInfo group;

  @override
  State<InviteSheet> createState() => _InviteSheetState();
}

class _InviteSheetState extends State<InviteSheet> {
  static const _expiries = <(String, int)>[
    ('1 day', 1),
    ('7 days', 7),
    ('30 days', 30),
  ];
  static const _maxUsesOptions = <(String, int)>[
    ('1 use', 1),
    ('5 uses', 5),
    ('20 uses', 20),
    ('50 uses', 50),
  ];

  int _expiryDays = 7;
  int _maxUses = 5;
  bool _approval = false;
  bool _creating = false;
  String? _lastLink;
  bool _copied = false;

  @override
  void initState() {
    super.initState();
    widget.controller.listInvites(widget.group.groupId);
    widget.controller.loadJoinRequests(widget.group.groupId);
  }

  Future<void> _create() async {
    if (_creating) return;
    setState(() {
      _creating = true;
      _copied = false;
    });
    try {
      final link = await widget.controller.createInvite(
        widget.group.groupId,
        expiresMs: _expiryDays * 24 * 60 * 60 * 1000,
        maxUses: _maxUses,
        approval: _approval,
      );
      // Ordered on the socket: the create lands before this list request.
      widget.controller.listInvites(widget.group.groupId);
      if (mounted) {
        setState(() {
          _lastLink = link;
          _creating = false;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _creating = false);
    }
  }

  Future<void> _copy() async {
    final link = _lastLink;
    if (link == null) return;
    try {
      await Clipboard.setData(ClipboardData(text: link));
      if (mounted) setState(() => _copied = true);
    } catch (_) {
      // Clipboard unavailable — the link stays selectable on screen.
    }
  }

  Future<void> _share() async {
    final link = _lastLink;
    if (link == null) return;
    await SharePlus.instance.share(ShareParams(text: link));
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    final group = widget.group;
    return Material(
      // Material (not a bare colored Container) so the SwitchListTile's
      // ListTile paints against its own background — Flutter's assertion
      // rejects a ListTile under an opaque DecoratedBox.
      color: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        child: SingleChildScrollView(
          child: ListenableBuilder(
            listenable: controller,
            builder: (context, _) {
              final invites = controller.invitesFor(group.groupId);
              final requests = controller.joinRequestsFor(group.groupId);
              final active = [
                for (final invite in invites)
                  if (!invite.revoked) invite,
              ];
              return Column(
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
                    'Invites',
                    style: TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                  const SizedBox(height: 14),
                  const Text(
                    'CREATE LINK',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      letterSpacing: 0.8,
                      color: AppColors.textMuted,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    children: [
                      for (final entry in _expiries)
                        ChoiceChip(
                          key: Key('invite-expiry-${entry.$2}'),
                          label: Text(
                            entry.$1,
                            style: const TextStyle(fontSize: 12),
                          ),
                          selected: _expiryDays == entry.$2,
                          onSelected: (_) =>
                              setState(() => _expiryDays = entry.$2),
                          visualDensity: VisualDensity.compact,
                        ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    children: [
                      for (final entry in _maxUsesOptions)
                        ChoiceChip(
                          key: Key('invite-uses-${entry.$2}'),
                          label: Text(
                            entry.$1,
                            style: const TextStyle(fontSize: 12),
                          ),
                          selected: _maxUses == entry.$2,
                          onSelected: (_) =>
                              setState(() => _maxUses = entry.$2),
                          visualDensity: VisualDensity.compact,
                        ),
                    ],
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text(
                      'Require approval',
                      style: TextStyle(fontSize: 13, color: AppColors.textBody),
                    ),
                    subtitle: const Text(
                      'New members wait in a queue you approve.',
                      style: TextStyle(
                        fontSize: 11,
                        color: AppColors.textMuted,
                      ),
                    ),
                    value: _approval,
                    onChanged: (value) => setState(() => _approval = value),
                  ),
                  FilledButton(
                    key: const Key('invite-create'),
                    onPressed: _creating ? null : _create,
                    child: Text(_creating ? 'Creating…' : 'Create invite link'),
                  ),
                  if (_lastLink != null) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.fill,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Column(
                        children: [
                          SelectableText(
                            _lastLink!,
                            style: const TextStyle(
                              fontSize: 12,
                              color: AppColors.textBody,
                            ),
                          ),
                          const SizedBox(height: 10),
                          QrImageView(
                            key: const Key('invite-qr'),
                            data: _lastLink!,
                            size: 160,
                            backgroundColor: Colors.white,
                          ),
                          const SizedBox(height: 10),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              TextButton(
                                key: const Key('invite-copy'),
                                onPressed: _copy,
                                child: Text(_copied ? 'Copied ✓' : 'Copy'),
                              ),
                              TextButton(
                                key: const Key('invite-share'),
                                onPressed: _share,
                                child: const Text('Share'),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  const Text(
                    'ACTIVE INVITES',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      letterSpacing: 0.8,
                      color: AppColors.textMuted,
                    ),
                  ),
                  const SizedBox(height: 6),
                  if (active.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 8),
                      child: Text(
                        'No active invites',
                        style: TextStyle(
                          fontSize: 13,
                          color: AppColors.textMuted,
                        ),
                      ),
                    )
                  else
                    for (final invite in active)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                '${invite.uses}/${invite.maxUses} uses · ${invite.status}'
                                '${invite.approval ? ' · approval' : ''}',
                                style: const TextStyle(
                                  fontSize: 13,
                                  color: AppColors.textBody,
                                ),
                              ),
                            ),
                            TextButton(
                              key: Key('invite-revoke-${invite.inviteId}'),
                              onPressed: () {
                                controller.revokeInvite(
                                  group.groupId,
                                  invite.inviteId,
                                );
                                controller.listInvites(group.groupId);
                              },
                              child: const Text(
                                'Revoke',
                                style: TextStyle(color: AppColors.dangerSoft),
                              ),
                            ),
                          ],
                        ),
                      ),
                  if (requests.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    const Text(
                      'JOIN REQUESTS',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        letterSpacing: 0.8,
                        color: AppColors.textMuted,
                      ),
                    ),
                    const SizedBox(height: 6),
                    for (final request in requests)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                request.username,
                                style: const TextStyle(
                                  fontSize: 13,
                                  color: AppColors.textBody,
                                ),
                              ),
                            ),
                            TextButton(
                              key: Key('join-approve-${request.username}'),
                              onPressed: () {
                                controller.decideJoinRequest(
                                  group.groupId,
                                  request.username,
                                  true,
                                );
                                controller.loadJoinRequests(group.groupId);
                              },
                              child: const Text(
                                'Approve',
                                style: TextStyle(color: AppColors.online),
                              ),
                            ),
                            TextButton(
                              key: Key('join-reject-${request.username}'),
                              onPressed: () {
                                controller.decideJoinRequest(
                                  group.groupId,
                                  request.username,
                                  false,
                                );
                                controller.loadJoinRequests(group.groupId);
                              },
                              child: const Text(
                                'Reject',
                                style: TextStyle(color: AppColors.dangerSoft),
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}
