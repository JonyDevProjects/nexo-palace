# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.7.6] - 2026-12-25

### Added
- **Preserve `decisionsFile` References in `memory_trace` (4.10.1 — `src/extract-code.ts`, `src/trace.ts`, `src/ingest-docs.ts`):**
  - Exported `isDecisionPath()` from `src/ingest-docs.ts` and promoted `path-mention` edges originating from `decisionsFile` (e.g. `docs/decisions.md`) to `origin: "extracted"` (`confidence: 0.9`).
  - Added a top-2 fallback safeguard in `traceEntity()` for legacy databases with `inferred` decision references while continuing to filter out `CHANGELOG.md` and weak `path-mention` noise (`-32.4%` payload bytes vs `0.7.0`).
  - Added unit tests in `tests/unit/trace.test.ts`.
- **Per-Rule `Confidence:` Granularity for `taste.md` (4.10.2 — `src/taste-confidence.ts`, `src/ingest-docs.ts`, `src/query.ts`):**
  - Added `extractTasteRules()` (`TasteRule` interface) to parse individual list rules with hierarchical Markdown `headerPath` and per-rule `Confidence:` scores.
  - Emitted per-rule `taste` nodes (`taste:<path>:rule:<idx>`) and chunks during ingestion so high-confidence rules (`0.95`) rank strictly above tentative rules (`0.25`) within the same `taste.md` file, with stale-rule cleanup on re-ingest.
  - Added unit tests in `tests/unit/taste-confidence.test.ts` and `tests/unit/query.test.ts`.
- **CommandCode Harness Precedence & Taste Conflict Detection (4.10.3 — `src/agent-integration.ts`, `src/cli.ts`):**
  - Added `"commandcode"` to `HARNESS_IDS` and auto-detection in `detectHarnesses()`.
  - Implemented `init-agent --harness commandcode`: writes high-priority P4 Intent Routing rules (`Confidence: 0.99`) to `.commandcode/taste/nexo-palace-routing.md`, updates `AGENTS.md`, and populates `.commandcode/settings.json` with all 7 `mcp__nexo-palace__memory_*` permissions.
  - Added `detectCommandCodeTasteConflicts()` and `InitAgentReport.warnings` to detect and warn explicitly when `.commandcode/taste/*.md` contains contradictory rules (e.g. prioritizing CLI over MCP).
  - Added unit tests in `tests/unit/agent-integration.test.ts`.

### Fixed
- **MCP Numeric Parameter Coercion (`src/server.ts`):**
  - Switched `limit`, `depth`, and `maxHops` Zod schemas to `z.coerce.number()` to prevent `MCP error -32602` rejections when LLM harnesses (such as CommandCode / Qwen3.7-Flash) serialize numeric tool arguments as strings (`"2"`).
- **Document Chunk Embedding Pipeline (`src/ingest-docs.ts`):**
  - Ensured non-rule document chunks are pushed into the pending embedding queue during ingestion.

---

## [0.7.5] - 2026-12-25

### Added
- **Taste Confidence Parsing & Weighted Ranking (P1 — `src/taste-confidence.ts`, `src/ingest-docs.ts`, `src/query.ts`):**
  - Added `extractConfidences()` and `averageConfidence()` with global regex matching (`/gi` + `matchAll`) supporting decimal (`0.0–1.0`) and integer percentage (`1–99`) formats while rejecting malformed values.
  - Persisted average parsed confidence in `nodes.meta.confidence` when ingesting `taste` documents.
  - Added a subtle `confidence * 0.15` ranking boost for `taste` nodes in `search()` without disrupting exact lexical identifier matches.
  - Added unit test suite (`tests/unit/taste-confidence.test.ts`).
- **Relative Index Age & Pretty CLI Stats (P2 — `src/db.ts`, `src/server.ts`, `src/cli.ts`):**
  - Added `indexedAgoSeconds` to `indexStats()` and exported `formatRelativeAge()` (Spanish relative time formatting).
  - Propagated `indexedAgoSeconds` into the `memory_status` fallback payload.
  - Preserved valid JSON on `stdout` by default for `nxpl stats` (keeping compatibility with `scripts/ab-herdr.ts` and `src/benchmark-harness.ts`) and added `--pretty` / `--human` flags for a compact aligned summary view.
  - Added unit tests in `tests/unit/db.test.ts` and `tests/unit/mcp-server.test.ts`.
- **Query Deduplication & Selective Trace Capping (P3 — `src/query.ts`, `src/trace.ts`, `src/server.ts`):**
  - Deduplicated identical chunks in `search()` by normalized content before slicing to `limit`, preserving highest score and taste confidence boost.
  - Deduplicated entries per bucket in `traceEntity()`, kept all non-`path-mention` documents unconditionally, blocked transitive (`distance > 1`) and low-confidence inferred `path-mention` edges, and capped remaining `path-mention` docs (≤3 inferred, ≤7 extracted).
  - Clarified `memory_query` and `memory_trace` MCP tool schema descriptions and added unit tests (`tests/unit/query-dedup.test.ts`, `tests/unit/trace.test.ts`).
- **Benchmark-Driven Intent Routing Matrix (P4 — `src/instructions.ts`, `src/agent-integration.ts`):**
  - Added compact benchmark-driven intent-routing guidance and concrete call examples to both `buildServerInstructions()` and `buildAgentProtocolMarkdown()` (`## 0. Matriz de Intent Routing`).
  - Updated `tests/unit/server-instructions.test.ts` to verify routing guidance and parity.

---

## [0.7.0] - 2026-12-22

### Added
- **Typed Confidence Edges (T1 — `src/schema.sql`, `src/db.ts`, `src/extract-code.ts`, `src/ingest-docs.ts`, `src/episodes.ts`, `src/trace.ts`):**
  - Added `origin` column (`'extracted' | 'inferred'`, default `'extracted'`) to `edges` with an idempotent incremental migration in `applyMigrations()`.
  - Exported `EDGE_ORIGINS` and `EdgeOrigin` from `src/db.ts` and persisted `origin` in `upsertEdge()`.
  - Tagged explicit relationships (`import`, `@implements`, `contains`, `decision`) as `extracted` and heuristic documentation path mentions (`path-mention`) as `inferred` (`confidence: 0.7`).
  - Surfaced `confidence` and `origin` on entries returned by `traceEntity()` and hops returned by `findPath()`.
- **Git-Friendly Episodic Export & Import (T3 — `src/episodes.ts`, `src/map.ts`, `src/ingest-docs.ts`, `src/cli.ts`):**
  - Added `exportEpisodes()` and `importEpisodes()` using a deterministic JSONL schema (`nexo-palace.episode.v1`, sorted by `created_at ASC, id ASC`, defaulting to `docs/episodes.jsonl`).
  - Import is idempotent (skips existing episode IDs), reports `unresolvedFiles` when referenced files are not yet in `nodes`, rebuilds graph nodes/edges/chunks/vectors, and exposes `nxpl export [--out <file>] [--include-docs]` and `nxpl import [--in <file>] [--dry-run]`.
  - Added `reconcileEpisodeEdges()` invoked at the end of `runMap()` so `map` and `import` are commutative (reference edges are linked even when `import` runs before `map`).
  - Added `--include-docs` backfill support in `exportEpisodes()` to include historical `decision` nodes reconstructed from `docs/decisions.md` without duplicating rows in `episodes`.
  - Fixed `extractADRsFromContent()` in `src/ingest-docs.ts` to parse `**Hallazgo:**`, `**Workaround:**`, `**Convención:**`, and `* **Tipo:**` alongside `**Decisión:**`.
- **Gitflow & Zero-Collision Team Workflow (Section 4.6 & Capa 2 — `src/config.ts`, `src/ingest-docs.ts`, `src/agent-integration.ts`, `src/instructions.ts`, `src/server.ts`, `src/cli.ts`):**
  - Automatically classified `CONTRIBUTING.md`, `CONTRIBUTING.en.md`, and `CONTRIBUTING.es.md` as `taste` nodes in both `detectDecisionDirs()` and `ingestDocuments()`.
  - Added `detectGitflow()` and injected a `## 3. Gobernanza Gitflow` directive into generated multi-harness rules (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, `SKILL.md`) for repos using `develop` + `main`/`master`.
  - Added a `pre-commit` Gitflow guardrail block in `installGitHooks()` (warns by default; blocks with `exit 1` when `strict: true`).
  - Added a `post-merge` Git hook running `map --best-effort` and conditional `import` when `docs/episodes.jsonl` exists.
  - Added `ensureGitAttributes()` (invoked by `initAgentIntegration()`) and `.gitattributes` setting `docs/episodes.jsonl merge=union` for conflict-free parallel team merges.
  - Upgraded `nxpl sync-session` to auto-import `docs/episodes.jsonl` when present and report `episodesSync`.
  - Updated `buildServerInstructions()` and `src/server.ts` to emit an `AVISO GITFLOW` warning when the active branch is `main`, `master`, or `develop`.
  - Seeded canonical `docs/episodes.jsonl` via `nxpl export --include-docs` (`36` decisions, `0` duplicates).
- **Benchmark Skill Asset (`src/benchmark-harness.ts`):**
  - Added `buildBenchmarkSkillMarkdown()` and installed `.agents/plugins/nexo-palace/skills/nexo-palace-benchmark/SKILL.md` from `installBenchmarks()`.

---

## [0.6.0] - 2026-12-21

### Added
- **Generic Project-Agnostic Benchmark Harness (`src/benchmark-harness.ts`, `src/cli.ts`, `src/installer.ts`):**
  - Added `nxpl bench [--mode quick|full] [--root <dir>] [--out <dir>] [--cases CSV] [--concurrency N] [--fail-under-coverage N]` CLI subcommand, npm scripts (`bench:harness*`), and optional `setup` integration (`installBenchmarks`).
  - Extended `ProjectManifest` with `isMonorepo`, `workspaceCount`, and `detectedLanguages` across 9 languages (`typescript`, `javascript`, `python`, `rust`, `go`, `java`, `kotlin`, `csharp`, `php`), including hybrid subprojects (e.g., `packages/*/src-tauri/Cargo.toml`) and root-level entry point detection (`main.go`, `manage.py`, `Program.cs`, `artisan`).
  - Added `selectBestSourceFile()`, `getConnectedCodePairs()` (read-only SQLite graph strategy hierarchy), `loadBenchConfig()` (`"bench"` section in `nexo-palace.config.json`), adaptive language queries, `coveragePct`, node-type breakdown, configurable thresholds, per-case timestamps, `skips` tracking, and ASCII latency bars in `report.md`.
- **Herdr Full Benchmark Mode (`src/herdr-runner.ts`, `src/benchmark-harness.ts`):**
  - Extracted reusable Herdr runner (`isHerdrAvailable`, `estimateTokens`, `parseMeasuredTokens`, `createIsolatedEnv` with `git worktree`/`clone`, `runHerdrPrompt` with guaranteed `pane close` cleanup).
  - Added `buildFullBenchCases()` (`f1-architecture-query`, `f2-trace-entry`, `f3-path-explain`) and `runFullBench()` with `--dry-run`, `--strict`, `--kind`, `--model`, `--effort`, `--keep-worktrees`, and automatic fallback to `quick` mode when Herdr is unavailable.
- **Rust and Go Tree-Sitter Extractors (`src/extractors/rust-extractor.ts`, `src/extractors/go-extractor.ts`):**
  - Added `RustExtractor` (`.rs`, via `tree-sitter-rust@0.24.0`) extracting functions, structs, enums, traits, `impl` methods, `const`, `type`, doc comments, requirement IDs, and internal `mod`/`use` dependencies.
  - Added `GoExtractor` (`.go`, via `tree-sitter-go@0.25.0`) extracting functions, receiver methods, structs, interfaces, type aliases, docs, requirement IDs, and `go.mod`-relative imports.
  - Registered both in `ExtractorRegistry`, added `.rs`/`.go` and `addons`/`crates`/`cmd`/`pkg`/`internal` to `src/config.ts`, and updated `isTestPath()`/`findCodePaths()` in `src/extract-code.ts`.
- **Benchmarks Documentation & Scripts:**
  - Added `docs/benchmarks/AB-herdr-protocol-and-results.md`, `docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md`, `docs/benchmarks/BENCHMARK-FINDINGS-V0.6.0-ITERATION.md`, `scripts/ab-herdr.ts`, and `scripts/rerun-s3-efficiency.ts`.

### Fixed
- **Graph Path BFS & Stop Hook (`src/trace.ts`, `src/agent-integration.ts`):**
  - Hardened `findPath` BFS against combinatorial explosion in dense cyclic graphs while preserving edge-relation priority.
  - Fixed `buildClaudeStopHookScript()` template interpolation (`safeCli` and dirty porcelain line trimming).
- **Benchmark Harness Accuracy:**
  - Prevented TypeScript/JavaScript false positives when `tsconfig.json` is present without real `.ts`/`.tsx` files.
  - Fixed `b3-trace-entry` ground-truth ceiling (`gtHits <= gtTotal`), `b5-impact-src-file` field mapping (`dependencies`/`dependents`/`tests`/`requirements`/`documents`/`decisions`), CLI `--flag value` parsing, and `skips` separation from `passes`/`fails`.
  - Updated `src/cli.ts` `stats` to include staleness warnings and ignored `.ab-runs/` in `.gitignore`.

---

## [0.5.0] - 2026-12-14

### Added
- **MCP Protocol Metadata & Single Source of Truth (P7 — Issue #7):**
  - Added `src/version.ts` (`readPackageVersion`, `PACKAGE_VERSION`) resolving the package version dynamically from `package.json` relative to the module path (both `src/` and `dist/`), eliminating hardcoded version literals across `src/server.ts` and `src/agent-integration.ts`.
  - Added unified MCP tool catalog (`src/tool-catalog.ts`) and pure `buildServerInstructions()` generator (`src/instructions.ts`) so `initialize.instructions` and `buildAgentProtocolMarkdown()` stay synchronized with the exact enabled tool surface (including `PALACE_TOOLS=phase1` filtering and CLI fallback instructions).
  - Added `--version` / `-v` global CLI flag in `src/cli.ts` (documented in `--help` and taking priority over other flags).
  - Added parity unit tests in `tests/unit/server-instructions.test.ts` and handshake assertions (`serverInfo.version` and `instructions` tool coverage) in `src/test-mcp.ts`.
- **Multi-Harness Convention (`taste`) Auto-Discovery (`src/config.ts`, `src/ingest-docs.ts`):**
  - Extended automatic `tasteDirs` discovery to recognize `.cursor/rules/*.mdc`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, and `.github/copilot-instructions.md` alongside `.commandcode/taste` and ADR directories.
  - Updated `ingestDocuments()` to index `.mdc` and `.cursorrules` files and properly tag single-file `tasteDirs` entries with node type `taste`.
- **Expanded Core Unit Test Suite (P2):**
  - Added unit test suites in `tests/unit/extract-code.test.ts`, `tests/unit/ingest-docs.test.ts`, `tests/unit/drift.test.ts`, and multi-harness discovery coverage in `tests/unit/config.test.ts`.

### Fixed
- **MCP `serverInfo.version` & `instructions` Drift:** `initialize` now reports the live `package.json` version and documents all 9 registered tools (`memory_query`, `memory_status`, `memory_trace`, `memory_path`, `memory_record_decision`, `memory_delete`, `memory_prune`, `memory_map`, `memory_drift`), including usage criteria for `memory_path` vs `memory_trace` and explicit confirmation guidance for destructive tools.

---

## [0.4.0] - 2026-12-13

### Added
- **Episodic Memory Deletion & Pruning (Issue #4 — `src/episodes.ts`, `src/server.ts`, `src/cli.ts`):**
  - Implemented `deleteMemories` and `pruneMemories` in `src/episodes.ts` (reusing `deleteNode` in `src/db.ts` and synchronizing removal of matching blocks in `decisionsFile`).
  - Exposed **`memory_delete`** and **`memory_prune`** MCP tools in `src/server.ts` (with `dryRun` preview support) and `delete` / `prune` CLI subcommands in `src/cli.ts`.
  - Added unit and MCP smoke test coverage in `tests/unit/episodes.test.ts` and `src/test-mcp.ts`.
- **Token Efficiency & Query Quality Enhancements (`src/query.ts`, `src/db.ts`, `src/trace.ts`, `src/server.ts`, `src/cli.ts`):**
  - Added `scope: "decision"`, `sort: "recent" | "relevance"`, and `includeContent: false` (`--no-content`, `--sort recent` in CLI) to `memory_query` for compact, low-token listings.
  - Enriched `indexStats` / `memory_status` with `package.json` version, Git state, requirement counts by status, and the 3 most recent decisions.
  - Added intent-based decision matrix and CLI fallback cheat sheet to `src/agent-integration.ts`, `AGENTS.md`, and `session-start.cjs`.
- **CI Workflow & MCP Smoke Tests (P1 — `.github/workflows/ci.yml`):**
  - Added MCP smoke tests (`npm test`) alongside `npm run typecheck`, `npm run test:unit`, and `npm pack --dry-run` in GitHub Actions CI.
- **Technical Specification P7 (`docs/specs/P7-mcp-protocol-metadata.md`):**
  - Published formal technical specification for MCP protocol metadata hygiene (Issue #7) and linked it from `docs/roadmap-next-steps.md`.

### Changed
- **Default Trace Depth & Noise Reduction (`src/trace.ts`, `src/server.ts`):** Adjusted `memory_trace` to `depth: 1` by default and scoped `path-mention` edges in documents to reduce irrelevant graph expansion.

### Fixed
- **Local `nxpl` Resolution in `devDependencies` (Issue #5 — `src/agent-integration.ts`, `src/installer.ts`):** Resolved `nxpl` via `npx --no-install` and local `node_modules/.bin` fallback so generated hooks, rules, and scripts work reliably without global installation.
- **Decision Deduplication & Monotonic Timestamps (`src/ingest-docs.ts`, `src/episodes.ts`):** Extracted original episode IDs in `parseAsDecisions` to clean up duplicate `decision` nodes with deterministic timestamps, and added a monotonic guard in `recordDecision` to prevent same-millisecond ID collisions.

---

## [0.3.0] - 2026-12-04

### Added
- **Shell / Bash Code Extractor (P6 / Issue #1 — `src/extractors/bash-extractor.ts`):**
  - Integrated `tree-sitter-bash` and implemented `BashExtractor` supporting `.sh`, `.bash`, and `.zsh` scripts in `DEFAULT_CONFIG.codeExtensions` and `createDefaultRegistry()`.
  - Added extraction of shell functions, exported variables, `source`/`.` dependencies, and `@implements` requirement annotations.
  - Added technical specification (`docs/specs/P6-bash-extractor.md`) and unit/polyglot tests (`tests/unit/bash-extractor.test.ts`, `tests/unit/polyglot-extractors.test.ts`).
- **Documentation & Roadmap Updates (`README.md`, `README.en.md`, `docs/roadmap-next-steps.md`):**
  - Documented installation modes, polyglot extractors, monorepo auto-discovery, and `memory_path` in both Spanish and English READMEs.
  - Added roadmap sections 4.7 and 4.8 covering prompt smells and harness token efficiency.

### Fixed
- **MCP Zombie Stdio Lifecycle (Issue #3 — `src/server.ts`, `src/test-mcp.ts`):** Handled `stdin` EOF and process termination signals cleanly so `nexo-palace serve` exits with code `0` instead of leaving zombie processes behind.
- **Deferred SQLite Initialization Until MCP `roots/list` Handshake (`src/server.ts`, `src/config.ts`):**
  - Deferred `openDb()` and embedding provider initialization until the first tool call after `roots/list` resolves the active workspace.
  - Added `isSystemRoot` and `isUnsafeWorkspaceRoot` guards in `src/config.ts` to prevent scanning or writing to `/` or unsafe system directories, returning controlled warnings/errors when launched from `cwd='/'`.
  - Added unit and stdio MCP integration tests in `tests/unit/config.test.ts`, `tests/unit/mcp-server.test.ts`, and `src/test-mcp.ts`.

---

## [0.2.0] - 2026-11-16

### Added
- **Polyglot Code Extraction & Modular Registry (`src/extractors/`):**
  - Introduced `ExtractorRegistry` and `LanguageExtractor` contract, completely decoupling AST processing from `ts-morph` and the core pipeline.
  - Added **`PythonExtractor`** powered by `tree-sitter` and `tree-sitter-python` for extracting Python functions, classes, methods, docstrings, `@implements` directives and intra-package import graphs.
  - Added **`HtmlExtractor`** for Angular templates and web components (`.html`, `.htm`), extracting custom tags (`<app-*>`, `<p-*>`), template references (`#form`), requirements and companion `.ts`/stylesheet links.
  - Added **`CssExtractor`** for stylesheets (`.css`, `.scss`, `.sass`, `.less`), extracting class selectors, mixins (`@mixin`), `@keyframes`, `@use`/`@import` rules and companion `.ts` component links.
  - Added **`SqlExtractor`** for relational schemas and migrations (`.sql`), extracting `CREATE TABLE`, `CREATE VIEW`, `CREATE FUNCTION/PROCEDURE`, `CREATE INDEX`, foreign key references and requirements.
  - Enhanced **`TsExtractor`** to support `.mjs`, `.cjs`, `.mts`, `.cts` and automatic resolution of Angular `@Component` metadata (`templateUrl` and `styleUrls`/`styleUrl`) into the `depends_on` dependency graph.
- **Deep Hierarchical Monorepo Autodiscovery (`src/config.ts`):**
  - Enhanced `detectCodeDirs` with 2-level traversal for monorepos (`apps/*/src`, `packages/*/src`, `modules/*/src`, `tools`, `shared`, `utils`, `db`) discovering complex project structures without manual configuration.
  - Expanded `codeExtensions` defaults to include `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.py`, `.html`, `.css`, `.scss`, `.less`, `.sql`.
  - Added `.angular`, `.nx`, and `.tmp-harvest` to default `ignoreDirs`.
- **Shortest Path Tool & Query in Knowledge Graph (T2 - `src/trace.ts`, `src/server.ts`, `src/cli.ts`):**
  - Implemented `findPath` using breadth-first search (BFS) with cycle detection via SQLite recursive common table expressions (`WITH RECURSIVE`).
  - Added **`memory_path`** tool to MCP tool surface (`from`, `to`, `maxHops`).
  - Added `nexo-palace path <from> <to>` CLI command.
- **Self-Hosting Workspace Plugin Resilience (`src/installer.ts`, `src/config.ts`):**
  - Differentiated development repo from consumer npm packages (`isSelfHostingRepo`) to prevent npx collision in local workspaces.
  - Fixed `agy mcp add` flag syntax with `--` argument separator.
  - Added `findFallbackProjectRoot` resolving upward project root markers.

---

## [0.1.4] - 2026-11-16

### Added
- **MCP Roots Dynamic Workspace Support (`src/server.ts`):**
  - Implemented dynamic workspace binding via MCP Roots (`server.server.listRoots()`) on initialization.
  - Added reactive subscription to `RootsListChangedNotificationSchema` to rebind project root in hot-reload scenarios without restarting the MCP server.
  - Added `pickWorkspaceRoot` prioritizing directories with existing `nexo-palace.config.json` or `.nexo-palace/`.
- **Full MCP Operational Lifecycle Surface (`src/server.ts`):**
  - Added **`memory_map`** tool allowing AI agents to trigger non-destructive reindexing after code edits directly through MCP.
  - Added **`memory_drift`** tool enabling architectural drift checks across changed files.
  - Expanded default MCP tool surface to 6 tools (`memory_query`, `memory_status`, `memory_trace`, `memory_record_decision`, `memory_map`, `memory_drift`), while preserving `PALACE_TOOLS=phase1` constraint mode.
  - Enriched `memory_status` payload with `projectName`, `projectRoot`, `configFile`, `dbPath`, and configuration health warnings.
- **Agent Integration & Multi-Harness Bootstrapper (`src/agent-integration.ts`, `src/cli.ts`):**
  - Added `init-agent` (alias `init-rules`) CLI command with automated harness detection (`antigravity`, `cursor`, `claude`, `copilot`).
  - Added idempotent rule generator supporting non-destructive managed blocks in `AGENTS.md`, `CLAUDE.md`, and `.github/copilot-instructions.md`.
  - Added `.cursor/rules/nexo-palace.mdc` generator with `alwaysApply: true`.
  - Added Antigravity workspace plugin generator (`.agents/plugins/nexo-palace/`) bundled with manifest, tools, rules, skills, and cross-platform `SessionStart` hook (`hooks/session-start.cjs`) to mitigate lazy-loading friction.
  - Added safe Git hook generator supporting `.husky/` and `.git/hooks/` with `map --best-effort` on `post-commit` and `drift --dry-run` / `drift --strict` on `pre-push`.
  - Added automatic injection of `palace:map`, `palace:drift`, and `palace:stats` scripts to `package.json`.
- **Unified Mapping & Best-Effort Mode (`src/map.ts`):**
  - Extracted unified mapping logic with `--best-effort` support to prevent accidental vector table destruction when remote/local embedding providers are temporarily unavailable.
- **Architecture & DX Findings Document:**
  - Published comprehensive findings and root-cause analysis report in [docs/mcp-agent-adoption-findings.md](docs/mcp-agent-adoption-findings.md).

### Fixed
- **CLI Serve Stdio Lifecycle Termination (`src/cli.ts`):**
  - Resolved premature exit bug where `cli.ts serve` terminated with code 0 immediately after server instantiation. Process now properly blocks on `stdin` and `server.server.onclose`.
- **Legacy Antigravity Config Hardcoded Root Sanitization (`src/installer.ts`):**
  - Added automatic detection and sanitization of static `NEXO_PALACE_ROOT` entries in legacy `~/.gemini/antigravity/mcp_config.json`.
- **Drift Detection Dry-Run Mutability (`src/drift.ts`):**
  - Ensured `drift` with `mark: false` / `dryRun: true` does not mutate `drift_events` table in SQLite.

---

## [0.1.3] - 2026-11-15

### Fixed
- **NPM Distribution & Node.js Type Stripping Limitation:**
  - Resolved `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING` caused by Node.js prohibiting `--experimental-strip-types` on files under `node_modules`.
  - Added dedicated TypeScript compilation (`tsconfig.build.json`) outputting pure JavaScript ESM to `dist/` with full `.d.ts` declaration files.
  - Added cross-platform asset copying (`scripts/copy-assets.js`) to bundle `src/schema.sql` into `dist/schema.sql`.
  - Updated launcher `bin/nexo-palace.js` to prioritize compiled `dist/cli.js` when running from NPM/npx, with seamless fallback to `src/cli.ts` in local development environments.
  - Updated `postinstall` script to safely execute compiled `dist/installer.js` when available.

### Changed
- **NPM Package Bundle:** Added `dist/` to `files` in `package.json` and introduced `build`, `prepare`, and `prepublishOnly` lifecycle hooks.
- **Workspace Plugin MCP Config:** Updated `.agents/plugins/nexo-palace/mcp_config.json` to directly invoke local development server via Node in the authoring repository.

---

## [0.1.2] - 2026-11-15

### Added
- **Automatic MCP Client Discovery & Configuration (`src/installer.ts`):**
  - Interactive setup prompt offering zero-config auto-registration for installed AI clients.
  - Automatic detection and atomic configuration for **Claude Desktop** (cross-platform config paths), **Cursor** (global `~/.cursor/mcp.json` and project-level `.cursor/mcp.json`), **Google Antigravity** (`agy mcp add` CLI integration and plugin sync), and **VS Code** (`.vscode/mcp.json`).
  - Standardized universal server command `npx -y @ijonydev/nexo-palace serve` and `nxpl serve` eliminating broken absolute or relative local development file paths.
- **Interactive Visual Architecture Suite ([docs/architecture/](docs/architecture/)):**
  - Comprehensive architectural documentation compiled into standalone interactive HTML diagrams with [Archify](https://github.com/tt-a1i/archify):
    - Global system architecture (`nexo-palace-architecture.html`).
    - Decoupled hybrid search and lexical fallback workflow (`hybrid-search-fallback.html`).
    - SQLite memory relational and virtual table ERD (`memory-database.html`).
    - Central architecture guide ([docs/architecture/README.md](docs/architecture/README.md)) with embedded Mermaid diagrams.
- **CI/CD Pipeline (`.github/workflows/ci.yml`):** Automated checks for `main` and `develop` running TypeScript typecheck (`tsc --noEmit`), Vitest suite (`vitest run`), and NPM packaging validation (`npm pack --dry-run`) on Node.js 22.
- **Unit Test Coverage Expansion:**
  - `tests/unit/installer.test.ts`: Added 7 new unit tests for atomic MCP configuration injection and client discovery.
  - `tests/unit/query.test.ts`: Added tests for Reciprocal Rank Fusion (RRF), BM25 lexical mode, mock vector search, and path/scope filters.
  - `tests/unit/trace.test.ts`: Added tests for graph traversal, entity resolution by file/symbol, candidate detection, and relationship hops (`tests`, `requirements`, `imports`).
  - Test suite expanded to 45 unit tests (100% passing).
- **Internationalization (i18n):**
  - Added full English documentation in `README.en.md`.
  - Added bilingual language switcher (`[English](README.en.md) | [Español](README.md)`) to both README files.
- **Community & Collaboration (`CONTRIBUTING.md`):** Complete guide covering Gitflow development workflow, Conventional Commits, code standards, and local verification commands.
- **Gitflow Architecture:** Established protected `main` and active integration `develop` branches with automated worktree orchestration via Herdr.

### Changed
- **Workspace Plugin MCP Config:** Updated `.agents/plugins/nexo-palace/mcp_config.json` to use standard `npx -y @ijonydev/nexo-palace serve` instead of local development paths.
- **Documentation:** Updated `README.md` and `README.en.md` with explicit MCP client configuration examples for Claude Desktop, Cursor, VS Code, and Google Antigravity.

---

## [0.1.1] - 2026-11-14

### Added
- **Interactive Terminal UI (TUI):**
  - Native keyboard-navigable menu (`↑`/`↓` or `j`/`k`, `Enter`/`Space`) in `src/tui.ts` using zero external dependencies.
  - Real-time status detection for local embedding services (Ollama, LiteRT).
  - Visual animated progress bar (`ProgressBar`) providing real-time feedback during document ingestion and AST code extraction.
  - Interactive post-installation prompt to map the project immediately.
- **Bilingual Requirement Normalization:**
  - Automatic cross-normalization between Spanish and English agile/IEEE conventions (`FR` ↔ `RF`, `NFR` ↔ `RNF`, `HU`/`STORY` ↔ `US`, `UC` ↔ `CU`, `EPIC` ↔ `EPC`, `AC` ↔ `CA`, `TC` ↔ `CP`).
- **Project Auto-Discovery:**
  - Automatic detection of standard source directories (`src`, `lib`, `app`, `components`, `tests`) in root and first-level subdirectories (e.g. `viz-app/src`, monorepos).
  - Auto-discovery of root-level Markdown documentation without manual configuration.
- **CLI Alias:** Added short binary alias `nxpl` alongside `nexo-palace`.

### Changed
- **CLI Concept & Naming:** Rebranded identity around *The Dream Architect* (*El Arquitecto del Sueño*), establishing `map` as the primary command (keeping `index` as a backward-compatible alias).
- **Documentation:** Updated README with detailed usage examples, installation requirements, and sample agent prompts.

### Security
- **POSIX File Permissions:** Hardened local database and configuration security with `0700` for `.nexo-palace/` directory and `0600` for `memory.sqlite3` and `.env`.
- **Atomic File Operations:** Implemented `writeJsonFileSecure` with `.tmp` writing, `.bak` backup generation, and atomic replacement to prevent file corruption.
- **Strict JSON Parsing:** Enforced strict JSON validation in configuration loaders to avoid silent state wiping.
- **Credential Protection:** Moved Google Gemini API key passing from URL query parameters to the standard `x-goog-api-key` HTTP header to prevent exposure in proxy/network logs.

---

## [0.1.0] - 2026-11-13

### Added
- **Initial Release:** First public release under `@ijonydev/nexo-palace`.
- **Hybrid Retrieval Engine:** Combines FTS5/BM25 full-text lexical search, exact identifier matching, and vector similarity search via `sqlite-vec` merged through Reciprocal Rank Fusion (RRF).
- **Traceability Knowledge Graph:** Bidirectional graph linking requirements, user stories, architecture docs, source code AST, unit tests, and design decisions.
- **Model Context Protocol (MCP) Server:** Exposes memory tools for AI agents (`memory_query`, `memory_trace`, `memory_status`, `memory_record_decision`).
- **Interactive Zero-Config Installer:** CLI setup wizard supporting Gemini Embeddings (`text-embedding-004`, `gemini-embedding-exp-03-07`), LiteRT local models, and Ollama.
- **Code Drift Detection:** Identifies unindexed files, broken links, and orphans between requirements and implementation.
