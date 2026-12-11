import { useCallback, useEffect, useState } from 'react';
import { useChat } from '../context/ChatContext';
import { enqueueDownload, saveMediaDescriptor } from '../lib/media';
import type { MediaDescriptor } from '../types';
import { MediaAttachment } from './MediaAttachment';

// Item 11.3: the conversation gallery — every attachment ever sent in the
// current conversation, with an explicit, privacy-aware download manager.

export type GalleryItem = {
  readonly descriptor: MediaDescriptor;
  readonly caption?: string | undefined;
};

type MediaGalleryProps = {
  readonly items: readonly GalleryItem[];
  readonly onClose: () => void;
};

export function MediaGallery({ items, onClose }: MediaGalleryProps) {
  const { mediaToken, privacyOnly, showError } = useChat();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [savingAll, setSavingAll] = useState(false);

  const close = useCallback(() => {
    setActiveIndex(null);
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (activeIndex !== null) setActiveIndex(null);
        else close();
      }
      if (activeIndex !== null) {
        if (event.key === 'ArrowRight') {
          setActiveIndex((index) => (index === null ? null : (index + 1) % items.length));
        }
        if (event.key === 'ArrowLeft') {
          setActiveIndex((index) =>
            index === null ? null : (index - 1 + items.length) % items.length,
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeIndex, close, items.length]);

  const saveAll = () => {
    if (savingAll || items.length === 0) return;
    setSavingAll(true);
    // Sequential by construction — one download/save at a time (11.3).
    void enqueueDownload(async () => {
      let blocked = false;
      let failed = false;
      for (const item of items) {
        const outcome = await saveMediaDescriptor(item.descriptor, mediaToken, privacyOnly);
        if (outcome === 'blocked') blocked = true;
        if (outcome === 'failed') failed = true;
      }
      if (blocked) showError('Saving is disabled in privacy-only mode.');
      else if (failed) showError('Some files could not be saved.');
    }).finally(() => setSavingAll(false));
  };

  const active = activeIndex !== null ? items[activeIndex] : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/80 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Media and files"
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-800/70">
        <p className="text-sm font-semibold text-zinc-200">Media &amp; files · {items.length}</p>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={saveAll}
            disabled={savingAll || items.length === 0}
            className="rounded-lg border border-zinc-600/70 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800/70 disabled:opacity-50"
          >
            {savingAll ? 'Saving…' : 'Save all'}
          </button>
          <button
            type="button"
            onClick={close}
            aria-label="Close gallery"
            className="rounded p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-sm text-zinc-400">No media or files in this conversation yet.</p>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item, index) => (
              <button
                key={item.descriptor.fileId}
                type="button"
                onClick={() => setActiveIndex(index)}
                className="max-h-40 overflow-hidden rounded-lg border border-zinc-800/70 bg-zinc-900/70 text-left transition-colors hover:border-zinc-600/70"
                aria-label={`Open attachment ${index + 1}`}
              >
                <MediaAttachment descriptor={item.descriptor} hideSave />
              </button>
            ))}
          </div>
        </div>
      )}

      {active !== undefined && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/90 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Attachment preview"
          onClick={(event) => {
            if (event.target === event.currentTarget) setActiveIndex(null);
          }}
        >
          <div className="relative flex max-h-[85vh] w-full max-w-3xl flex-col gap-2 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() =>
                  setActiveIndex((index) =>
                    index === null ? null : (index - 1 + items.length) % items.length,
                  )
                }
                aria-label="Previous attachment"
                className="rounded p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <span className="text-xs text-zinc-400">
                {(activeIndex ?? 0) + 1} / {items.length}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setActiveIndex((index) => (index === null ? null : (index + 1) % items.length))
                  }
                  aria-label="Next attachment"
                  className="rounded p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveIndex(null)}
                  aria-label="Close preview"
                  className="rounded p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M18 6 6 18" />
                    <path d="m6 6 12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <MediaAttachment descriptor={active.descriptor} caption={active.caption} />
          </div>
        </div>
      )}
    </div>
  );
}
