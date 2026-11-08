# Dependency licenses

M0 direct dependencies, read from installed package metadata. All listed licenses are MIT-compatible.

| Package                      | Version      | License           |
| ---------------------------- | ------------ | ----------------- |
| @biomejs/biome               | 2.6.4        | MIT OR Apache-2.0 |
| @radix-ui/react-slot         | 1.5.0        | MIT               |
| @sveltejs/vite-plugin-svelte | 7.3.1        | MIT               |
| @types/bun                   | 1.4.4        | MIT               |
| @types/node                  | 26.6.6       | MIT               |
| @types/react                 | 19.3.0       | MIT               |
| @types/react-dom             | 19.3.0       | MIT               |
| @vitejs/plugin-react         | 6.1.2        | MIT               |
| @vitejs/plugin-vue           | 6.0.10       | MIT               |
| effect                       | 4.0.0-rc.118 | MIT               |
| react                        | 19.3.1       | MIT               |
| react-dom                    | 19.3.1       | MIT               |
| svelte                       | 5.57.3       | MIT               |
| svelte-check                 | 4.7.7        | MIT               |
| typescript                   | 5.9.3        | Apache-2.0        |
| vite                         | 8.3.5        | MIT               |
| vue                          | 3.5.44       | MIT               |
| vue-tsc                      | 3.3.14       | MIT               |

S3 direct Vite-plugin dependencies (all already present transitively), verified
from installed metadata before declaration:

| Package           | Version | License      | Use                    |
| ----------------- | ------- | ------------ | ---------------------- |
| @vue/compiler-dom | 3.5.44  | MIT          | Vue template parser    |
| @vue/compiler-sfc | 3.5.44  | MIT          | Vue SFC parser         |
| magic-string      | 0.30.21 | MIT          | Source edits/maps      |
| typescript        | 5.9.3   | Apache-2.0   | JSX/TSX parser         |
| source-map-js     | 1.2.2   | BSD-3-Clause | Test-only map consumer |

S6 comparison-only dev dependencies: modern-screenshot 4.7.0 and @zumer/snapdom
3.7.0, both MIT. Registry and installed metadata checked before use; neither
declares runtime dependencies or enters the initial inspector bundle.

M2 FR-2 canvas dependencies, checked against registry and installed metadata
before use: zustand 5.1.0, @use-gesture/react 10.3.1 (and @use-gesture/core),
tailwindcss 4.3.5 and @tailwindcss/vite 4.3.5. All use MIT licenses. Tailwind's
native build tools are build-time dependencies only; no Effect runtime is added
to the canvas.

M2 FR-4 declares svelte 5.57.3 directly in the Vite plugin for its compiler API.
The installed package license is MIT; the exact version already served the
Svelte fixture. No Effect dependency is introduced in the plugin.

M2 FR-5 directly declares @zumer/snapdom 3.7.0 (MIT) in the inspector for a
separately bundled lazy asset, and playwright-core 1.64.1 (Apache-2.0) in the
daemon for scoped native fallback capture. Installed metadata verified both
licenses; both exact versions were already in the lockfile. No browser download
occurs at runtime; FRAMES_BROWSER points to an installed Chromium executable.

M2 FR-7 adds @modelcontextprotocol/sdk 1.32.2 (MIT) to the daemon. The installed
92-package runtime dependency graph was inspected before use: 82 MIT, 7 ISC,
2 BSD-3-Clause and 1 BSD-2-Clause packages, with no unresolved license fields.
The SDK stays at shell transport boundaries; Effect Schema defines tool inputs.
