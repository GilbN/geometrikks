import path from "path"
import { defineConfig, lazyPlugins } from "vite-plus"
import react from "@vitejs/plugin-react"
import { tanstackRouter } from "@tanstack/router-plugin/vite"
// Keep litestar-vite-plugin in step with litestar-vite in pyproject.toml.
import litestar from "litestar-vite-plugin"
import tailwindcss from "@tailwindcss/vite"
import { VitePWA } from "vite-plugin-pwa"
import { themeHtml } from "./resources/lib/theme-html-plugin.ts"

export default defineConfig({
  fmt: {
    semi: false,
    ignorePatterns: [
      "resources/generated/**",
      "resources/static/host-icons/**",
      "resources/lib/host-icon-pairs.json",
      "scripts/host-icon-sources.json",
      "resources/routeTree.gen.ts",
      "site/**",
      ".vscode/**",
      "*.md",
      "*.toml",
      "*.yml",
      "*.yaml",
    ],
  },
  lint: {
    ignorePatterns: [
      "resources/generated/**",
      "resources/routeTree.gen.ts",
      "resources/components/ui/**",
      "site/**",
      ".github/**",
    ],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    overrides: [
      // Asserting on a mocked method, e.g. expect(body.append), never calls it.
      { files: ["**/*.test.ts"], rules: { "typescript/unbound-method": "off" } },
      // node:test runs top-level test() calls without awaiting them.
      { files: ["**/*.test.cjs"], rules: { "typescript/no-floating-promises": "off" } },
      {
        // These carry axios, the app's 401 redirect or its theme provider.
        files: ["extension/**"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              paths: [
                "axios",
                "@/lib/api",
                "@/lib/client",
                "@/lib/queries",
                "@/components/theme-provider",
                "@/components/ui/sonner",
                "@/components/abuseipdb/abuseipdb-badge",
              ].map((name) => ({ name, message: "Not available in the extension." })),
              patterns: [
                {
                  group: [
                    "@/lib/{api,client,queries}{.ts,.tsx,.js,.jsx,.mjs,/*}",
                    "@/components/{theme-provider,ui/sonner,abuseipdb/abuseipdb-badge}{.ts,.tsx,.js,.jsx,.mjs,/*}",
                    "**/resources/lib/{api,client,queries}{,.ts,.tsx,.js,.jsx,.mjs,/*}",
                    "**/resources/components/{theme-provider,ui/sonner,abuseipdb/abuseipdb-badge}{,.ts,.tsx,.js,.jsx,.mjs,/*}",
                  ],
                  message: "Not available in the extension.",
                },
              ],
            },
          ],
        },
      },
    ],
    options: { typeAware: true, typeCheck: true },
  },
  publicDir: "resources/static",
  build: {
    outDir: "public",
    emptyOutDir: true,
    // maplibre-gl alone is ~990 kB minified and already ships as its own
    // lazy chunk behind the map route; the default 500 kB limit only ever
    // flagged it.
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: {
        // A folder of their own lets the service worker skip precaching all
        // ~270 flags and fetch only the ones a page shows.
        assetFileNames: ({ originalFileNames }) =>
          originalFileNames.some((name) => name.includes("flag-icons/flags/"))
            ? "assets/flags/[name]-[hash][extname]"
            : "assets/[name]-[hash][extname]",
      },
    },
  },
  // No server block: Litestar is the single dev origin. litestar-vite runs
  // Vite as a sidecar on an ephemeral localhost port (written to the
  // .litestar.json bridge, which litestar-vite-plugin reads) and proxies
  // /static/* assets and the /static/vite-hmr websocket through :8000, so
  // manual /api and /ws proxies, CORS, and HMR host overrides are not needed.
  // Standalone `bun run dev` against :5173 is not a supported workflow.
  plugins: lazyPlugins(() => [
    themeHtml(),
    tailwindcss(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "./resources/routes",
      generatedRouteTree: "./resources/routeTree.gen.ts",
    }),
    react(),
    litestar({
      input: ["index.html", "resources/main.tsx", "resources/main.css"],
    }),
    VitePWA({
      // litestar-vite-plugin sets Vite's base to "/static/"; override so
      // /sw.js registers at root scope instead of "/static/".
      base: "/",
      registerType: "autoUpdate",
      // Registration happens in main.tsx.
      injectRegister: false,
      // Hand-written static manifest (resources/static/manifest.webmanifest);
      // a plugin-generated one would 404 in dev, where no build output exists.
      manifest: false,
      workbox: {
        // Precache the built static assets; never live data or the API schema.
        globPatterns: ["**/*.{js,css,svg,png,ico,woff2}"],
        globIgnores: ["assets/flags/**"],
        // The SW lives at /sw.js but the bundle is served under /static/.
        modifyURLPrefix: { "": "/static/" },
        // The Litestar shell at "/" is deliberately NOT precached: a precached
        // shell is frozen at install time, and one captured from a dev-mode
        // server would break production loads forever. NetworkFirst below keeps
        // it fresh, with the cached copy ("/" for all navigations) as offline
        // fallback.
        //
        // Load-bearing undefined: the plugin default is "index.html", and the
        // precache globPatterns exclude HTML, so the worker would throw on
        // the missing entry and never install.
        navigateFallback: undefined,
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) =>
              request.mode === "navigate" &&
              ![/^\/api\//, /^\/ws/, /^\/schema/, /^\/static\//, /^\/sw\.js/].some((denied) =>
                denied.test(url.pathname),
              ),
            handler: "NetworkFirst",
            options: {
              cacheName: "app-shell",
              networkTimeoutSeconds: 10,
              cacheableResponse: { statuses: [200] },
              plugins: [{ cacheKeyWillBeUsed: async () => "/" }],
            },
          },
          {
            // Hashed filenames, so a cached flag never goes stale.
            // A pasted icon URL can share this path and include a private query string.
            urlPattern: ({ request, url, sameOrigin }) =>
              sameOrigin &&
              request.destination === "image" &&
              url.pathname.startsWith("/static/assets/flags/"),
            handler: "CacheFirst",
            options: {
              cacheName: "country-flags",
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
        // autoUpdate turns these on only when the plugin injects the
        // registration, and injectRegister is false above. Without them a new
        // worker waits until every tab closes, which a wall dashboard never does.
        skipWaiting: true,
        clientsClaim: true,
        // Inline the runtime; a sibling workbox-*.js would 404 at the root.
        inlineWorkboxRuntime: true,
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ]),
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "resources"),
    },
  },
})
