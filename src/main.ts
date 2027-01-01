import { createVaporApp } from "vue";
import App from "./App.vue";
import { WEBSITE_CORE_CHUNK_MAX_BYTES } from "./catalog/website-core.ts";
import { fetchWebsiteBytes } from "./catalog/website-pages.ts";
import { loadWebsiteCatalog } from "./catalog/website-runtime.ts";
import { prepareOverlayScrollbars } from "./composables/useOverlayScrollbars.ts";
import "./tokens.css";
import "./style.css";

try {
  const [catalog] = await Promise.all([
    loadWebsiteCatalog((path) =>
      fetchWebsiteBytes(
        path,
        WEBSITE_CORE_CHUNK_MAX_BYTES,
        path === "/ui/catalog/index.json" ? { cache: "no-cache" } : undefined,
      ),
    ),
    prepareOverlayScrollbars(),
    import("./icons/sprite.ts").then(({ installIconSprite }) => installIconSprite()),
  ]);
  createVaporApp(App, { catalog }).mount("#app");
} catch (error) {
  console.error(error);
  const root = document.querySelector("#app");
  if (root !== null) {
    root.className = "fallback";
    root.textContent = "Catalog unavailable.";
  }
}
