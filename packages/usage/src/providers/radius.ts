import {
  type Balance,
  clampPercent,
  commonWindows,
  createSnapshot,
  createWindow,
  parseDate,
  readNumber,
  readRecord,
  readString,
  showInStatus,
  type UsageWindow,
} from "../usage.ts";
import { fetchJson, type ProviderContext, readModelAuth, resolveModelAccountKey, UsageProvider } from "./provider.ts";

const defaultGateway = "https://radius.pi.dev";

/** Radius gateway organization credit balance and monthly membership seat allowance. */
export class RadiusProvider extends UsageProvider {
  readonly id = "radius";
  readonly name = "Radius";
  readonly windows = [showInStatus(commonWindows.monthly)];

  matches(providerId: string): boolean {
    return providerId === "radius" || providerId.startsWith("radius-");
  }

  async resolveAccountKey(ctx: ProviderContext): Promise<string | null | undefined> {
    return await resolveModelAccountKey(ctx);
  }

  async fetchUsage(ctx: ProviderContext, endpoints?: readonly string[]) {
    const auth = await readModelAuth(ctx);
    if (!auth) {
      return undefined;
    }
    const origin = _resolveOrigin(endpoints?.[0] ?? auth.baseUrl);
    const headers = { Authorization: `Bearer ${auth.token}` };
    const context = readRecord(await fetchJson(`${origin}/v1/context`, headers));
    const orgId = readString(readRecord(context?.organization)?.id);
    if (!orgId) {
      return undefined;
    }
    const principalId = readString(readRecord(context?.actor)?.principal_id);
    const base = `${origin}/v1/organizations/${encodeURIComponent(orgId)}/billing`;
    const [billingResult, membershipResult] = await Promise.allSettled([
      fetchJson(base, headers),
      fetchJson(`${base}/membership`, headers),
    ]);
    if (billingResult.status === "rejected" && membershipResult.status === "rejected") {
      throw billingResult.reason;
    }
    const billing = billingResult.status === "fulfilled" ? billingResult.value : undefined;
    const membership = membershipResult.status === "fulfilled" ? membershipResult.value : undefined;
    const snapshot = parseRadiusUsage(billing, membership, principalId);
    if (snapshot) {
      return snapshot;
    }
    if (billingResult.status === "rejected") {
      throw billingResult.reason;
    }
    if (membershipResult.status === "rejected") {
      throw membershipResult.reason;
    }
    return undefined;
  }
}

/**
 * Normalizes Radius billing summary and membership responses for one principal.
 * @param billing Parsed body of `/v1/organizations/{id}/billing`, if available.
 * @param membership Parsed body of `/v1/organizations/{id}/billing/membership`, if available.
 * @param principalId Authenticated actor's `principal_id` from `/v1/context`.
 * @returns The principal's monthly seat window (when assigned) and organization balances.
 */
export function parseRadiusUsage(billing: unknown, membership: unknown, principalId?: string) {
  const windows: UsageWindow[] = [];
  const balances: Balance[] = [];
  let plan: string | undefined;

  const billingRecord = readRecord(billing);
  const currency = readString(billingRecord?.currency) ?? "USD";
  const balanceRecord = readRecord(billingRecord?.balance);
  const available = readNumber(balanceRecord?.available);
  if (available !== undefined) {
    balances.push({ label: "Available", amount: available, currency });
  }
  const creditBalance = readNumber(balanceRecord?.credit_balance);
  const reserved = readNumber(balanceRecord?.reserved);
  if (creditBalance !== undefined && reserved !== undefined && reserved > 0) {
    balances.push({ label: "Credit balance", amount: creditBalance, currency });
  }
  const charged = readNumber(readRecord(billingRecord?.current_period)?.actual_charged);
  if (charged !== undefined) {
    balances.push({ label: "Current month", amount: charged, currency });
  }

  const membershipRecord = readRecord(membership);
  if (principalId && Array.isArray(membershipRecord?.seats)) {
    const seat = membershipRecord.seats
      .map(readRecord)
      .find((entry) => readString(entry?.principal_id) === principalId);
    if (seat) {
      const allowance = readNumber(seat.allowance);
      const used = readNumber(seat.used);
      const resetAt = parseDate(readRecord(membershipRecord.membership)?.current_period_end);
      if (allowance !== undefined && allowance > 0 && used !== undefined) {
        windows.push(createWindow(commonWindows.monthly, clampPercent((used / allowance) * 100), resetAt));
      }
      const tierId = readString(seat.tier);
      const tiers = Array.isArray(membershipRecord.tiers) ? membershipRecord.tiers.map(readRecord) : [];
      const tierLabel = tierId ? readString(tiers.find((tier) => readString(tier?.id) === tierId)?.label) : undefined;
      plan = tierLabel ?? tierId;
    }
  }

  return createSnapshot(windows, balances, plan);
}

function _resolveOrigin(candidate: string | undefined): string {
  if (!candidate) {
    return defaultGateway;
  }
  const url = URL.parse(candidate);
  return url?.protocol === "https:" && !url.username && !url.password ? url.origin : defaultGateway;
}
