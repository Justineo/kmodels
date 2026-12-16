import { expect, it } from "vite-plus/test";
import { modelConsumer } from "../scripts/audit-publication.ts";
import { cases } from "../scripts/publication-audits.ts";
const at = "2026-12-09T00:00:00.000Z",
  version = "a".repeat(64);
const binding = { provider_id: "nvidia", catalog_version: version, generated_at: at };
const provider = { ...binding, provider: { coverage: { status: "fresh" } } };
const card =
  '<link rel="canonical" href="' +
  cases.nvidia_embed_qa.guide +
  '"><h1>embed-qa-4</h1><p>This NIM Endpoint has been deprecated</p>';
const model = {
  model_id: "nvidia/embed-qa-4",
  variants: [{ status: "deprecated", api_endpoints: [] }],
};
it("requires the exact current NVIDIA card and deployed variant", () => {
  const index = { ...binding, models: [model] };
  const check = (guide: string, data: unknown) =>
    modelConsumer("nvidia_embed_qa", guide, data, provider, at, version);
  expect(check(card, index)).toMatchObject({ complete: true, checks: [{ ok: true }] });
  const config = {
    artifactName: "embed-qa-4",
    attributes: {
      deprecationNotice:
        "This API will be deprecated on 07/30/2025. It will no longer be supported after 07/30/2025.",
    },
  };
  const frame = JSON.stringify([1, "a:" + JSON.stringify(config) + "\n"]);
  const script = "<script>self.__next_f.push(" + frame + ")</script>";
  const embedded =
    card.split("<h1>")[0] + "<title>embed-qa-4 Model by NVIDIA | NVIDIA NIM</title>" + script;
  expect(check(embedded, index)).toMatchObject({ complete: true, checks: [{ ok: true }] });
  for (const alternate of [
    embedded + script,
    embedded.replace("07/30/2025", "07/30/2030"),
    embedded.replace("/nvidia/embed", "/other/embed"),
    embedded.replace("by NVIDIA", "by Other"),
    embedded.replace(script, script.replace("embed-qa-4", "embed-qa-5")),
    embedded.replace("self.__next_f.push", "console.log"),
    card.replace("/nvidia/embed", "/other/embed"),
    card.replace("<h1>embed", "<h1>other"),
    card.replace("<p>", "<script>").replace("</p>", "</script>"),
  ])
    expect(check(alternate, index).complete).toBe(false);
  expect(check(card, { ...index, catalog_version: "b".repeat(64) }).complete).toBe(false);
  for (const models of [
    [],
    [model, model],
    [{ ...model, variants: [] }],
    [{ ...model, variants: [{ status: "active" }] }],
    [
      {
        ...model,
        variants: [{ status: "deprecated", api_endpoints: [{ path: "v1/embeddings" }] }],
      },
    ],
  ])
    expect(check(card, { ...index, models }).checks[0]?.ok).toBe(false);
});
