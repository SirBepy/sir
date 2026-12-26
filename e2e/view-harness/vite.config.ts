import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from "vite";
import base from "../../vite.config";

// The view harness's dev server: the app's own config, minus watching the What's new pictures.
// changelog-assets.view.spec.ts writes those pictures under src/ mid-run; each write made vite stamp
// the modules that import them (`state.ts?t=<stamp>`) on every later page, so a spec or the harness
// that imported `/views/sessions/state.ts` got a second, empty copy instead of the app's.
export default defineConfig((env: ConfigEnv) =>
  mergeConfig(typeof base === "function" ? (base as (e: ConfigEnv) => UserConfig)(env) : base, {
    server: { watch: { ignored: ["**/src/changelog/img/**"] } },
  }),
);
