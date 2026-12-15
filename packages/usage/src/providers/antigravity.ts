import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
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
import { type ProviderContext, UsageProvider } from "./provider.ts";

const execFileAsync = promisify(execFile);

/** Bucket tags in display order. The 5-hour limit runs out first, so it comes first. */
const bucketWindows = [
  ["5h", commonWindows.fiveHour],
  ["weekly", commonWindows.weekly],
] as const;

export type AgyRunner = (command: string, args: readonly string[]) => Promise<string>;

async function _runAgy(command: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(command, [...args], { timeout: 35_000, maxBuffer: 1024 * 1024 });
  return stdout;
}

/** Antigravity quota groups, read through the `agy` CLI that Antigravity bridges use. */
export class AntigravityProvider extends UsageProvider {
  readonly id = "antigravity";
  readonly name = "Antigravity";
  /** The status entry shows these windows for the quota group of the active model. */
  readonly windows = [showInStatus(commonWindows.fiveHour), commonWindows.weekly];
  readonly groups = ["gemini"];
  private readonly runCommand: AgyRunner;

  constructor(runCommand: AgyRunner = _runAgy) {
    super();
    this.runCommand = runCommand;
  }

  matches(providerId: string): boolean {
    return providerId.startsWith("antigravity") || providerId === "agy" || providerId.startsWith("agy-");
  }

  async fetchUsage(ctx: ProviderContext) {
    // The `/usage` command in print mode answers from the account quota and uses no tokens.
    const stdout = await this.runCommand(process.env.AGY_BIN || "agy", [
      "--print",
      "/usage",
      "--output-format",
      "json",
      "--print-timeout",
      "30s",
    ]);
    return parseAntigravityUsage(JSON.parse(stdout), ctx.model?.id);
  }
}

/**
 * Normalizes the JSON output of `agy --print /usage`.
 * @param payload Parsed command output.
 * @param modelId Active model ID. The status entry uses the group whose name or model list matches it, else the first group.
 * @returns One 5-hour and one weekly window per quota group, or undefined if the output holds no groups.
 */
export function parseAntigravityUsage(payload: unknown, modelId?: string) {
  const data = readRecord(readRecord(readRecord(payload)?.command)?.data);
  const groups = Array.isArray(data?.groups) ? data.groups.map(readRecord) : [];
  const statusGroup = groups.find((group) => _groupHasModel(group, modelId)) ?? groups[0];
  const windows: UsageWindow[] = [];
  for (const group of groups) {
    const buckets = Array.isArray(group?.buckets) ? group.buckets.map(readRecord) : [];
    for (const [tag, spec] of bucketWindows) {
      const bucket = buckets.find((item) => item?.window === tag);
      const remaining = readNumber(bucket?.remaining_fraction);
      if (remaining !== undefined) {
        windows.push(
          createWindow(spec, clampPercent((1 - remaining) * 100), parseDate(bucket?.reset_time), {
            group: readString(group?.name),
            status: group === statusGroup,
          }),
        );
      }
    }
  }
  return createSnapshot(windows);
}

function _groupHasModel(group: Record<string, unknown> | undefined, modelId: string | undefined): boolean {
  const family = modelId?.split(/[-_.]/u)[0]?.toLowerCase();
  if (!family) {
    return false;
  }
  return `${readString(group?.name) ?? ""} ${readString(group?.description) ?? ""}`.toLowerCase().includes(family);
}
