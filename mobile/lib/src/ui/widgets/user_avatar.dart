// ── E2EE avatar widget (item 10.1) ─────────────────────────────────────────
//
// Letter-on-tint fallback or the decrypted image for one username. Fetches
// on demand through the [AvatarSource] contract, caches the in-flight
// future per fileId and never throws: a missing key, an expired blob or a
// user we never key-exchanged with all keep the letter placeholder. Tap
// opens the full (<=256 px) preview once the bytes are available.

import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../../state/avatar_store.dart';
import '../theme/app_theme.dart';

class UserAvatar extends StatefulWidget {
  const UserAvatar({
    super.key,
    required this.source,
    required this.username,
    this.size = 30,
    this.previewEnabled = true,
  });

  /// Controller (or test stub) supplying mapping + bytes + display name.
  final AvatarSource source;

  /// Raw username the mapping is keyed by.
  final String username;

  final double size;

  /// Whether tapping a loaded avatar opens the full preview.
  final bool previewEnabled;

  @override
  State<UserAvatar> createState() => _UserAvatarState();
}

class _UserAvatarState extends State<UserAvatar> {
  /// FileId the current [_image] belongs to; a mapping change resets it.
  String? _fileId;
  Future<Uint8List?>? _image;
  bool _imageSettled = false;
  bool _lastResolvedNull = false;
  DateTime? _retryAfter;

  @override
  Widget build(BuildContext context) {
    final entry = widget.source.avatarOf(widget.username);
    final fileId = entry == null || entry.isClear ? null : entry.f;
    if (fileId != _fileId) {
      _fileId = fileId;
      _image = null;
      _imageSettled = false;
      _lastResolvedNull = false;
      _retryAfter = null;
    }
    if (fileId != null) {
      if (_image == null) {
        _startFetch();
      } else if (_imageSettled &&
          _lastResolvedNull &&
          _retryAfter != null &&
          DateTime.now().isAfter(_retryAfter!)) {
        // Transient failure at least 12s ago: try again on this rebuild.
        // The controller's attempt window (10s/fileId) keeps the server
        // load at zero regardless of how often widgets rebuild.
        _image = null;
        _startFetch();
      }
    }
    return GestureDetector(
      onTap: widget.previewEnabled ? _openPreview : null,
      child: fileId == null || _image == null
          ? _letterCircle()
          : FutureBuilder<Uint8List?>(
              future: _image,
              builder: (context, snapshot) {
                final bytes = snapshot.data;
                if (bytes == null) {
                  if (snapshot.connectionState == ConnectionState.done) {
                    _lastResolvedNull = true;
                    _retryAfter =
                        DateTime.now().add(const Duration(seconds: 12));
                  }
                  return _letterCircle();
                }
                return ClipOval(
                  child: Image.memory(
                    bytes,
                    width: widget.size,
                    height: widget.size,
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    errorBuilder: (_, _, _) => _letterCircle(),
                  ),
                );
              },
            ),
    );
  }

  void _startFetch() {
    final future = widget.source.avatarImage(widget.username);
    _image = future;
    _imageSettled = false;
    future.then((value) {
      if (!mounted || !identical(_image, future)) return;
      _imageSettled = true;
      _lastResolvedNull = value == null;
      if (value == null) {
        _retryAfter = DateTime.now().add(const Duration(seconds: 12));
      }
    });
  }

  /// First letter of the display name on a tinted circle (spec fallback).
  Widget _letterCircle() {
    final name = widget.source.displayNameOf(widget.username).trim();
    final raw = name.isEmpty ? widget.username : name;
    final label = raw.isEmpty ? '?' : raw.substring(0, 1).toUpperCase();
    return Container(
      width: widget.size,
      height: widget.size,
      alignment: Alignment.center,
      decoration: const BoxDecoration(
        color: AppColors.accentTint,
        shape: BoxShape.circle,
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: (widget.size * 0.42).clamp(9.0, 22.0).toDouble(),
          fontWeight: FontWeight.w600,
          color: AppColors.accentSoft,
        ),
      ),
    );
  }

  /// Full (<=256 px) preview; a tap with no bytes yet is a no-op.
  Future<void> _openPreview() async {
    final image = _image;
    if (image == null) return;
    final bytes = await image;
    if (bytes == null || !mounted) return;
    final size = MediaQuery.sizeOf(context);
    final edge = 256.0 < size.width - 48 ? 256.0 : size.width - 48;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => Dialog(
        backgroundColor: Colors.transparent,
        elevation: 0,
        insetPadding: const EdgeInsets.all(24),
        child: GestureDetector(
          onTap: () => Navigator.pop(dialogContext),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: Image.memory(
              bytes,
              width: edge,
              height: edge,
              fit: BoxFit.contain,
              errorBuilder: (_, _, _) => const SizedBox.shrink(),
            ),
          ),
        ),
      ),
    );
  }
}
