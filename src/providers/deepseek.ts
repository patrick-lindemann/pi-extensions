import { type Balance, createSnapshot, readCount, readRecord, readString } from "../usage.ts";
import { HttpUsageProvider } from "./provider.ts";

/** DeepSeek API balance. DeepSeek has no quota windows. */
export class DeepSeekProvider extends HttpUsageProvider {
  readonly id = "deepseek";
  readonly name = "DeepSeek";
  readonly windows = [];
  readonly endpoints = ["https://api.deepseek.com/user/balance"];

  protected parse(payload: unknown) {
    const infos = readRecord(payload)?.balance_infos;
    const balances: Balance[] = [];
    for (const info of Array.isArray(infos) ? infos : []) {
      const item = readRecord(info);
      const amount = readCount(item?.total_balance);
      const currency = readString(item?.currency);
      if (amount !== undefined && currency) {
        balances.push({ label: "Balance", amount, currency });
      }
    }
    return createSnapshot([], balances);
  }
}
