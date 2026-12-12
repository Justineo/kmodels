import { describe, expect, it } from "vite-plus/test";
import ModelPriceCell from "../src/components/ModelPriceCell.vue";
import { renderComponent } from "./render-component.ts";

describe("model price cell", () => {
  it("shows complete exact prices without a tooltip", async () => {
    const html = await renderComponent(ModelPriceCell, {
      price: {
        amount: "$0.08",
        displayUnit: "video",
        accessibleText: "video_generation: USD 0.08 per video",
      },
    });

    expect(html).toContain('aria-label="video_generation: USD 0.08 per video"');
    expect(html).toContain("$0.08");
    expect(html).toContain("/ video");
    expect(html).not.toContain("ui-tooltip-trigger");
    expect(html).not.toContain('tabindex="0"');
  });

  it("makes the reference conditions and group action accessible", async () => {
    const price = {
      amount: "$0.04",
      displayUnit: "image",
      accessibleText: "USD 0.04 per image",
      basis: "Reference price (Usage)",
    };
    const row = await renderComponent(ModelPriceCell, { price });
    expect(row).toContain(
      'aria-label="USD 0.04 per image. Reference price (Usage). Open pricing details"',
    );
    expect(row).toContain("/ image");
    expect(row).not.toContain("aria-expanded");
    const group = await renderComponent(ModelPriceCell, {
      price,
      group: { expanded: false, toggleLabel: "Expand 2 versions" },
    });
    expect(group).toContain('aria-expanded="false"');
    expect(group).toContain("Expand 2 versions");
    expect(group).not.toContain("Open pricing details");
  });

  it("distinguishes conditional rates from absent meters", async () => {
    const html = await renderComponent(ModelPriceCell, {
      price: { varies: true, description: "Cache price varies." },
    });
    expect(html).toContain("Varies. Cache price varies. Open pricing details");
    expect(html).not.toContain("—");
    expect(await renderComponent(ModelPriceCell, { price: undefined })).toContain("—");
  });
});
