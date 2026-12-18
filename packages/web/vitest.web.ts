import { defineConfig } from "vitest/config";

/**
 * `@lemma/web/vitest`: the config a web plugin's package tests with (its `vitest.config.ts` default-exports it), so its
 * tests resolve the workspace's sources and the browser builds, as the page does. A test that draws starts with
 * `// @vitest-environment happy-dom`.
 */
export default defineConfig({
  resolve: { conditions: ["lemma-source", "browser", "development"] },
  ssr: { resolve: { conditions: ["lemma-source", "browser", "development"], externalConditions: ["browser"] } },
  test: { environment: "node", include: ["tests/**/*.test.ts"] },
});
