// ── Envelope v2 (C3/C4): discriminated JSON inside the E2EE plaintext ──

import type {
  MediaDescriptor,
  ParsedEnvelope,
  PollDefinition,
  PollEnvelope,
  PollMode,
  ReplyRef,
} from '../types';
import { parseAvatarEnvelope } from './avatar';
import { parseMediaMessage } from './media';

const REPLY_EXCERPT_MAX = 140;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseReplyRef(value: unknown): ReplyRef | null {
  if (!isRecord(value)) return null;
  const { id, u, e } = value;
  if (typeof id === 'string' && typeof u === 'string' && typeof e === 'string') {
    return { id, u, e };
  }
  return null;
}

// Parse order matters (spec C3): JSON.parse first, then t === 'media',
// then t === 'text', then t === 'poll'; a failed parse is legacy raw text;
// any other t renders the raw string as-is.
// `exp` (Tier-3 C) is read from the same record: a finite number > 0 rides
// along as the expiry, anything else is dropped so the message still renders
// and simply never expires (drop-never-reject, same as `d`).
function parseExpiresAt(fields: Record<string, unknown>): number | null {
  const raw = fields['exp'];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
}

// Item 15.1: burn-on-read delay rides inside the encrypted envelope (like
// `exp`), so the server never learns the flag. Valid = integer seconds in
// 1..3600; anything else drops (drop-never-reject) and the message simply
// never burns.
export const BURN_MIN_SECONDS = 1;
export const BURN_MAX_SECONDS = 3600;

function parseBurnSeconds(fields: Record<string, unknown>): number | undefined {
  const raw = fields['burn'];
  return typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= BURN_MIN_SECONDS &&
    raw <= BURN_MAX_SECONDS
    ? raw
    : undefined;
}

export function parseEnvelope(plaintext: string): ParsedEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    return { kind: 'raw', text: plaintext, expiresAt: null };
  }
  if (!isRecord(parsed)) return { kind: 'raw', text: plaintext, expiresAt: null };
  const expiresAt = parseExpiresAt(parsed);

  if (parsed['t'] === 'media') {
    const message = parseMediaMessage(plaintext);
    // A malformed descriptor falls back to raw so the bubble keeps showing
    // the plaintext instead of an empty attachment slot. Caption (`cap`)
    // and album (`al`) ride along when valid; a bad one drops just that key.
    return message !== null
      ? {
          kind: 'media',
          descriptor: message.descriptor,
          ...(message.cap !== undefined ? { cap: message.cap } : {}),
          ...(message.al !== undefined ? { al: message.al } : {}),
          expiresAt,
        }
      : { kind: 'raw', text: plaintext, expiresAt };
  }

  if (parsed['t'] === 'avatar') {
    // Diverted by every receive path before rendering; the variant exists
    // so a stray avatar envelope can never fall through to raw text.
    const entry = parseAvatarEnvelope(plaintext);
    return entry !== null
      ? { kind: 'avatar', entry, expiresAt: null }
      : { kind: 'raw', text: plaintext, expiresAt };
  }

  if (parsed['t'] === 'text') {
    const body = parsed['b'];
    if (typeof body !== 'string') return { kind: 'raw', text: plaintext, expiresAt };
    const burnSeconds = parseBurnSeconds(parsed);
    return {
      kind: 'text',
      body,
      reply: parseReplyRef(parsed['r']),
      expiresAt,
      ...(burnSeconds !== undefined ? { burnSeconds } : {}),
    };
  }

  if (parsed['t'] === 'poll') {
    const poll = parsePollFields(parsed);
    // A poll breaking the B1 rules renders as raw text, same fallback as a
    // malformed media descriptor.
    return poll !== null
      ? { kind: 'poll', poll, expiresAt }
      : { kind: 'raw', text: plaintext, expiresAt };
  }

  if (parsed['t'] === 'system') {
    const text = parsed['text'];
    if (typeof text !== 'string' || text.length < 1 || text.length > 500) {
      return { kind: 'raw', text: plaintext, expiresAt };
    }
    return { kind: 'system', text, expiresAt };
  }

  return { kind: 'raw', text: plaintext, expiresAt };
}

// B1 rules: q 1..200 chars (raw length), 2..10 options of 1..60 chars each,
// entries unique by exact string match. Item 12.3: an absent or unknown `m`
// reads as 'single' and a malformed `c` drops (drop-never-reject) — a poll
// never fails to render because of the v2 fields.
function parsePollFields(fields: Record<string, unknown>): PollDefinition | null {
  const question = fields['q'];
  if (typeof question !== 'string' || question.length < 1 || question.length > 200) return null;

  const options = fields['o'];
  if (!Array.isArray(options)) return null;
  if (options.length < 2 || options.length > 10) return null;
  const parsed: string[] = [];
  for (const option of options) {
    if (typeof option !== 'string' || option.length < 1 || option.length > 60) return null;
    parsed.push(option);
  }
  if (new Set(parsed).size !== parsed.length) return null;

  const rawMode = fields['m'];
  const mode: PollMode =
    rawMode === 'multi' || rawMode === 'quiz' || rawMode === 'ranked' ? rawMode : 'single';
  if (mode !== 'quiz') return { question, options: parsed, mode };

  const rawCorrect = fields['c'];
  if (!Array.isArray(rawCorrect)) return { question, options: parsed, mode };
  const indices: number[] = [];
  for (const entry of rawCorrect) {
    if (!Number.isInteger(entry) || entry < 0 || entry >= parsed.length) {
      return { question, options: parsed, mode };
    }
    indices.push(entry);
  }
  if (new Set(indices).size !== indices.length) return { question, options: parsed, mode };
  return { question, options: parsed, mode, correct: indices };
}

// Every newly sent text message goes through here, reply or not. `exp` is
// the conversation-timer expiry (epoch ms) stamped at wrap time; when the
// timer is off the field is left out entirely. `burn` (item 15.1) is the
// burn-on-read delay in seconds; out-of-range values are dropped rather
// than rejected so a bad caller still sends the message (no burn).
export function wrapTextEnvelope(
  body: string,
  reply?: ReplyRef | null,
  exp?: number,
  burn?: number,
): string {
  const envelope: { t: 'text'; b: string; r?: ReplyRef; exp?: number; burn?: number } = {
    t: 'text',
    b: body,
  };
  if (reply != null) envelope.r = reply;
  if (exp !== undefined) envelope.exp = exp;
  if (
    burn !== undefined &&
    Number.isInteger(burn) &&
    burn >= BURN_MIN_SECONDS &&
    burn <= BURN_MAX_SECONDS
  ) {
    envelope.burn = burn;
  }
  return JSON.stringify(envelope);
}

// Outgoing poll envelope; returns null when the B1 rules would make the
// receiver render it as raw text. Item 12.3: non-single modes ride `m`, a
// quiz carries valid correct-answer indices in `c` (invalid ones drop).
export function wrapPollEnvelope(
  question: string,
  options: readonly string[],
  exp?: number,
  mode: PollMode = 'single',
  correct?: readonly number[] | null,
): string | null {
  const poll = parsePollFields({ q: question, o: options, m: mode, c: correct ?? undefined });
  if (poll === null) return null;
  const envelope: PollEnvelope = {
    t: 'poll',
    q: poll.question,
    o: poll.options,
    ...(poll.mode !== 'single' ? { m: poll.mode } : {}),
    ...(poll.mode === 'quiz' && poll.correct !== undefined ? { c: poll.correct } : {}),
    ...(exp !== undefined ? { exp } : {}),
  };
  return JSON.stringify(envelope);
}

// Sender side of the conversation timer (Tier-3 C): timer > 0 stamps every
// outgoing envelope with `exp = now + seconds*1000`; timer 0 sends no field.
// Outgoing system control message envelope (Tier-4 E). `exp` optional.
export function wrapSystemEnvelope(text: string, exp?: number): string {
  const envelope: { t: 'system'; text: string; exp?: number } = { t: 'system', text };
  if (exp !== undefined) envelope.exp = exp;
  return JSON.stringify(envelope);
}

export function expForTimer(seconds: number, nowMs: number): number | undefined {
  return seconds > 0 ? nowMs + seconds * 1000 : undefined;
}

// Reply excerpt: first 140 chars of the original body; media targets use
// the file name or "Attachment", poll targets the question (C5).
export function excerptOf(text: string): string {
  return text.length > REPLY_EXCERPT_MAX ? text.slice(0, REPLY_EXCERPT_MAX) : text;
}

export function replyExcerptFor(
  body: string,
  media: { readonly name?: string | undefined } | null | undefined,
  poll?: PollDefinition | null,
): string {
  if (media != null) return excerptOf(media.name ?? 'Attachment');
  if (poll != null) return excerptOf(poll.question);
  return excerptOf(body);
}

export function mediaDescriptorOf(parsed: ParsedEnvelope): MediaDescriptor | null {
  return parsed.kind === 'media' ? parsed.descriptor : null;
}
