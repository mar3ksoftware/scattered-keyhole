import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../net/media_client.dart';
import '../../net/media_opener.dart';
import '../../net/media_saver.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'audio_attachment.dart';

/// Lazy attachment renderer inside a chat bubble: fetches and decrypts the
/// descriptor's file through the controller cache, then shows an inline
/// image, a file card, or a card that opens videos in the OS player.
/// Item 11.1 adds album grids + captions; 11.3 adds the explicit Save
/// action (blocked in privacy-only mode).
class MediaAttachment extends StatefulWidget {
  const MediaAttachment({
    super.key,
    required this.descriptor,
    required this.controller,
    this.album,
    this.caption,
  });

  final MediaDescriptor descriptor;
  final ChatController controller;

  /// Extra album descriptors (the primary renders here too).
  final List<MediaDescriptor>? album;

  /// Optional caption rendered under the attachment.
  final String? caption;

  @override
  State<MediaAttachment> createState() => _MediaAttachmentState();
}

/// Album tiles beyond this count collapse behind a "+N" cell until tapped.
const int _albumVisibleCells = 4;

/// True for document-like attachments (pdf/zip/…): rendered as a file card
/// instead of an image/video/audio surface. Shared with the gallery (11.3).
bool isFileDescriptor(MediaDescriptor descriptor) {
  return isFileMime(descriptor.mime) ||
      (!descriptor.mime.startsWith('image/') &&
          !descriptor.mime.startsWith('video/') &&
          !descriptor.mime.startsWith('audio/'));
}

class _MediaAttachmentState extends State<MediaAttachment> {
  MediaFetchResult? _result;
  bool _albumExpanded = false;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final result = await widget.controller.loadMedia(widget.descriptor);
    if (!mounted) return;
    setState(() => _result = result);
  }

  Future<void> _openVideo() async {
    final opened = await MediaOpener.open(
      bytes: _result?.bytes ?? Uint8List(0),
      mime: widget.descriptor.mime,
      name: widget.descriptor.name,
    );
    if (!opened) {
      widget.controller.showError('Could not open the video.');
    }
  }

  /// Explicit save (11.3): privacy mode blocks before any bytes move, the
  /// sequential queue absorbs bulk saves.
  Future<void> _save(MediaDescriptor descriptor, Uint8List bytes) async {
    if (_saving) return;
    if (widget.controller.privacyOnly) {
      widget.controller.showError('Saving is disabled in privacy-only mode.');
      return;
    }
    setState(() => _saving = true);
    final ok = await MediaSaver.save(
      bytes: bytes,
      mime: descriptor.mime,
      name: descriptor.name,
    );
    if (!ok && mounted) {
      widget.controller.showError('Could not save this file. Please try again.');
    }
    if (mounted) setState(() => _saving = false);
  }

  Widget _saveButton(MediaDescriptor descriptor, Uint8List bytes) {
    return TextButton.icon(
      onPressed: _saving ? null : () => _save(descriptor, bytes),
      icon: Icon(Icons.save_alt, size: 15, color: AppColors.textSecondary),
      label: Text(
        _saving ? 'Saving…' : 'Save',
        style: const TextStyle(fontSize: 12, color: AppColors.textSecondary),
      ),
      style: TextButton.styleFrom(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        minimumSize: const Size(0, 28),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
    );
  }

  Widget _statusText(String text) {
    return Text(
      text,
      style: const TextStyle(
        fontSize: 13,
        fontStyle: FontStyle.italic,
        height: 1.4,
        color: AppColors.textSecondary,
      ),
    );
  }

  Widget _fileCard(MediaDescriptor descriptor, Uint8List bytes) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.fill,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(Icons.description_outlined, size: 26, color: AppColors.accentSoft),
          const SizedBox(width: 10),
          Flexible(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  descriptor.name ?? 'File',
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    color: AppColors.textPrimary,
                  ),
                ),
                Text(
                  _formatBytes(descriptor.size),
                  style: const TextStyle(fontSize: 11, color: AppColors.textMuted),
                ),
                _saveButton(descriptor, bytes),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// Album preview cell: a nested attachment without album/caption of its own.
  Widget _albumCell(MediaDescriptor descriptor) {
    if (isFileDescriptor(descriptor)) {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        decoration: BoxDecoration(
          color: AppColors.fill,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppColors.border),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.description_outlined, size: 16, color: AppColors.accentSoft),
            const SizedBox(width: 6),
            Flexible(
              child: Text(
                descriptor.name ?? 'File',
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, color: AppColors.textPrimary),
              ),
            ),
          ],
        ),
      );
    }
    return MediaAttachment(descriptor: descriptor, controller: widget.controller);
  }

  @override
  Widget build(BuildContext context) {
    final result = _result;
    Widget primary;
    if (result == null) {
      primary = _statusText('Loading…');
    } else if (result.status == 'expired') {
      primary = _statusText('Attachment expired');
    } else if (result.status != 'ready' || result.bytes == null) {
      primary = _statusText('Attachment unavailable');
    } else {
      final bytes = result.bytes!;
      // Voice notes dispatch before images/video (spec H allowlist order).
      if (widget.descriptor.mime.startsWith('audio/')) {
        primary = AudioAttachment(descriptor: widget.descriptor, bytes: bytes);
      } else if (isFileDescriptor(widget.descriptor)) {
        primary = _fileCard(widget.descriptor, bytes);
      } else if (widget.descriptor.mime.startsWith('image/')) {
        primary = Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 260),
              child: Image.memory(bytes, fit: BoxFit.contain),
            ),
            _saveButton(widget.descriptor, bytes),
          ],
        );
      } else {
        primary = Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              onTap: _openVideo,
              borderRadius: BorderRadius.circular(12),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: AppColors.fill,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Icon(
                      Icons.movie_outlined,
                      size: 26,
                      color: AppColors.textSecondary,
                    ),
                    const SizedBox(width: 10),
                    Flexible(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            widget.descriptor.name ?? 'Video',
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w500,
                              color: AppColors.textPrimary,
                            ),
                          ),
                          const SizedBox(height: 2),
                          const Text(
                            'Tap to open in player',
                            style: TextStyle(fontSize: 11, color: AppColors.textMuted),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            _saveButton(widget.descriptor, bytes),
          ],
        );
      }
    }

    final extras = widget.album ?? const <MediaDescriptor>[];
    final visible = _albumExpanded
        ? extras
        : extras.sublist(0, extras.length > _albumVisibleCells - 1 ? _albumVisibleCells - 1 : extras.length);
    final hiddenCount = extras.length - visible.length;
    final caption = widget.caption;

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        primary,
        if (extras.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final item in visible)
                  SizedBox(width: 150, child: _albumCell(item)),
                if (hiddenCount > 0)
                  InkWell(
                    onTap: () => setState(() => _albumExpanded = true),
                    borderRadius: BorderRadius.circular(10),
                    child: Container(
                      width: 150,
                      height: 64,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: AppColors.fill,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: AppColors.border),
                      ),
                      child: Text(
                        '+$hiddenCount',
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: AppColors.textSecondary,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        if (caption != null && caption.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
              caption,
              style: const TextStyle(
                fontSize: 13,
                height: 1.4,
                color: AppColors.textPrimary,
              ),
            ),
          ),
      ],
    );
  }
}

String _formatBytes(int size) {
  if (size < 1024) return '$size B';
  if (size < 1024 * 1024) return '${(size / 1024).toStringAsFixed(1)} KB';
  if (size < 1024 * 1024 * 1024) return '${(size / (1024 * 1024)).toStringAsFixed(1)} MB';
  return '${(size / (1024 * 1024 * 1024)).toStringAsFixed(1)} GB';
}
