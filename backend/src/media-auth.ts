import { CONSTANTS } from './types';

type MediaTokenEntry = {
  readonly userId: string;
  readonly scope: string;
  readonly expiresAt: number;
};

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

// Media tokens are scoped per issuing socket, not per user: a logout (or a
// re-login) on one device must not invalidate the token another linked
// device is actively using for uploads. The scope is the socket id; stale
// scopes from dead sockets age out through the normal TTL.
export class MediaAuth {
  readonly #byToken = new Map<string, MediaTokenEntry>();
  readonly #tokenByScope = new Map<string, string>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(ttlMs?: number, now?: () => number) {
    this.#ttlMs = ttlMs ?? CONSTANTS.MEDIA_TOKEN_TTL_MS;
    this.#now = now ?? Date.now;
  }

  issue(userId: string, scope: string): string {
    const previous = this.#tokenByScope.get(scope);
    if (previous !== undefined) {
      this.#byToken.delete(previous);
      this.#tokenByScope.delete(scope);
    }

    const token = randomToken();
    this.#byToken.set(token, { userId, scope, expiresAt: this.#now() + this.#ttlMs });
    this.#tokenByScope.set(scope, token);
    return token;
  }

  verify(token: string): { userId: string } | undefined {
    const entry = this.#byToken.get(token);
    if (entry === undefined) {
      return undefined;
    }
    if (this.#now() >= entry.expiresAt) {
      this.#byToken.delete(token);
      if (this.#tokenByScope.get(entry.scope) === token) {
        this.#tokenByScope.delete(entry.scope);
      }
      return undefined;
    }
    return { userId: entry.userId };
  }

  // `auth:logout`: drop the token this scope was issued, leaving every
  // other device's token intact.
  revoke(scope: string): void {
    const token = this.#tokenByScope.get(scope);
    if (token === undefined) return;
    this.#byToken.delete(token);
    this.#tokenByScope.delete(scope);
  }

  destroy(): void {
    this.#byToken.clear();
    this.#tokenByScope.clear();
  }
}
