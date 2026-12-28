// ── Item 14: Settings → Devices & push (mobile) ────────────────────────────
//
// Same surface as the web Settings → Devices panel, plus the per-device
// Push notifications toggle — rendered ONLY when the active PushBridge
// reports capability (F-Droid noop hides it; play/FCM shows it).
// Primary: link another device (QR + code, approve/deny incoming request).
// Secondary: enter a pairing code, backoff-poll, adopt the identity.

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../models/models.dart';
import '../../state/chat_controller.dart';
import '../../state/device_id.dart';
import '../../state/devices_controller.dart';
import '../theme/app_theme.dart';

class DevicesSheet extends StatefulWidget {
  const DevicesSheet({super.key, required this.controller});

  final ChatController controller;

  @override
  State<DevicesSheet> createState() => _DevicesSheetState();
}

class _DevicesSheetState extends State<DevicesSheet> {
  late final DevicesController _devices;
  final TextEditingController _codeInput = TextEditingController();
  Timer? _pollTimer;
  int _polls = 0;
  bool _copied = false;

  @override
  void initState() {
    super.initState();
    _devices = widget.controller.devices;
    _devices.addListener(_onDevicesChanged);
    _devices.refresh();
  }

  @override
  void dispose() {
    _devices.removeListener(_onDevicesChanged);
    _pollTimer?.cancel();
    _codeInput.dispose();
    super.dispose();
  }

  // The server's pre-login limiter is 10/min/IP, so: a short burst, then
  // a slow tick (mirrors the web panel's backoff).
  void _onDevicesChanged() {
    final waiting = _devices.view.linking?.phase == 'waiting';
    if (waiting && _pollTimer == null) {
      _polls = 0;
      _pollTimer = Timer(const Duration(milliseconds: 600), _pollTick);
    } else if (!waiting && _pollTimer != null) {
      _pollTimer?.cancel();
      _pollTimer = null;
    }
    if (mounted) setState(() {});
  }

  void _pollTick() {
    if (!mounted) return;
    _devices.pollStatus();
    _polls += 1;
    _pollTimer = Timer(Duration(milliseconds: _polls <= 5 ? 1200 : 6500), _pollTick);
  }

  String get _pairingUri => 'sk-keyhole:pair:${_devices.view.pairing?.code ?? ''}';

  Future<void> _copyCode() async {
    await Clipboard.setData(ClipboardData(text: _pairingUri));
    if (!mounted) return;
    setState(() => _copied = true);
    await Future<void>.delayed(const Duration(seconds: 2));
    if (mounted) setState(() => _copied = false);
  }

  Future<void> _confirmRevoke(DeviceDto device) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Revoke device'),
        content: Text(
          'Revoke "${device.name.isEmpty ? device.deviceId : device.name}"? '
          'It will be signed out immediately.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Revoke'),
          ),
        ],
      ),
    );
    if (confirmed == true) _devices.revoke(device.deviceId);
  }

  @override
  Widget build(BuildContext context) {
    final pairing = _devices.view.pairing;
    final linking = _devices.view.linking;
    // Active id (linked installs key their row by the cert-derived id).
    final selfId = _devices.selfDeviceId;

    return ConstrainedBox(
      constraints: const BoxConstraints(maxHeight: 420),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text(
              'Devices & push',
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 4),
            const Text(
              'Devices signed in to your account. Linked devices share your '
              'end-to-end encrypted identity - the server only ever sees '
              'public keys and short-lived pairing codes.',
              style: TextStyle(fontSize: 12, color: AppColors.textMuted),
            ),
            const SizedBox(height: 12),
            for (final device in _devices.view.devices)
              _DeviceRow(
                device: device,
                isSelf: device.deviceId == selfId,
                onRevoke: () => unawaited(_confirmRevoke(device)),
              ),
            if (_devices.view.devices.isEmpty)
              const Text(
                'No devices listed yet.',
                style: TextStyle(fontSize: 12, color: AppColors.textMuted),
              ),

            // ── primary role: link another device ──
            const SizedBox(height: 16),
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Link a device',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textPrimary,
                  ),
                ),
                if (pairing == null)
                  TextButton(
                    onPressed: () => unawaited(_devices.startLink(DeviceIdentity.deviceName)),
                    child: const Text('Start'),
                  )
                else
                  TextButton(
                    onPressed: _devices.cancelPairing,
                    child: const Text('Cancel'),
                  ),
              ],
            ),
            if (pairing != null) ...[
              const SizedBox(height: 8),
              Center(
                child: QrImageView(
                  data: _pairingUri,
                  size: 150,
                  backgroundColor: Colors.white,
                ),
              ),
              const SizedBox(height: 8),
              Center(
                child: SelectableText(
                  pairing.code,
                  style: const TextStyle(
                    fontSize: 18,
                    letterSpacing: 6,
                    fontWeight: FontWeight.w600,
                    color: AppColors.textPrimary,
                  ),
                ),
              ),
              Center(
                child: TextButton(
                  onPressed: _copyCode,
                  child: Text(_copied ? 'Copied!' : 'Copy pairing link'),
                ),
              ),
              if (pairing.deviceName == null)
                const Center(
                  child: Text(
                    'Open Scattered Keyhole on the other device and enter this code.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12, color: AppColors.textMuted),
                  ),
                )
              else ...[
                Center(
                  child: Text(
                    '${pairing.deviceName} wants to link to your account. '
                    'Its conversations will be readable on that device.',
                    textAlign: TextAlign.center,
                    style: const TextStyle(fontSize: 12, color: AppColors.textBody),
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    FilledButton(
                      onPressed: () => unawaited(_devices.approve()),
                      child: const Text('Approve'),
                    ),
                    const SizedBox(width: 12),
                    OutlinedButton(
                      onPressed: _devices.deny,
                      child: const Text('Deny'),
                    ),
                  ],
                ),
              ],
            ],

            // ── secondary role: enter a pairing code ──
            const SizedBox(height: 16),
            const Text(
              'Enter pairing code',
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w600,
                color: AppColors.textPrimary,
              ),
            ),
            const SizedBox(height: 4),
            const Text(
              'Paste the code shown on your other device to link this one.',
              style: TextStyle(fontSize: 12, color: AppColors.textMuted),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _codeInput,
                    autocorrect: false,
                    enableSuggestions: false,
                    textCapitalization: TextCapitalization.characters,
                    decoration: const InputDecoration(
                      hintText: 'XXXXXXXX',
                      isDense: true,
                      border: OutlineInputBorder(),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: linking != null || _codeInput.text.trim().isEmpty
                      ? null
                      : () {
                          final code = _codeInput.text.trim();
                          _codeInput.clear();
                          unawaited(_devices.enterCode(code, DeviceIdentity.deviceName));
                        },
                  child: const Text('Pair'),
                ),
              ],
            ),
            if (linking != null) ...[
              const SizedBox(height: 8),
              Text(
                switch (linking.phase) {
                  'waiting' => 'Waiting for approval on your other device...',
                  'linked' =>
                    'Device linked — your conversations are now available here.',
                  'denied' => 'Pairing was denied on the other device.',
                  'expired' => 'Pairing code expired. Try again.',
                  _ => linking.message ?? '',
                },
                key: const Key('device-link-status'),
                style: TextStyle(
                  fontSize: 12,
                  color: linking.phase == 'linked'
                      ? AppColors.online
                      : linking.phase == 'waiting'
                          ? AppColors.textMuted
                          : AppColors.danger,
                ),
              ),
            ],

            // ── push (capability-gated; hidden on the F-Droid build) ──
            if (_devices.view.pushSupported) ...[
              const SizedBox(height: 16),
              const Text(
                'Push notifications',
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppColors.textPrimary,
                ),
              ),
              const SizedBox(height: 4),
              const Text(
                'Only ever "Scattered Keyhole - New message": no sender, '
                'no conversation, no content.',
                style: TextStyle(fontSize: 12, color: AppColors.textMuted),
              ),
              SwitchListTile(
                key: const Key('push-toggle'),
                contentPadding: EdgeInsets.zero,
                title: const Text('Push notifications'),
                value: widget.controller.pushEnabled,
                onChanged: (enabled) =>
                    unawaited(widget.controller.setPushEnabled(enabled)),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow({
    required this.device,
    required this.isSelf,
    required this.onRevoke,
  });

  final DeviceDto device;
  final bool isSelf;
  final VoidCallback onRevoke;

  @override
  Widget build(BuildContext context) {
    final expired = device.expiresAt != null &&
        device.expiresAt! < DateTime.now().millisecondsSinceEpoch;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 6,
                  runSpacing: 2,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      device.name.isEmpty ? device.deviceId : device.name,
                      style: const TextStyle(
                        fontSize: 13,
                        color: AppColors.textBody,
                      ),
                    ),
                    if (isSelf)
                      const _Badge(label: 'This device', color: AppColors.accentSoft),
                    if (device.kind == 'linked')
                      const _Badge(label: 'Linked device', color: AppColors.online),
                    if (device.revoked)
                      const _Badge(label: 'Revoked', color: AppColors.danger),
                    if (expired)
                      const _Badge(label: 'Expired', color: AppColors.textMuted),
                  ],
                ),
                Text(
                  'last seen ${DateTime.fromMillisecondsSinceEpoch(device.lastSeenAt)}'
                  '${device.expiresAt != null ? ' · expires ${DateTime.fromMillisecondsSinceEpoch(device.expiresAt!)}' : ''}',
                  style: const TextStyle(fontSize: 11, color: AppColors.textMuted),
                ),
              ],
            ),
          ),
          if (!device.revoked)
            TextButton(
              onPressed: onRevoke,
              child: const Text(
                'Revoke',
                style: TextStyle(color: AppColors.danger),
              ),
            ),
        ],
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: 10,
          fontWeight: FontWeight.w600,
          color: color,
        ),
      ),
    );
  }
}
