import { expect, test } from "bun:test";
import { SourceMapConsumer } from "source-map-js";
import { compile } from "svelte/compiler";
import { type ModuleSource, planEdits } from "../core/stamping";
import { parseFile } from "./boundary";
import { applyEdits } from "./edits";
import { parseSvelte } from "./svelte";

for (const newline of ["\n", "\r\n"])
  test(`Svelte compiler native/snippet/list/conditional contract, positions, maps and idempotence ${JSON.stringify(newline)}`, () => {
    const code =
      `<script>let active = true; const items = [1,2]; const fake = '<aside>not markup</aside>';</script>
<!-- <nav>not markup</nav> -->
{#snippet content()}<strong>Hello</strong>{/snippet}
<main><Card>{#if active}<button>Ready</button>{/if}{#each items as item}<li>{item}</li>{/each}</Card>{@render content()}<svelte:element this={'div'} /><custom-card /><span data-frames-file="manual" /></main>
<style>main { color: red; }</style>`.replaceAll("\n", newline);
    const module: ModuleSource = {
      kind: "svelte",
      code,
      file: parseFile('src/quote"&{x}-🌿.svelte'),
    };
    const sites = parseSvelte(module).sites;
    const native = sites.filter((site) => site.native && !site.stamped);
    expect(native.length).toBe(5);
    expect(
      native.map((site) => code.slice(site.start + 1, site.insert)),
    ).toEqual(["strong", "main", "button", "li", "custom-card"]);
    const edits = planEdits(module, sites);
    for (let i = 0; i < native.length; i++) {
      const prefix = code.slice(0, native[i].start);
      expect(edits[i].text).toContain(
        `data-frames-line={${prefix.split("\n").length}} data-frames-column={${prefix.length - prefix.lastIndexOf("\n")}}`,
      );
      expect(edits[i].text).toContain(
        `data-frames-file={${JSON.stringify(module.file)}}`,
      );
    }
    const transformed = applyEdits(module, edits);
    expect(
      planEdits(
        { ...module, code: transformed.code },
        parseSvelte({ ...module, code: transformed.code }).sites,
      ),
    ).toEqual([]);
    // Compilation proves attributes remain valid Svelte even with braces/quotes in paths.
    expect(() =>
      compile(transformed.code, { filename: module.file, generate: "client" }),
    ).not.toThrow();
    const consumer = new SourceMapConsumer({
      version: String(transformed.map.version),
      names: transformed.map.names,
      sources: transformed.map.sources,
      mappings: transformed.map.mappings,
    });
    const originalPrefix = code.slice(0, code.indexOf("Ready"));
    const generatedPrefix = transformed.code.slice(
      0,
      transformed.code.indexOf("Ready"),
    );
    const location = consumer.originalPositionFor({
      line: generatedPrefix.split("\n").length,
      column: generatedPrefix.length - generatedPrefix.lastIndexOf("\n") - 1,
    });
    expect(location.line).toBe(originalPrefix.split("\n").length);
    expect(location.column).toBe(
      originalPrefix.length - originalPrefix.lastIndexOf("\n") - 1,
    );
  });
test("Svelte malformed source reports its file and never fabricates locations", () => {
  expect(() =>
    parseSvelte({
      kind: "svelte",
      code: "<main>",
      file: parseFile("src/Broken.svelte"),
    }),
  ).toThrow("src/Broken.svelte");
});
