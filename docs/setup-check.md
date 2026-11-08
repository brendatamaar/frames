# Five-minute Vite setup check

Prerequisites: Bun 1.3.14+, Node 22+, an existing Vite app with installed
dependencies, and installed dependencies in the Frames checkout. Package/network
downloads vary by connection and are outside the timed local setup budget.
Frames packages are still private workspace packages, not published npm releases.

1. In Frames, run `bun run compile` to build the plugin and standalone daemon.
2. Add `.frames/` to the app's `.gitignore`.
3. Import the local built plugin in the app's Vite config and put `frames()`
   before its framework plugin. For a reusable local dependency, use
   `bun add -d /absolute/path/to/frames/packages/vite-plugin`; alternatively
   import `/absolute/path/to/frames/packages/vite-plugin/dist/index.js` directly
   for a local trial. The plugin uses a default export.
4. Start the Vite dev server, then run
   `/absolute/path/to/frames/.frames/dist/bin/frames proxy http://127.0.0.1:5173`
   from the app directory. Use its actual Vite port.
5. Open the printed daemon URL with `/__frames/canvas/`, add `/`, and Inspect an
   element. Confirm source location or DOM fallback, then save a comment.

The inspector and plugin are dev-only. A remote daemon additionally needs the
token and transport setup described in the README. Source stamping is optional;
DOM inspection and annotation still work without it.

`bun run smoke:setup` reproduces the local setup against an existing React/Vite
fixture copied without Frames integration. It reuses installed app dependencies,
then times the Frames package build, standalone compile, config/ignore changes,
app/daemon startup, canvas/injection checks and source stamp verification. It
fails above 300 seconds and releases both servers. It writes raw results under
`.frames/dist/`; the reviewed local result is recorded in
[spike/m2-setup-results.json](../spike/m2-setup-results.json).

This is an automated fixture check, not evidence of two weeks of personal use or
of the M3 three-real-repository gate. Manual reading/typing and network installs
are not measured. The normal CI check job repeats this setup check on Ubuntu.
