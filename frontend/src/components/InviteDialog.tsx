import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChat } from '../context/ChatContext';
import { buildInviteLink, generateInviteKey, inviteKeyHash, renderInviteQr } from '../lib/invite';
import type { GroupInfo } from '../types';

type InviteDialogProps = {
  readonly group: GroupInfo;
  readonly onClose: () => void;
};

// Item 12.1 — moderator+ invite manager: create form (expiry / uses /
// approval), the freshly created link with Copy + QR (plaintext key stays
// in this session only), the active invite list, and the approval queue.
export function InviteDialog({ group, onClose }: InviteDialogProps) {
  const {
    user,
    createInvite,
    listInvites,
    revokeInvite,
    groupInvites,
    loadJoinRequests,
    joinRequests,
    decideJoinRequest,
    showError,
  } = useChat();

  const [expiryDays, setExpiryDays] = useState(7);
  const [maxUses, setMaxUses] = useState(5);
  const [approval, setApproval] = useState(false);
  const [creating, setCreating] = useState(false);
  const [lastLink, setLastLink] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const invites = groupInvites[group.groupId] ?? [];
  const requests = joinRequests[group.groupId] ?? [];

  useEffect(() => {
    listInvites(group.groupId);
    loadJoinRequests(group.groupId);
  }, [group.groupId, listInvites, loadJoinRequests]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const key = generateInviteKey();
      const link = buildInviteLink(group.groupId, key);
      const keyHash = await inviteKeyHash(key);
      createInvite(group.groupId, keyHash, {
        expiresMs: expiryDays * 24 * 60 * 60 * 1000,
        maxUses,
        approval,
      });
      setLastLink(link);
      setCopied(false);
      setQrDataUrl(await renderInviteQr(link));
    } catch {
      showError('Could not create an invite');
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async () => {
    if (lastLink === null) return;
    try {
      await navigator.clipboard.writeText(lastLink);
      setCopied(true);
    } catch {
      showError('Copy failed — select the link and copy it manually');
    }
  };

  const formatExpiry = (expiresAt: number): string =>
    new Date(expiresAt).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  return createPortal(
    <div
      role="button"
      tabIndex={0}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Enter') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Group invites"
        onClick={(e) => e.stopPropagation()}
        className="glass max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl p-6 border border-zinc-300/50 dark:border-zinc-700/50"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Invites — {group.name}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invites"
            className="-mr-2 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-400 transition-colors hover:bg-zinc-100/60 dark:bg-zinc-800/60"
          >
            ✕
          </button>
        </div>

        {/* ── Create form ── */}
        <div className="mb-4 rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-500">
            New invite
          </p>
          <div className="mb-2 flex flex-wrap gap-3">
            <label className="flex items-center gap-1.5 text-sm text-zinc-700 dark:text-zinc-300">
              Expires
              <select
                value={expiryDays}
                onChange={(e) => setExpiryDays(Number(e.target.value))}
                className="rounded-md border border-zinc-300/60 dark:border-zinc-700/60 bg-white dark:bg-zinc-900 px-2 py-1 text-sm"
              >
                <option value={1}>1 day</option>
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-sm text-zinc-700 dark:text-zinc-300">
              Uses
              <select
                value={maxUses}
                onChange={(e) => setMaxUses(Number(e.target.value))}
                className="rounded-md border border-zinc-300/60 dark:border-zinc-700/60 bg-white dark:bg-zinc-900 px-2 py-1 text-sm"
              >
                <option value={1}>1</option>
                <option value={5}>5</option>
                <option value={20}>20</option>
                <option value={50}>50</option>
              </select>
            </label>
          </div>
          <label className="mb-3 flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={approval}
              onChange={(e) => setApproval(e.target.checked)}
              className="h-4 w-4 rounded border-zinc-400 accent-indigo-500"
            />
            Require moderator approval
          </label>
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={creating}
            className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 disabled:opacity-50"
          >
            {creating ? 'Creating…' : 'Create invite'}
          </button>
        </div>

        {/* ── Fresh link + QR ── */}
        {lastLink !== null && (
          <div className="mb-4 rounded-lg border border-indigo-400/40 bg-indigo-500/10 p-3">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-indigo-300">
              Share this link — shown once
            </p>
            <p className="mb-2 break-all font-mono text-xs text-zinc-700 dark:text-zinc-300">
              {lastLink}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void copyLink()}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-500"
              >
                {copied ? 'Copied ✓' : 'Copy'}
              </button>
              {qrDataUrl !== null && (
                <img
                  src={qrDataUrl}
                  alt="Invite QR code"
                  className="h-28 w-28 rounded-md bg-white p-1"
                />
              )}
            </div>
          </div>
        )}

        {/* ── Approval queue ── */}
        {requests.length > 0 && (
          <div className="mb-4 rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 bg-zinc-50/40 dark:bg-zinc-900/40 p-3">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-500">
              Join requests
            </p>
            <ul className="flex flex-col gap-2">
              {requests.map((request) => (
                <li
                  key={`${request.inviteId}:${request.username}`}
                  className="flex items-center gap-2"
                >
                  <span className="min-w-0 flex-1 truncate text-sm text-zinc-800 dark:text-zinc-200">
                    {request.username}
                  </span>
                  <button
                    type="button"
                    onClick={() => decideJoinRequest(group.groupId, request.username, true)}
                    className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-emerald-500"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => decideJoinRequest(group.groupId, request.username, false)}
                    className="rounded-md bg-rose-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-rose-500"
                  >
                    Reject
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* ── Active invites ── */}
        <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-500">
          Active invites
        </p>
        {invites.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-500">
            No invites yet. Links are unrecoverable — the key exists only in the link you share.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {invites.map((invite) => (
              <li
                key={invite.inviteId}
                className="flex items-center gap-2 rounded-lg border border-zinc-200/60 dark:border-zinc-800/60 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-zinc-800 dark:text-zinc-200">
                    {invite.uses}/{invite.maxUses} uses · expires {formatExpiry(invite.expiresAt)}
                    {invite.approval ? ' · approval' : ''}
                  </p>
                  {invite.revoked && <p className="text-xs text-rose-400">Revoked</p>}
                </div>
                {!invite.revoked && (
                  <button
                    type="button"
                    onClick={() => revokeInvite(group.groupId, invite.inviteId)}
                    className="shrink-0 text-xs text-rose-400 transition-colors hover:text-rose-300"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-500">
          Signed in as {user?.username ?? '—'} · only the key hash is ever stored on the server.
        </p>
      </div>
    </div>,
    document.body,
  );
}
