# Hallazgos y Validación Multi-Proyecto — Benchmark Harness v0.6.0

> **Fecha:** 2026-12-21  
> **Versión:** `src/benchmark-harness.ts` v0.6.0 (`BENCH_SCHEMA_VERSION = "0.6.0"`)  
> **Referencia previa:** [`docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md`](./BENCHMARK-FINDINGS-V0.5.0.md)

---

## 1. Cambios Implementados

### Fase 1 — Robustez de Detección y Selección
- **`ProjectManifest` extendido** (retrocompatible): añadidos `isMonorepo: boolean`, `workspaceCount?: number` y `detectedLanguages: Language[]`.
- **Detección de monorepos/workspaces**: `pnpm-workspace.yaml`, `lerna.json`, `nx.json`, `turbo.json`, `package.json#workspaces`, `package-lock.json` (múltiples paquetes de workspace) y `Cargo.toml` con `[workspace]`.
- **Detección multilenguaje y de 9 lenguajes**: `typescript`, `javascript`, `python`, `rust`, `go`, `java`, `kotlin`, `csharp`, `php` (+ `other`), incluyendo subproyectos en `packages/`, `apps/`, `modules/`, `crates/`, `services/` (p. ej. `src-tauri/Cargo.toml`).
- **Prevención de falsos positivos TS/JS**: si existe `tsconfig.json` pero no hay archivos `.ts/.tsx/.mts/.cts` reales y sí hay `.js/.jsx/.mjs/.cjs`, se clasifica como `javascript`.
- **Detección sin manifiesto raíz**: cuando un repo carece de `pyproject.toml`/`setup.py`/`requirements.txt` (p. ej. repos Odoo como `TSI_Project_G1`), se infiere el lenguaje contando archivos fuente reales en directorios no ignorados (`addons`, `src`, `lib`, etc.).
- **Recorrido seguro (`walkFiles`)**: ignora `node_modules`, `target`, `.git`, `dist`, `build`, `__pycache__`, `.turbo`, etc., con límites deterministas de profundidad y cantidad.
- **`selectBestSourceFile(manifest, cwd)`** (pública): prioriza `index.{ext}` → `main.{ext}` → `app.{ext}` → primer archivo fuente con tests asociados (`*.test.*`, `*.spec.*`, `*_test.*`, `test_*`) → primer archivo fuente encontrado → `null`.
- **`getConnectedCodePairs(cwd, manifest)`** (pública): selecciona pares desde el grafo SQLite real (solo lectura) siguiendo la jerarquía:
  1. Arista directa `code ↔ code` (priorizando `depends_on`/`imports`).
  2. Camino de 2 saltos `code ←(doc/requirement/test)→ code`.
  3. Vecino directo `code → (requirement/doc/test)`.
  4. Dos nodos `code` indexados.
  5. Fallback filesystem.
- **S1 — `resolvePalaceCmd()` actualizado**: `bin/nexo-palace.js` del target → `node_modules/.bin/nxpl` → `nxpl` global → `bin/nexo-palace.js` propio del harness → `npx --yes @ijonydev/nexo-palace`.
- **Fix de CLI flags**: `runBenchCLI()` ahora acepta tanto `--flag=value` como `--flag value`.
- **Fix de claves reales de `trace.ts`**: `b3-trace-entry` y `b5-impact-src-file` ahora leen `dependencies`, `dependents`, `tests`, `requirements`, `documents`, `symbols` y `decisions` (antes `b5` buscaba `imports` e `implemented_by`, inexistentes). Además se corrigió el bug en `b3` donde `gtHits` podía llegar a `4/3`.

### Fase 2 — Queries Adaptativas por Lenguaje
- **`DEFAULT_QUERIES_BY_LANGUAGE`**:
  - `typescript` / `javascript`: `"project architecture"`
  - `python`: `"project structure"`
  - `rust`: `"library crate"`
  - `go`: `"package main"`
  - `java` / `kotlin`: `"application entry"`
  - `csharp`: `"program main"`
  - `php`: `"application bootstrap"`
- **`loadBenchConfig(projectRoot)`**: carga `nexo-palace.config.json` bajo `"bench"` (`queries`, `thresholds`, `detectPatterns`).
- **`getQueryForScope(manifest, scope, benchConfig)`**: aplica override por scope si está definido, o el término adaptativo del lenguaje.
- **Conteo real de resultados y `keywordMatches`**: `b2-query-scopes` cuenta bloques `=== ` en stdout (0 si `"Sin resultados."`) y reporta si las palabras clave del término aparecen en los resultados.

### Fase 3 — Métricas Accionables
- **`coveragePct` real** en `b1-map-coverage`: `indexedDirs / totalSourceDirs * 100` consultando nodos `type = 'code'` en `.nexo-palace/memory.sqlite3` (solo lectura).
- **Breakdown por tipo de nodo** (`symbol`, `code`, `doc`, `requirement`, `test`, `decision`, `taste`).
- **Thresholds configurables**: `minCoveragePct` (default 70), `maxLatencyPerCaseMs` (default 5000), `failUnderCoverage` (default `false`) y bandera CLI `--fail-under-coverage <pct>`.
- **Timestamps por caso** (`timestamp` ISO en cada `BenchResult`), `schemaVersion: "0.6.0"` en `BenchSummary` y `version: "0.6.0"` en `bench-defaults.json`.
- **Gráfico ASCII de latencia** en `report.md` más metadata de monorepo, multilenguaje y cobertura.

---

## 2. Resultados Baseline vs v0.6.0

### Comparativa en `nexo-palace` (TypeScript)

| Métrica / Caso | v0.5.0 (Baseline) | v0.6.0 | Cambio |
| :--- | :---: | :---: | :--- |
| Resultado total | 5/5 (con `b5` SKIP) | **5/5 PASSED** | Sin skips |
| Duración total | 1884ms | 2171ms | +287ms (incluye `b5` real) |
| AVG latencia | 377ms | 434ms | +57ms |
| Cobertura `sourceDirs` | n/a | **100%** (2/2 dirs) | Métrica nueva |
| `b1-map-coverage` | 376ms · 2/2 | 445ms · 2/2 | Añade `coveragePct` y `breakdown` |
| `b2-query-scopes` | 998ms · 4/4 (`"proyecto"`) | 982ms · 4/4 (`"project architecture"`) | Query adaptativa + `keywordMatches` |
| `b3-trace-entry` | 253ms · 3/3 (`src/cli.ts`) | 246ms · 3/3 (`src/extractors/index.ts`) | `selectBestSourceFile` (`testsFound: 1`) |
| `b4-path-files` | 257ms · 3/3 (`cli→server`) | 249ms · 3/3 (`agent-integration→installer`) | Par real de grafo (`graph-edge`) |
| `b5-impact-src-file` | **0ms · SKIP (0/0)** | **249ms · ✅ OK (3/3)** | De skipped a real (`dependents:1, tests:1, docs:2, decisions:1`) |

---

## 3. Validación Multi-Proyecto

| Proyecto | Lenguaje Detectado | Monorepo | `COV %` | Resultado | Duración | AVG |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| `nexo-palace` (repo actual) | `typescript` (`[typescript, javascript]`) | No | **100%** (2/2) | **5/5 PASSED** | 2171ms | 434ms |
| `TSI_Project_G1` (Odoo/Python real) | `python` (`[python, javascript]`) | No | **67%** (2/3) | **4/5 PASSED** | 2033ms | 407ms |
| `nuclear` (solo detección, sin modificar) | `typescript` (`[typescript, javascript, rust]`) | Sí (14 ws) | n/a | n/a | n/a | n/a |
| `nuclear/packages/player/src-tauri` (copia aislada en `/tmp`) | `rust` (8 entry points) | No | **0%** (0/1) | **1/5 PASSED** | 2015ms | 403ms |
| `nxpl-test-go` (sintético en `/tmp`) | `go` (1 entry point) | No | **0%** (0/1) | **3/5 PASSED** | 1877ms | 375ms |

### Hallazgos Detallados por Proyecto

#### `TSI_Project_G1` (Python / Odoo — sin `pyproject.toml`)
- `detectProject()` identificó correctamente `python`, `sourceDirs: [addons, database, scripts]` y 5 entry points en `addons/uponight/`.
- `b2-query-scopes` usó `"project structure"` (4/4; `doc` devolvió 3 resultados con `keywordMatches: true`).
- `b3-trace-entry` detectó que `addons/uponight/__init__.py` no estaba indexado y seleccionó `database/migrations/01_crear_tablas_catalogos_y_estados.sql` vía `indexed-highest-degree` (3/3, 31 símbolos, 2 docs).
- `b4-path-files` encontró un camino real de 2 saltos vía `README.md` (`graph-2hop`, `via-doc`): `01_crear_tablas_catalogos_y_estados.sql <--(references)-- README.md --(references)--> 01_seeders_catalogos_y_estados.sql` (3/3).
- `b5-impact-src-file` puntuó honestamente **2/3**: el archivo SQL tiene `resolved` y 2 `documents`, pero no tiene aristas `depends_on` (`dependenciesCount: 0, dependentsCount: 0`).
- **Causa raíz de `COV 67%`:** `src/config.ts` no incluye `"addons"` en `codeDirs` por defecto.

#### `nuclear` (Monorepo híbrido TS + Rust/Tauri)
- Sin tocar el repo original, `detectProject()` detectó `isMonorepo: true`, `workspaceCount: 14`, `detectedLanguages: ["typescript", "javascript", "rust"]`, 10 entry points y `selectBestSourceFile()` eligió `packages/hifi/src/fmp4/index.ts`.
- En la copia aislada de `packages/player/src-tauri`, `detectProject()` detectó `player · rust · 8 entry points` (`src/bridge/mod.rs`, `src/lib.rs`, `src/main.rs`, etc.).
- **Causa raíz de `COV 0%` en Rust y Go:** `src/config.ts` solo incluye `.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts/.py/.html/.css/.scss/.less/.sql/.sh/.bash/.zsh` en `codeExtensions`, por lo que `nxpl map` no indexa nodos `code` para `.rs` ni `.go` (ni existen extractores AST aún para esos lenguajes).

#### `nxpl-test-go` (Go sintético)
- Detectó `go` correctamente, pero `main.go` en la raíz no entró en `entryPoints` porque el escaneo de entry points solo recorre `sourceDirs` (útil incluir archivos raíz del lenguaje en la próxima iteración).

---

## 4. Hallazgos de Entorno / Repo (Preexistentes)

1. **`tsc --noEmit`:** `src/benchmark-harness.ts` tiene **0 errores**. Existen 23 errores preexistentes en `src/embedder.ts` (19), `src/installer.ts` (1) y `src/setup.ts` (3) por `Property 'ok'/'json'/'text'/'status' does not exist on type 'Response'` con `"lib": ["ES2023"]` en `tsconfig.json`.
2. **`vitest` no instalado localmente:** `node_modules/.bin` no contiene `vitest` en esta copia de trabajo, por lo que `tests/unit/benchmark-harness.test.ts` se actualizó para Vitest y adicionalmente se verificaron todas las aserciones directamente con `node --experimental-strip-types` (`ALL_SMOKE_ASSERTIONS_PASSED`).
3. **`dist/cli.js` desactualizado respecto a `src/cli.ts`:** `bin/nexo-palace.js` ejecuta `dist/cli.js` cuando existe, por lo que `node bin/nexo-palace.js bench` reporta `Comando desconocido: bench` hasta recompilar `dist/` (lo cual hoy está bloqueado por los 23 errores preexistentes de `Response` en `tsc`).

---

## 5. Próximos Pasos Recomendados (v0.6.1 / v0.7.0)

1. **Corregir `tsconfig.json`** (añadir `"DOM"` o ajustar tipos de `fetch`) para desbloquear `npm run typecheck` y `npm run build` y exponer `nxpl bench` en `dist/cli.js`.
2. **Ampliar `src/config.ts`**: añadir `"addons"` a `codeDirs` y evaluar extractores AST para Rust (`.rs`) y Go (`.go`).
3. **Escanear archivos raíz en `detectProject()`**: para que `main.go`, `manage.py`, `Program.cs` o `artisan` en raíz entren en `entryPoints`.
4. **Distinguir `SKIP` de `PASS` en `BenchSummary`**: añadir `skips: number` explícito en lugar de contar `0/0` como `passes`.
5. **Modo `full` con Herdr**: implementar comparativa real multi-harness (Fase 4).
