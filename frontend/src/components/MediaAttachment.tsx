import { type ReactNode, useEffect, useState } from 'react';
import { useChat } from '../context/ChatContext';
import {
  downloadAndDecrypt,
  enqueueDownload,
  formatBytes,
  getCached,
  isFileMime,
  putCached,
  saveMediaDescriptor,
} from '../lib/media';
import type { MediaDescriptor } from '../types';
import { AudioAttachment } from './AudioAttachment';

type MediaAttachmentProps = {
  readonly descriptor: MediaDescriptor;
  // Item 11.1: extra album descriptors (primary is rendered here too).
  readonly album?: readonly MediaDescriptor[] | undefined;
  readonly caption?: string | undefined;
  // Gallery tiles are themselves buttons: hide the nested Save control
  // (saving stays available in the lightbox and via "Save all").
  readonly hideSave?: boolean | undefined;
};

type MediaStatus = 'loading' | 'ready' | 'expired' | 'error';

// Album tiles beyond this count collapse behind a "+N" cell until expanded.
const ALBUM_VISIBLE_CELLS = 4;

function isFileDescriptor(descriptor: MediaDescriptor): boolean {
  return (
    isFileMime(descriptor.mime) ||
    (!descriptor.mime.startsWith('image/') &&
      !descriptor.mime.startsWith('video/') &&
      !descriptor.mime.startsWith('audio/'))
  );
}

function SaveButton({
  descriptor,
  compact,
}: {
  descriptor: MediaDescriptor;
  compact?: boolean | undefined;
}) {
  const { mediaToken, privacyOnly, showError } = useChat();
  const [saving, setSaving] = useState(false);

  const onSave = () => {
    if (saving) return;
    setSaving(true);
    // One disk operation at a time — the queue absorbs bulk saves.
    void enqueueDownload(async () => {
      const outcome = await saveMediaDescriptor(descriptor, mediaToken, privacyOnly);
      if (outcome === 'blocked') showError('Saving is disabled in privacy-only mode.');
      else if (outcome === 'failed') showError('Could not save this file. Please try again.');
    }).finally(() => setSaving(false));
  };

  return (
    <button
      type="button"
      onClick={onSave}
      disabled={saving}
      className={
        compact
          ? 'text-xs text-indigo-500 hover:text-indigo-600 disabled:opacity-50'
          : 'mt-1 self-start rounded-lg border border-zinc-300/70 dark:border-zinc-600/70 px-3 py-1 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-100/70 dark:bg-zinc-800/70 disabled:opacity-50'
      }
    >
      {saving ? 'Saving…' : 'Save'}
    </button>
  );
}

function FileCard({
  descriptor,
  hideSave,
}: {
  descriptor: MediaDescriptor;
  hideSave?: boolean | undefined;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-zinc-200/70 dark:border-zinc-700/70 bg-zinc-50/70 dark:bg-zinc-900/70 px-3 py-2.5 max-w-72">
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="28"
        height="28"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0 text-indigo-500"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
      <div className="min-w-0 flex flex-col">
        <span className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-200">
          {descriptor.name ?? 'File'}
        </span>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          {formatBytes(descriptor.size)}
        </span>
        {hideSave !== true && <SaveButton descriptor={descriptor} />}
      </div>
    </div>
  );
}

// Album preview cell: a nested attachment without album/caption of its own.
function AlbumCell({ descriptor }: { descriptor: MediaDescriptor }) {
  if (isFileDescriptor(descriptor)) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-zinc-200/70 dark:border-zinc-700/70 bg-zinc-50/70 dark:bg-zinc-900/70 px-2 py-2 min-w-0">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="shrink-0 text-indigo-500"
        >
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
        </svg>
        <span className="truncate text-xs text-zinc-700 dark:text-zinc-300">
          {descriptor.name ?? 'File'}
        </span>
      </div>
    );
  }
  return <MediaAttachment descriptor={descriptor} />;
}

export function MediaAttachment({ descriptor, album, caption, hideSave }: MediaAttachmentProps) {
  const { mediaToken } = useChat();
  const [status, setStatus] = useState<MediaStatus>('loading');
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [albumExpanded, setAlbumExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const cached = getCached(descriptor.fileId);
    if (cached !== undefined) {
      if (cached.status === 'ready') {
        setBlobUrl(cached.blobUrl);
        setStatus('ready');
      } else {
        setStatus(cached.status);
      }
      return;
    }

    setStatus('loading');
    setBlobUrl(null);
    downloadAndDecrypt(descriptor, mediaToken).then((result) => {
      if (cancelled) return;
      if (result.status === 'ready') {
        const url = URL.createObjectURL(new Blob([result.bytes], { type: descriptor.mime }));
        putCached(descriptor.fileId, { status: 'ready', blobUrl: url });
        setBlobUrl(url);
        setStatus('ready');
      } else {
        setStatus(result.status);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [descriptor, mediaToken]);

  let primary: ReactNode;
  if (status === 'ready' && blobUrl !== null) {
    if (isFileDescriptor(descriptor)) {
      primary = <FileCard descriptor={descriptor} hideSave={hideSave} />;
    } else if (descriptor.mime.startsWith('audio/')) {
      // Voice bubbles dispatch before the image/video branches (C7).
      primary = <AudioAttachment descriptor={descriptor} blobUrl={blobUrl} />;
    } else if (descriptor.mime.startsWith('image/')) {
      primary = (
        <div className="flex flex-col">
          <img src={blobUrl} className="max-h-80 rounded-lg" alt={descriptor.name ?? 'Image'} />
          {hideSave !== true && <SaveButton descriptor={descriptor} compact />}
        </div>
      );
    } else {
      primary = (
        <div className="flex flex-col">
          {/* biome-ignore lint/a11y/useMediaCaption: user-uploaded clips have no caption track */}
          <video src={blobUrl} controls preload="metadata" className="max-h-80 rounded-lg" />
          {hideSave !== true && <SaveButton descriptor={descriptor} compact />}
        </div>
      );
    }
  } else if (status === 'expired') {
    primary = <p className="text-sm text-zinc-600 dark:text-zinc-400">Attachment expired</p>;
  } else if (status === 'error') {
    primary = <p className="text-sm text-rose-400">Attachment unavailable</p>;
  } else {
    primary = <p className="text-sm text-zinc-600 dark:text-zinc-400">Loading…</p>;
  }

  const extras = album ?? [];
  const visible = albumExpanded ? extras : extras.slice(0, ALBUM_VISIBLE_CELLS - 1);
  const hiddenCount = extras.length - visible.length;

  return (
    <div className="flex flex-col gap-1.5 max-w-80">
      {primary}
      {extras.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5">
          {visible.map((item) => (
            <AlbumCell key={item.fileId} descriptor={item} />
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setAlbumExpanded(true)}
              className="flex items-center justify-center rounded-lg border border-zinc-200/70 dark:border-zinc-700/70 bg-zinc-100/60 dark:bg-zinc-800/60 min-h-16 text-sm font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/60 dark:hover:bg-zinc-700/60"
              aria-label={`Show ${hiddenCount} more attachments`}
            >
              +{hiddenCount}
            </button>
          )}
        </div>
      )}
      {caption !== undefined && caption.length > 0 && (
        <p className="text-sm break-words whitespace-pre-wrap text-zinc-800 dark:text-zinc-200">
          {caption}
        </p>
      )}
    </div>
  );
}
