import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 60000,
    hookTimeout: 60000,
    include: [
      "src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts",
      "src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts",
      "src/lib/chat-history/ordinary-client-chain.ed079.integration.ts",
    ],
  },
});
