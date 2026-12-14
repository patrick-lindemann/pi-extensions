import { createHash } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readRecord, readString, type Snapshot, type WindowSpec } from "../usage.ts";

/** Pi data a provider can use to authenticate: a model of the provider to read and the registry that holds its credentials. */
export type ProviderContext = Pick<ExtensionContext, "model" | "modelRegistry">;

/** Resolved Pi credential for a model. */
export interface ModelAuth {
  token: string;
  /** True for Pi OAuth, false for API key or non-OAuth, undefined when the registry did not report auth mode. */
  isOAuth?: boolean;
  /** Provider-resolved base URL when Pi supplies one. */
  baseUrl?: string;
}

/** HTTP error carrying its numeric status so callers can distinguish auth rejections from transient failures. */
export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(status === 429 ? "Rate-limited (HTTP 429)" : `HTTP ${status}`);
    this.status = status;
  }
}

/** Reads subscription quota or account balance for a family of Pi providers. */
export abstract class UsageProvider {
  /** The family ID that configuration overrides use. */
  abstract readonly id: string;
  /** Display name for `/usage`. */
  abstract readonly name: string;
  /**
   * The profile: every window the provider can report, in display order. The status entry selects windows by their IDs and
   * shows the entries marked `status` when the configuration selects none. Providers that report only balances have
   * an empty profile.
   */
  abstract readonly windows: readonly WindowSpec[];
  /** Name fragments of the quota groups that `/usage` shows when the configuration sets no `groups`. Unset shows all. */
  readonly groups?: readonly string[];

  /**
   * Tells whether this provider reads usage for a Pi provider.
   * @param providerId The exact Pi provider ID, for example `openai-codex-2`.
   * @returns True if the ID belongs to this family. The default accepts only `id`.
   */
  matches(providerId: string): boolean {
    return providerId === this.id;
  }

  /**
   * Computes a non-secret fingerprint for the active account without making network requests.
   * Returns a string when an account is identified, null when no credentials are configured, or undefined when the
   * account cannot be determined (for example an expired OAuth session before reauthentication).
   */
  async resolveAccountKey(_ctx: ProviderContext): Promise<string | null | undefined> {
    return undefined;
  }

  /**
   * Reads the current usage.
   * @param ctx The model whose credentials to use, and Pi's model registry.
   * @param endpoints Configured HTTPS URLs that replace the bundled ones. Providers that do not use HTTP ignore them.
   * @returns A normalized snapshot, or undefined if credentials or a usable response are unavailable.
   * @throws Rejects on network, process or credential errors, so the caller can keep the last good snapshot.
   */
  abstract fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]): Promise<Snapshot | undefined>;
}

/** The credentials of one usage request. */
export interface Authorization {
  /** Request headers with the credentials, for example `Authorization`. */
  headers: Record<string, string>;
  /** The subscription name, for providers whose usage response does not contain it. */
  plan?: string;
  /** Provider-resolved URLs used when the caller does not pass explicit override endpoints. */
  endpoints?: readonly string[];
}

/** A provider that reads one JSON document with the model's credentials, trying fallback URLs in order. */
export abstract class HttpUsageProvider extends UsageProvider {
  /** Bundled URLs, tried in order. */
  abstract readonly endpoints: readonly string[];
  /** Headers that every request sends in addition to the credentials. */
  protected readonly headers: Readonly<Record<string, string>> = {};

  /**
   * Normalizes a response body.
   * @param payload Parsed JSON response.
   * @param url The endpoint that sent the response.
   * @returns A snapshot, or undefined if the response is not recognized.
   */
  protected abstract parse(payload: unknown, url: string): Snapshot | undefined;

  /**
   * Reads the credentials for the request.
   * @param ctx Pi context with the model whose credentials to use.
   * @returns The credentials, or undefined if none are configured. The default sends Pi's token for the model as a
   *   bearer token.
   */
  protected async authorize(ctx: ProviderContext): Promise<Authorization | undefined> {
    const token = await readModelToken(ctx);
    return token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    return await resolveModelAccountKey(ctx);
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]): Promise<Snapshot | undefined> {
    const auth = await this.authorize(ctx);
    if (!auth) {
      return undefined;
    }
    const urls = endpoints ?? auth.endpoints ?? this.endpoints;
    const headers = { ...this.headers, ...auth.headers };
    for (const [index, url] of urls.entries()) {
      try {
        const snapshot = this.parse(await fetchJson(url, headers), url);
        if (snapshot) {
          snapshot.plan ??= auth.plan;
          return snapshot;
        }
      } catch (error) {
        if (index === urls.length - 1 || _isAuthStatusError(error)) {
          throw error;
        }
      }
    }
    return undefined;
  }
}

/**
 * Requests a JSON document without following redirects.
 * @param url The HTTPS URL.
 * @param headers Request headers, including credentials.
 * @param init Method and body for requests other than GET.
 * @returns The parsed body.
 * @throws An error naming the status for an HTTP error status. Rejects on network errors, timeouts and invalid JSON.
 */
export async function fetchJson(
  url: string,
  headers: Record<string, string>,
  init: Pick<RequestInit, "method" | "body"> = {},
): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", ...headers },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new HttpStatusError(response.status);
  }
  return await response.json();
}

/**
 * Reads the credential and auth mode that Pi uses for the model.
 * Returns undefined when no credential is configured. Throws when Pi reports a credential or refresh error such as an
 * expired OAuth session.
 */
export async function readModelAuth(ctx: ProviderContext): Promise<ModelAuth | undefined> {
  if (!ctx.model) {
    return undefined;
  }
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(ctx.model);
  if (!auth.ok) {
    const message = readString(auth.error);
    if (message && !/^no api key found\b/iu.test(message)) {
      throw new Error(message);
    }
    return undefined;
  }
  const token = _extractToken(auth);
  if (!token) {
    return undefined;
  }
  const isOAuth = ctx.modelRegistry.isUsingOAuth?.(ctx.model);
  const rawBaseUrl = "baseUrl" in auth ? readString((auth as { baseUrl?: unknown }).baseUrl) : undefined;
  const modelBaseUrl = "baseUrl" in ctx.model ? readString((ctx.model as { baseUrl?: unknown }).baseUrl) : undefined;
  return {
    token,
    ...(isOAuth === undefined ? {} : { isOAuth }),
    ...((rawBaseUrl ?? modelBaseUrl) ? { baseUrl: rawBaseUrl ?? modelBaseUrl } : {}),
  };
}

/**
 * Reads the API key or bearer token that Pi uses for the model.
 * @param ctx Pi context with the model and its registry.
 * @returns The token, or undefined if the model has no usable credential.
 */
export async function readModelToken(ctx: ProviderContext): Promise<string | undefined> {
  return (await readModelAuth(ctx))?.token;
}

/** Computes a SHA-256 fingerprint for an account identifier or secret without storing raw credentials. */
export function hashAccount(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Reads a stable account claim from a JWT access token so OAuth refreshes keep the same account fingerprint. */
export function readJwtAccount(token: string): string | undefined {
  const segment = token.split(".")[1];
  if (!segment) {
    return undefined;
  }
  try {
    const payload = readRecord(JSON.parse(Buffer.from(segment, "base64url").toString("utf8")));
    if (!payload) {
      return undefined;
    }
    const openaiAuth = readRecord(payload["https://api.openai.com/auth"]);
    return (
      readString(openaiAuth?.chatgpt_account_id) ??
      readString(payload.sub) ??
      readString(payload.email) ??
      readString(payload.user_id)
    );
  } catch {
    return undefined;
  }
}

/**
 * Computes a local account fingerprint from Pi's model credentials without making network calls.
 * Returns null when no credentials are configured, or undefined when resolving credentials throws (such as expired OAuth).
 */
export async function resolveModelAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
  try {
    const auth = await readModelAuth(ctx);
    if (!auth) {
      return null;
    }
    const mode = auth.isOAuth === true ? "oauth" : auth.isOAuth === false ? "key" : "token";
    const claim = readJwtAccount(auth.token);
    return hashAccount(`${mode}:${claim ?? auth.token}`);
  } catch {
    return undefined;
  }
}

function _extractToken(auth: {
  apiKey?: string;
  headers?: Record<string, string | null | undefined>;
}): string | undefined {
  if (auth.apiKey) {
    return auth.apiKey;
  }
  const header = auth.headers?.Authorization ?? auth.headers?.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : undefined;
}

function _isAuthStatusError(error: unknown): boolean {
  return error instanceof HttpStatusError && (error.status === 401 || error.status === 403);
}
