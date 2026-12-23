<!-- Reviewed excerpts from https://vercel.com/docs/ai-gateway/getting-started/image.md, 2026-12-23. -->

```typescript title="index.mts"
import { generateImage } from "ai";
import { writeFile } from "node:fs/promises";

const { images } = await generateImage({
  model: "openai/gpt-image-2",
  prompt: "A turquoise hummingbird resting on a dew-covered branch at sunrise.",
});

await writeFile("output.png", images[0].uint8Array);
console.log("Saved output.png");
```

Compare [image-only and multimodal models](/docs/ai-gateway/modalities/image-generation) before choosing another [image generation model](/ai-gateway/models?type=image).
