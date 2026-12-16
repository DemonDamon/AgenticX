import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const config = JSON.parse(readFileSync(new URL("./tsconfig.base.json", import.meta.url), "utf8"));
const aliasEntries = Object.entries(config.compilerOptions.paths as Record<string, string[]>)
  .filter(([key]) => !key.includes("*"))
  .map(([find, paths]) => ({
    find,
    replacement: fileURLToPath(new URL(paths[0]!, import.meta.url)),
  }));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@agenticx/auth/src/services/oidc-error-codes",
        replacement: fileURLToPath(
          new URL("./packages/auth/src/services/oidc-error-codes.ts", import.meta.url),
        ),
      },
      ...aliasEntries,
    ],
  },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "jsdom",
    environmentOptions: { jsdom: { pretendToBeVisual: true } },
    include: [
      "features/chat/src/utils/fold-segment-layout.test.ts",
      "features/chat/src/hooks/useUsableViewport.test.ts",
      "features/chat/src/components/molecules/AttachmentContentPanel.mobile.test.tsx",
      "features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx",
      "features/chat/src/components/molecules/deep-research-files-panel-resize.test.ts",
      "apps/web-portal/src/components/WorkspaceShell.modes.test.tsx",
      "features/chat/src/utils/scroll-near-bottom.test.ts",
      "apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx",
    ],
  },
});
