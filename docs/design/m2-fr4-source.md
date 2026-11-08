# M2 FR-4 Element to source — Model Functional Effect design

Profile: service

Approved under standing M2 design approval. Extend the existing stamping model
with Svelte. Preserve exact-element-only lookup and the documented DOM fallback.

## State map

Reuse unconfigured, enabled { root }, disabled from the M1 stamping model.
Source module Kind expands from vue/jsx to vue/jsx/svelte. No extra lifecycle.

## Inputs

Existing Configured, TransformRequested and Parsed inputs; Parsed carries native
element sites extracted from the corresponding framework compiler AST.

## Transition table

| From         | Input              | Guard                  | To       | Commands    |
| ------------ | ------------------ | ---------------------- | -------- | ----------- |
| unconfigured | Configured         | dev serving            | enabled  | none        |
| unconfigured | Configured         | production/build       | disabled | none        |
| enabled      | TransformRequested | valid project source   | enabled  | ParseSource |
| enabled      | Parsed             | unstamped native sites | enabled  | ApplyEdits  |

Any other (state, input) pair: no change, no commands. Svelte components, dynamic
svelte:element targets and framework control tags do not receive guessed source
attributes; native descendants still receive their own locations.

## Invariants

Reuse generated devOnly, nativeOnly, originalPositions, preserveSource and
idempotentStamping properties. Add Svelte modules to the generator domain.
Script/style/comment strings must never become element sites. Existing marker
attributes suppress stamping for that element. Positions remain one-based and
root-relative; DOM fallback remains available for unstamped elements.

## Commands

| Command     | Cardinality              | Idempotent            | Produces                      |
| ----------- | ------------------------ | --------------------- | ----------------------------- |
| ParseSource | one per module transform | yes                   | Parsed / transform diagnostic |
| ApplyEdits  | one per parsed module    | yes for stamped input | transformed code + map        |

No new IO commands or resources. Pure edit plans stay in core; compiler adapters
and source-map generation stay in shell. No Effect runtime in the Vite plugin.

## Call graph

```ts
// Production
Vite dev transform → module boundary → stamping step → ParseSource
  → Vue/TypeScript/Svelte compiler shell adapter → validated native sites
  → stamping step → ApplyEdits → MagicString map → framework compiler
iframe click → existing inspector target reader → validated exact source or DOM fallback

// Tests
generated lifecycle and edit plans → step/run
real compiler contracts → native positions, component exclusions, maps, repeat transform
Node smoke → built plugin transforms on Node
Playwright → real framework dev server through proxy → inspector file:line readout
production browser contract → no stamps or inspector in built app
```

## Failures

| Node                      | Failure                                      | Class          | Handling                                                    |
| ------------------------- | -------------------------------------------- | -------------- | ----------------------------------------------------------- |
| module boundary           | query/dependency/outside root/SSR/non-target | domain outcome | skip; DOM fallback                                          |
| compiler                  | malformed Svelte/Vue/JSX                     | domain outcome | existing file-specific StampTransformError to Vite error    |
| source site boundary      | invalid offsets                              | die            | surface invalid compiler contract                           |
| inspector source boundary | missing/partial/malformed marker             | domain outcome | retain selector/HTML/styles/geometry without guessed source |

## Requirements

| Capability        | Live                                    | Test                  | Contract                                                                                 |
| ----------------- | --------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------- |
| Svelte parser     | installed svelte/compiler parse(modern) | real compiler         | native/snippet/list/conditional/component/script/style distinction, positions and errors |
| Vite transform    | existing plugin hooks                   | real Vite fixtures    | dev enabled, build/SSR disabled, updated stamps after HMR                                |
| source map editor | existing MagicString                    | existing map consumer | inserted attributes preserve original source positions                                   |

Declare the existing Svelte package as a direct Vite-plugin dependency after MIT
license verification. No new runtime family or protocol shape.

## Boundary

| Source         | Parser                           | Produces                            | Rejects                                  |
| -------------- | -------------------------------- | ----------------------------------- | ---------------------------------------- |
| Vite module ID | extended parseModule             | Svelte ModuleSource                 | outside root, node_modules, queries, SSR |
| source text    | Svelte compiler AST              | validated ElementSite[]             | malformed syntax                         |
| DOM attributes | existing inspector source reader | exact SourceContext or DOM fallback | invalid path/line/column                 |

Use compiler AST types and installed definitions rather than inferring Svelte
syntax from regular expressions. Preserve bounded HTML and runtime-free types.

## Files

- vite-plugin core/stamping.ts Kind and property generator domain.
- shell/boundary.ts, shell/svelte.ts and real compiler contract tests.
- index.ts parser dispatch; direct Svelte dependency and lockfile.
- example Svelte Vite configuration, Node smoke and browser stamping/readout tests.
- docs/source-mapping.md, README, dependencies, PLAN checkbox/log and task commit.

## Open questions

None. Dynamic/component-only targets intentionally use DOM fallback until a
native source stamp exists; never infer an ancestor's file/line.
