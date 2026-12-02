import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';

type CallDetailsModalProps = {
  readonly isOpen: boolean;
  readonly onClose: () => void;
};

export function CallDetailsModal({ isOpen, onClose }: CallDetailsModalProps) {
  const { callPeer, callMuted, toggleCallMute, audioSettings, endCall } = useChat();
  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="call-details-title"
        className="glass w-full max-w-sm rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <h2
          id="call-details-title"
          className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 mb-4"
        >
          Call details
        </h2>
        <div className="flex flex-col gap-3 text-sm text-zinc-700 dark:text-zinc-300">
          <div className="flex items-center justify-between">
            <span className="text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">Peer</span>
            <span className="text-zinc-900 dark:text-zinc-100">{callPeer ?? '—'}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">Quality</span>
            <span className="text-zinc-900 dark:text-zinc-100">
              {audioSettings.bitrate === 'music' ? 'Music (128 kbps)' : 'Voice (32 kbps)'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-zinc-500 dark:text-zinc-500 dark:text-zinc-500">Microphone</span>
            <span className={callMuted ? 'text-rose-400' : 'text-emerald-400'}>
              {callMuted ? 'Muted' : 'Live'}
            </span>
          </div>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={toggleCallMute}
            className="rounded-lg border border-zinc-300/50 dark:border-zinc-700/50 bg-zinc-100/50 dark:bg-zinc-800/50 px-4 py-2 text-sm text-zinc-800 dark:text-zinc-200 transition-colors hover:bg-zinc-200/50 dark:bg-zinc-700/50"
          >
            {callMuted ? 'Unmute' : 'Mute'}
          </button>
          <button
            type="button"
            onClick={() => {
              endCall();
              onClose();
            }}
            className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-rose-500"
          >
            End call
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
