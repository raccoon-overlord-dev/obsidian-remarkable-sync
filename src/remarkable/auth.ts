import { register, remarkable, ResponseError, type RemarkableApi } from "rmapi-js";

/** SecretStorage id: lowercase alphanumeric with dashes, per the API's own rule. */
export const DEVICE_TOKEN_SECRET = "remarkable-device-token";

/** reMarkable's deviceDesc is a closed enum; anything else is rejected at registration. */
const DEVICE_DESC = "desktop-linux";

/** Session tokens last ~3h. Re-authenticate well before that rather than on failure. */
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, secret: string): void;
}

/**
 * Exchange the one-time code from my.remarkable.com for a device token.
 * Device tokens do not expire, so this runs once per vault.
 */
export async function pairDevice(code: string, secrets: SecretStore): Promise<void> {
  const trimmed = code.trim();
  if (!/^[a-z0-9]{8}$/i.test(trimmed)) {
    throw new Error("A pairing code is 8 letters or digits. Check the code and try again.");
  }
  const deviceToken = await register(trimmed, { deviceDesc: DEVICE_DESC });
  secrets.setSecret(DEVICE_TOKEN_SECRET, deviceToken);
}

/** SecretStorage has no delete, so an empty string is how a secret is cleared. */
export function unpairDevice(secrets: SecretStore): void {
  secrets.setSecret(DEVICE_TOKEN_SECRET, "");
}

export function isPaired(secrets: SecretStore): boolean {
  return !!secrets.getSecret(DEVICE_TOKEN_SECRET);
}

function isSessionExpired(e: unknown): boolean {
  return e instanceof ResponseError && (e.status === 401 || e.status === 403);
}

/**
 * Holds the authenticated client. The device token lives in SecretStorage; the short-lived
 * session token stays in memory only and is never persisted.
 */
export class RemarkableClient {
  private pending: Promise<RemarkableApi> | null = null;
  private authedAt = 0;

  constructor(private readonly secrets: SecretStore) {}

  /** Drop the cached session, e.g. after unpairing or re-pairing. */
  reset(): void {
    this.pending = null;
    this.authedAt = 0;
  }

  private connect(): Promise<RemarkableApi> {
    const deviceToken = this.secrets.getSecret(DEVICE_TOKEN_SECRET);
    if (!deviceToken) throw new Error("No reMarkable device is paired. Pair one in the plugin settings.");
    this.authedAt = Date.now();
    this.pending = remarkable(deviceToken).catch((e: unknown) => {
      this.reset(); // never cache a rejected promise
      throw e;
    });
    return this.pending;
  }

  private api(): Promise<RemarkableApi> {
    if (!this.pending || Date.now() - this.authedAt > SESSION_TTL_MS) return this.connect();
    return this.pending;
  }

  /**
   * Run an API call, re-authenticating once if the session token turned out to be expired.
   * Only auth failures are retried: a retried write could double-apply.
   */
  async run<T>(fn: (api: RemarkableApi) => Promise<T>): Promise<T> {
    try {
      return await fn(await this.api());
    } catch (e) {
      if (!isSessionExpired(e)) throw e;
      this.reset();
      return fn(await this.api());
    }
  }
}
