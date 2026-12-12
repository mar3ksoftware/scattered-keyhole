// ── Conversation media gallery + lightbox (item 11.3) ─────────────────────
//
// Client-only: entries come from the decrypted history already in memory —
// no server queries, no media index. Saving is always explicit; privacy
// mode blocks it before any bytes move, and "Save all" runs through the
// sequential MediaSaver queue so bulk saves never stampede the share sheet.

import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../net/media_client.dart';
import '../../net/media_opener.dart';
import '../../net/media_saver.dart';
import '../../state/chat_controller.dart';
import '../theme/app_theme.dart';
import 'audio_attachment.dart';
import 'media_attachment.dart';
import 'message_bubble.dart';

/// One gallery tile: a descriptor plus the caption of the message it
/// arrived in (shown in the lightbox, like the web gallery).
class MediaGalleryEntry {
  const MediaGalleryEntry({required this.descriptor, this.caption});

  final MediaDescriptor descriptor;
  final String? caption;
}

/// Flattens loaded conversation history into gallery entries (primary
/// descriptor + every album extra), in message order. Tombstones and
/// undecryptable messages contribute nothing.
List<MediaGalleryEntry> galleryEntriesFrom(List<MessageView> messages) {
  final entries = <MediaGalleryEntry>[];
  for (final view in messages) {
    final primary = view.media;
    if (primary == null || view.deleted || view.decryptionFailed) continue;
    entries.add(MediaGalleryEntry(descriptor: primary, caption: view.mediaCap));
    for (final extra in view.mediaAlbum ?? const <MediaDescriptor>[]) {
      entries.add(MediaGalleryEntry(descriptor: extra, caption: view.mediaCap));
    }
  }
  return entries;
}

/// Opens the gallery as a bottom sheet (the conversation settings menu's
/// "Media & files" entry).
Future<void> showMediaGallerySheet(
  BuildContext context, {
  required ChatController controller,
  required List<MediaGalleryEntry> entries,
}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(16)),
    ),
    builder: (_) => MediaGallerySheet(controller: controller, entries: entries),
  );
}

class MediaGallerySheet extends StatelessWidget {
  const MediaGallerySheet({
    super.key,
    required this.controller,
    required this.entries,
  });

  final ChatController controller;
  final List<MediaGalleryEntry> entries;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Expanded(
                  child: Text(
                    'Media & files',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: AppColors.textPrimary,
                    ),
                  ),
                ),
                Text(
                  '${entries.length}',
                  style: const TextStyle(
                    fontSize: 12,
                    color: AppColors.textMuted,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            if (entries.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 24),
                child: Text(
                  'No media in this conversation yet.',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13, color: AppColors.textMuted),
                ),
              )
            else
              ConstrainedBox(
                // Roughly a screenful; the sheet never grows past it.
                constraints: BoxConstraints(
                  maxHeight: MediaQuery.of(context).size.height * 0.6,
                ),
                child: GridView.builder(
                  shrinkWrap: true,
                  padding: EdgeInsets.zero,
                  gridDelegate:
                      const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 3,
                    mainAxisSpacing: 6,
                    crossAxisSpacing: 6,
                    childAspectRatio: 1,
                  ),
                  itemCount: entries.length,
                  itemBuilder: (context, index) => _GalleryTile(
                    key: ValueKey<String>('gallery-tile-$index'),
                    controller: controller,
                    entry: entries[index],
                    onTap: () => openMediaLightbox(
                      context,
                      controller: controller,
                      entries: entries,
                      initialIndex: index,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

// ── Grid tile ──────────────────────────────────────────────────────────────

class _GalleryTile extends StatelessWidget {
  const _GalleryTile({
    super.key,
    required this.controller,
    required this.entry,
    required this.onTap,
  });

  final ChatController controller;
  final MediaGalleryEntry entry;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final descriptor = entry.descriptor;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(10),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.fill,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: AppColors.border),
        ),
        clipBehavior: Clip.antiAlias,
        child: FutureBuilder<MediaFetchResult>(
          future: controller.loadMedia(descriptor),
          builder: (context, snapshot) {
            final result = snapshot.data;
            if (result == null) {
              return const Center(
                child: SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              );
            }
            if (result.status == 'expired') {
              return const _TileLabel(label: 'Expired');
            }
            if (result.status != 'ready' || result.bytes == null) {
              return const _TileLabel(label: 'Unavailable');
            }
            if (descriptor.mime.startsWith('image/')) {
              return Image.memory(result.bytes!, fit: BoxFit.cover);
            }
            return _TileLabel(
              label: descriptor.name ??
                  (descriptor.mime.startsWith('video/') ? 'Video' : 'File'),
            );
          },
        ),
      ),
    );
  }
}

class _TileLabel extends StatelessWidget {
  const _TileLabel({required this.label});

  final String label;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(6),
        child: Text(
          label,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 11, color: AppColors.textSecondary),
        ),
      ),
    );
  }
}

// ── Lightbox ───────────────────────────────────────────────────────────────

/// Full-screen pager over the gallery entries: swipe/arrow between them,
/// caption underneath and an explicit Save (privacy mode blocks it).
Future<void> openMediaLightbox(
  BuildContext context, {
  required ChatController controller,
  required List<MediaGalleryEntry> entries,
  required int initialIndex,
}) {
  if (entries.isEmpty || initialIndex < 0 || initialIndex >= entries.length) {
    return Future<void>.value();
  }
  return showDialog<void>(
    context: context,
    builder: (_) => MediaLightbox(
      controller: controller,
      entries: entries,
      initialIndex: initialIndex,
    ),
  );
}

class MediaLightbox extends StatefulWidget {
  const MediaLightbox({
    super.key,
    required this.controller,
    required this.entries,
    required this.initialIndex,
  });

  final ChatController controller;
  final List<MediaGalleryEntry> entries;
  final int initialIndex;

  @override
  State<MediaLightbox> createState() => _MediaLightboxState();
}

class _MediaLightboxState extends State<MediaLightbox> {
  late final PageController _pageController;
  late int _index;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _index = widget.initialIndex;
    _pageController = PageController(initialPage: widget.initialIndex);
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  MediaGalleryEntry get _current => widget.entries[_index];

  /// Explicit save for the visible entry (11.3): privacy blocks first,
  /// failures toast through the controller.
  Future<void> _save() async {
    if (_saving) return;
    if (widget.controller.privacyOnly) {
      widget.controller.showError('Saving is disabled in privacy-only mode.');
      return;
    }
    setState(() => _saving = true);
    final descriptor = _current.descriptor;
    final result = await widget.controller.loadMedia(descriptor);
    if (result.status != 'ready' || result.bytes == null) {
      if (mounted) {
        widget.controller.showError(
          result.status == 'expired'
              ? 'This attachment has expired.'
              : 'Could not load this file.',
        );
      }
    } else {
      final ok = await MediaSaver.save(
        bytes: result.bytes!,
        mime: descriptor.mime,
        name: descriptor.name,
      );
      if (!ok && mounted) {
        widget.controller.showError('Could not save this file. Please try again.');
      }
    }
    if (mounted) setState(() => _saving = false);
  }

  /// Sequential "Save all" through the same queue (never parallel).
  Future<void> _saveAll() async {
    if (_saving) return;
    if (widget.controller.privacyOnly) {
      widget.controller.showError('Saving is disabled in privacy-only mode.');
      return;
    }
    setState(() => _saving = true);
    var failed = 0;
    for (final entry in widget.entries) {
      final result = await widget.controller.loadMedia(entry.descriptor);
      if (result.status != 'ready' || result.bytes == null) {
        failed += 1;
        continue;
      }
      final ok = await MediaSaver.save(
        bytes: result.bytes!,
        mime: entry.descriptor.mime,
        name: entry.descriptor.name,
      );
      if (!ok) failed += 1;
    }
    if (mounted) {
      if (failed > 0) {
        widget.controller.showError('$failed file(s) could not be saved.');
      }
      setState(() => _saving = false);
    }
  }

  Widget _pageContent(MediaGalleryEntry entry) {
    final descriptor = entry.descriptor;
    return FutureBuilder<MediaFetchResult>(
      future: widget.controller.loadMedia(descriptor),
      builder: (context, snapshot) {
        final result = snapshot.data;
        if (result == null) {
          return const Center(
            child: CircularProgressIndicator(color: AppColors.accent),
          );
        }
        if (result.status == 'expired') {
          return const Center(
            child: Text(
              'Attachment expired',
              style: TextStyle(fontSize: 14, color: AppColors.textMuted),
            ),
          );
        }
        if (result.status != 'ready' || result.bytes == null) {
          return const Center(
            child: Text(
              'Attachment unavailable',
              style: TextStyle(fontSize: 14, color: AppColors.textMuted),
            ),
          );
        }
        final bytes = result.bytes!;
        if (descriptor.mime.startsWith('image/')) {
          return InteractiveViewer(
            maxScale: 4,
            child: Center(
              child: Image.memory(bytes, fit: BoxFit.contain),
            ),
          );
        }
        if (descriptor.mime.startsWith('audio/')) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: AudioAttachment(descriptor: descriptor, bytes: bytes),
            ),
          );
        }
        if (isFileDescriptor(descriptor)) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: MediaAttachment(
                descriptor: descriptor,
                controller: widget.controller,
              ),
            ),
          );
        }
        // Video: hand the bytes to the OS player (one-dependency budget).
        return Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.movie_outlined,
                size: 48,
                color: AppColors.textSecondary,
              ),
              const SizedBox(height: 8),
              Text(
                descriptor.name ?? 'Video',
                style: const TextStyle(
                  fontSize: 14,
                  color: AppColors.textPrimary,
                ),
              ),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () async {
                  final opened = await MediaOpener.open(
                    bytes: bytes,
                    mime: descriptor.mime,
                    name: descriptor.name,
                  );
                  if (!opened && mounted) {
                    widget.controller.showError('Could not open the video.');
                  }
                },
                icon: const Icon(Icons.play_arrow, size: 18),
                label: const Text('Open in player'),
              ),
            ],
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final entries = widget.entries;
    final caption = _current.caption;
    return Dialog.fullscreen(
      backgroundColor: Colors.black,
      child: Stack(
        children: [
          PageView.builder(
            controller: _pageController,
            itemCount: entries.length,
            onPageChanged: (next) => setState(() => _index = next),
            itemBuilder: (context, index) =>
                _pageContent(entries[index]),
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 8, 12),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      IconButton(
                        key: const Key('lightbox-close'),
                        onPressed: () => Navigator.of(context).maybePop(),
                        icon: const Icon(Icons.close, color: Colors.white),
                      ),
                      Expanded(
                        child: Text(
                          '${_index + 1} / ${entries.length}',
                          textAlign: TextAlign.center,
                          style: const TextStyle(
                            fontSize: 13,
                            color: Colors.white70,
                          ),
                        ),
                      ),
                      if (entries.length > 1)
                        IconButton(
                          tooltip: 'Save all',
                          onPressed: _saving ? null : _saveAll,
                          icon: const Icon(
                            Icons.save_alt,
                            color: Colors.white,
                          ),
                        ),
                      IconButton(
                        key: const Key('lightbox-save'),
                        tooltip: 'Save',
                        onPressed: _saving ? null : _save,
                        icon: _saving
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.download, color: Colors.white),
                      ),
                    ],
                  ),
                  const Spacer(),
                  if (caption != null && caption.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                      child: Text(
                        caption,
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 14,
                          height: 1.4,
                          color: Colors.white,
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
