import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false, // the tests use a pretend model
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: { bindings: { SALT: "test", MODEL_URL: "https://model.test/chat", MODEL_NAME: "test" } },
    }),
  ],
});
