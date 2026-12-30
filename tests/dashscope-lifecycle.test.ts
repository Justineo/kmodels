import { expect, it } from "vite-plus/test";
import { parseSource } from "../src/catalog/adapters.ts";
import { manifests } from "../src/catalog/manifests.ts";

function parseLifecycle(scheduledRows: string) {
  const manifest = manifests.find(({ provider }) => provider.id === "dashscope");
  const source = manifest?.sources.find(({ id }) => id === "dashscope-lifecycle");
  if (manifest === undefined || source === undefined)
    throw new Error("Missing DashScope lifecycle");
  const findings: string[] = [];
  const { models } = parseSource({
    source,
    provider: { ...manifest.provider, source_ids: manifest.sources.map(({ id }) => id) },
    observedAt: "2026-12-30T04:03:17.371Z",
    body: JSON.stringify({
      index: {
        url: source.url,
        body: `<h2>Planned offline models</h2><table>
        <tr><th>Date</th><th>Model ID</th><th>Announcement</th></tr>
        <tr><td>December 14, 2026</td><td>international-summary-model</td>
        <td>Model offline notice</td></tr></table>`,
      },
      documents: [
        {
          url: "https://help.aliyun.com/zh/model-studio/model-depreciation",
          body: `<h2>计划下线模型</h2><table>
          <tr><th>日期</th><th>模型 ID</th><th>公告与迁移建议</th></tr>
          ${scheduledRows}</table>
          <h2>已下线模型</h2><table>
          <tr><th>日期</th><th>模型 ID</th><th>公告</th></tr>
          <tr><td>2026年11月25日</td>
          <td>qwen4-max-preview（Token Plan 中使用原模型 ID 的请求自动路由至 qwen4-max）</td>
          <td>模型升级通知</td></tr></table>`,
        },
      ],
    }),
    onContractFinding: (finding) => findings.push(...finding.diagnostics.map(({ path }) => path)),
  });
  return { models, findings };
}

it("reads the China scheduled table with migration advice and line-separated direct models", () => {
  const { models, findings } = parseLifecycle(`
    <tr><td>2027年3月1日（以实际变更时间为准）</td>
    <td>baichuan2-turbo、MiniMax-M2.5、qwen3.6-flash（仅美东（弗吉尼亚）的美国部署模式）</td>
    <td>部分历史老旧模型下线通知</td></tr>
    <tr><td>2027年1月19日 10:00（以实际变更时间为准）</td>
    <td>qwen3.5-plus、qwen3.5-plus-2026-02-15、qwen3.5-plus-2026-04-20、qwen3.5-397b-a17b</td>
    <td>部分 Qwen3.5 系列旧版本模型下线通知</td></tr>
    <tr><td>2027年1月1日</td>
    <td>月之暗面直供的 kimi/kimi-k2.6、kimi/kimi-k2.7-code、kimi/kimi-k2.7-code-highspeed、kimi/kimi-k2.8-preview<span class="help-letter-space"></span><br>稀宇科技直供的 MiniMax/MiniMax-M2.7、MiniMax/MiniMax-M2.5、MiniMax/MiniMax-M2.1</td>
    <td>建议在下线前将 Kimi 模型切换至 Kimi-K3.2，将 MiniMax 模型切换至 MiniMax-M4，也可选择其他模型。</td></tr>
    <tr><td>2026年12月14日</td><td>decision-model-preview</td><td>decision-model-preview模型下线通知</td></tr>
  `);
  expect(findings).toEqual([]);
  expect(models.map(({ model_id, retired_at }) => [model_id, retired_at])).toEqual([
    ["baichuan2-turbo", "2027-03-01"],
    ["decision-model-preview", "2026-12-14"],
    ["kimi/kimi-k2.6", "2027-01-01"],
    ["kimi/kimi-k2.7-code", "2027-01-01"],
    ["kimi/kimi-k2.7-code-highspeed", "2027-01-01"],
    ["kimi/kimi-k2.8-preview", "2027-01-01"],
    ["MiniMax-M2.5", "2027-03-01"],
    ["MiniMax/MiniMax-M2.1", "2027-01-01"],
    ["MiniMax/MiniMax-M2.5", "2027-01-01"],
    ["MiniMax/MiniMax-M2.7", "2027-01-01"],
    ["qwen3.5-397b-a17b", "2027-01-19"],
    ["qwen3.5-plus", "2027-01-19"],
    ["qwen3.5-plus-2026-02-15", "2027-01-19"],
    ["qwen3.5-plus-2026-04-20", "2027-01-19"],
    ["qwen4-max-preview", undefined],
  ]);
  for (const model of models.filter(({ model_id }) => model_id !== "qwen4-max-preview")) {
    expect(model).toMatchObject({
      status: "deprecated",
      replacement_model_ids: [],
      pricing_state: "unknown",
      price_facts: [],
      raw_price_facts: [],
    });
  }
  expect(models.at(-1)).toMatchObject({
    status: "legacy",
    replacement_model_ids: ["qwen4-max"],
  });
});

it("reports an invalid schedule and unreviewed direct-model entries without losing valid siblings", () => {
  const { models, findings } = parseLifecycle(`
    <tr><td>2027年2月30日</td><td>qwen-invalid-date</td><td>2027年3月1日</td></tr>
    <tr><td>2027年1月1日</td>
    <td>月之暗面直供的 kimi/kimi-k2.6、MiniMax/wrong-namespace<br>其他直供的 kimi/unknown-vendor、unreviewed-model</td>
    <td>建议在下线前将 Kimi 模型切换至 Kimi-K3.2</td></tr>
  `);
  expect(models.map(({ model_id }) => model_id)).toEqual(["kimi/kimi-k2.6", "qwen4-max-preview"]);
  expect(findings).toEqual([
    "/documents/1/tables/0/rows/0/retired_at",
    "/documents/1/tables/0/rows/1/model",
  ]);
});
