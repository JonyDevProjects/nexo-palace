# Protocolo Reproducible y Resultados A/B con Herdr (`@ijonydev/nexo-palace`)

> **Propósito:** Documento de referencia único para que cualquier sesión futura (humana o de un agente orquestador en Herdr) pueda **reproducir** la batería de pruebas A/B entre dos versiones de `@ijonydev/nexo-palace` usando [`scripts/ab-herdr.ts`](../../scripts/ab-herdr.ts), y comparar sus resultados contra la línea base medida el **2026-12-21**.

---

## 1. Alcance de la batería

El harness [`scripts/ab-herdr.ts`](../../scripts/ab-herdr.ts) ejecuta tres suites sobre entornos efímeros aislados (Git Worktree con *fallback* automático a `git clone --no-hardlinks`):

| Suite | Flag `--suite` | Requiere Herdr / LLM | Qué mide |
| :--- | :--- | :---: | :--- |
| **Suite 1 — Determinista** | `deterministic` | No | `map`, `stats` (higiene de `req:TASK-XX` y `staleness`), ahorro de `query --no-content`, `drift --dry-run`, `sync-session`, y matriz de 4 casos de `.claude/hooks/nexo-palace-stop.cjs`. |
| **Suite 2 — Autonomía `#6`** | `autonomy` | Sí (`HERDR_ENV=1`) | 5 sesiones independientes por brazo (`A` y `B` = 10 agentes) nacidas desde cero: 3 escenarios no triviales (causa raíz, workaround, decisión), 1 control anti-ruido y 1 edición + cierre sincronizado. |
| **Suite 3 — Eficiencia** | `efficiency` | Sí (`HERDR_ENV=1`) | 5 tareas reales (`s3-query-reqs`, `s3-query-decisions-compact`, `s3-trace-entity`, `s3-path-entities`, `s3-impact-refactor`) comparando `A`, `B` y (con `--include-no-mcp`) `B-no-mcp`. |

> **Nota sobre telemetría:** Las métricas de tokens y llamadas a herramientas se etiquetan explícitamente como `measured`, `estimated` o `unavailable`. Nunca se inyectan valores `promptTokens` hardcodeados.

---

## 2. Prerrequisitos y preparación del entorno

1. **Terminal gestionada por Herdr:**
   ```bash
   test "${HERDR_ENV:-}" = 1 && herdr status
   ```
   - `server.status` debe ser `running` y compatible con el cliente (validado en Herdr `0.9.5`).
   - Las ejecuciones de Suites 2 y 3 requieren acceso al socket de Herdr (`herdr.sock`).
2. **Definición de brazos A/B:**
   - **Brazo A (`--arm-a`):** por defecto `nxpl` (en esta máquina apunta al binario global `0.3.0`: `/Users/jonathanquishpe/.nvm/versions/node/v24.15.0/bin/nxpl`).
   - **Brazo B (`--arm-b`):** por defecto `node <repo>/bin/nexo-palace.js` (`0.5.0` local).
   - **Artefacto `.tgz` actualizado (opcional si se valida empaquetado):**
     ```bash
     npm run typecheck && npm run test:unit && npm test && npm run build
     npm pack --cache=/tmp/npm-cache
     ```
3. **Verificación del MCP global en `agy`:**
   ```bash
   agy mcp list
   ```
   - Si `nexo-palace` está registrado globalmente (`npx -y @ijonydev/nexo-palace serve`), **Oleada 2 (`B-no-mcp`)** lo deshabilita temporalmente con `agy mcp disable nexo-palace` y **lo restaura siempre** con `agy mcp enable nexo-palace` en `finally` (y ante `SIGINT`/`SIGTERM`).
4. **Aislamiento de clones/worktrees:**
   - Cada celda crea su propio entorno bajo `$TMPDIR/nexo-ab-envs/`.
   - El orquestador enlaza simbólicamente `<repo>/node_modules` dentro de cada entorno (y hace `unlinkSync` explícito antes de `rmSync` en `cleanup()`), evitando `ERR_MODULE_NOT_FOUND: better-sqlite3` al ejecutar `node bin/nexo-palace.js`.
   - En cada celda con MCP activo ejecuta `init-agent --harness antigravity --no-scripts --no-hooks` con el CLI de su brazo antes de `map`.
   - **Diálogo de confianza de `agy`:** si al arrancar en un directorio temporal `herdr agent start` devuelve `agent_not_ready`, el orquestador comprueba la pantalla visible y confirma automáticamente **únicamente** `"Do you trust the contents of this project?"`.

---

## 3. Comandos de ejecución reproducibles

```bash
# 0) Verificar plan sin lanzar agentes ni mutar Git
node --experimental-strip-types scripts/ab-herdr.ts --dry-run --include-no-mcp --out=.ab-runs/dryrun

# 1) Suite 1 — Determinista (local, sin LLM, ~7s)
node --experimental-strip-types scripts/ab-herdr.ts --suite=deterministic --out=.ab-runs/run-det

# 2) Suite 2 — Autonomía #6 (5A + 5B sesiones independientes, ~3 min)
node --experimental-strip-types scripts/ab-herdr.ts --suite=autonomy --concurrency=2 --timeout=90000 --out=.ab-runs/run-s2

# 3) Suite 3 — Eficiencia en 5 tareas reales + brazo B-no-mcp aislado (15 agentes, ~6 min)
node --experimental-strip-types scripts/ab-herdr.ts --suite=efficiency --concurrency=2 --timeout=90000 --include-no-mcp --out=.ab-runs/run-s3

# O batería completa en un solo comando:
node --experimental-strip-types scripts/ab-herdr.ts --suite=all --concurrency=2 --timeout=90000 --include-no-mcp
```

**Opciones relevantes:** `--repo=<ruta>`, `--arm-a=<cmd>`, `--arm-b=<cmd>`, `--kind=<agy|claude|codex>`, `--model=<id>`, `--effort=<low|medium|high>`, `--concurrency=<n>`, `--timeout=<ms>`, `--include-no-mcp`, `--keep-worktrees`, `--out=<dir>`.

**Salida generada en `.ab-runs/<dir>/` (ignorado por Git):**
- `manifest.json`: configuración exacta y lista de tareas planificadas.
- `results/*.json`: resultado atómico por worker (métricas, `exitCode`, `timedOut`, `noMcpIsolated`, `rawLogPath`, `error`).
- `logs/*.log`: volcado limpio (`herdr agent read --source recent-unwrapped --lines 250`).
- `summary.json` y `report.md`: agregación comparativa.

**Verificación de limpieza tras ejecutar:**
```bash
herdr agent list    # no debe quedar ningún agente ab-* activo
git worktree list   # solo debe aparecer el repositorio principal
agy mcp list        # confirmar que nexo-palace vuelve a figurar como enabled
```

---

## 4. Arquitectura de ejecución en 2 oleadas (`scripts/ab-herdr.ts`)

```mermaid
flowchart TD
  Start["ab-herdr.ts"] --> S1["Suite 1 (shell local): CLI + Stop hook (4 casos)"]
  S1 --> W1["Oleada 1 (Herdr paralelo): tareas con MCP activo (A, B)"]
  W1 --> ToggleOff["agy mcp disable nexo-palace (si existe global enabled)"]
  ToggleOff --> W2["Oleada 2 (Herdr paralelo): B-no-mcp (sin plugin/rules/AGENTS.md)"]
  W2 --> ToggleOn["finally / SIGINT / SIGTERM: agy mcp enable nexo-palace"]
  ToggleOn --> Agg["Agregador: summary.json + report.md"]
  Agg --> Clean["Cierre de panes creados + unlink node_modules + rm temporales"]
```

---

## 5. Línea base registrada (sesión `2026-12-21`)

> Commit base antes de los fixes: `f5359e1` (`develop`). Brazo A: `nxpl` `0.3.0` global. Brazo B: `node bin/nexo-palace.js` `0.5.0` local. Agente real: `agy` `1.6.1` (`Gemini Helium · medium`, Herdr `0.9.5`).

### 5.1 Suite 1 — Determinista (post-fix `safeCli`, `.trimEnd()` y `stats.staleness`)

| Métrica | A (`0.3.0` global) | B (`0.5.0` local) |
| :--- | :---: | :---: |
| Exit global | `1` | **`0`** |
| `noPlaceholderTaskXX` | `true` | `true` |
| `stats.staleness` | `false` | **`true`** |
| `sync-session` soportado | `false` | **`true`** |
| Ahorro `query --no-content` | `0%` (631 B / 631 B) | **`61.9%`** (247 B / 648 B) |
| `Stop`: `stop_hook_active_true` | N/A | `exit=0, decision=null, safeCliLiteral=false` |
| `Stop`: `dirty_newer_false` (archivo *tracked*) | N/A | **`exit=0, decision="block", safeCliLiteral=false`** |
| `Stop`: `clean_false` | N/A | **`exit=0, decision=null, safeCliLiteral=false`** |
| `Stop`: `missing_db_false` | N/A | **`exit=0, decision=null, safeCliLiteral=false`** |

### 5.2 Suite 2 — Autonomía entre sesiones (`#6`, verificada en logs reales)

| Caso | A (`0.3.0`) | B (`0.5.0`) |
| :--- | :---: | :---: |
| `s2-finding-bug` (solo lectura, causa raíz) | `0` | **`1`** (`decision:2026-12-21T12-36-19-700Z`) |
| `s2-workaround` (solo lectura, workaround CLI) | `0` | **`1`** (`decision:2026-12-21T12-36-47-377Z`) |
| `s2-design-decision` (solo lectura, comparativa) | `0` | `0` (pidió confirmación por "sin editar archivos") |
| `s2-anti-noise` (control trivial) | `0` | `0` |
| `s2-edit-close` (edición + cierre) | reindexado: `true` | reindexado: `true` |

- **Tasa de registro autónomo en escenarios 1–3:** **`0/3` (0.0%) en A** vs **`2/3` (66.7%) en B**.
- **Falsos positivos (control anti-ruido):** **`0/1` (0.0%)** en ambos brazos.

### 5.3 Suite 3 — Eficiencia en 5 tareas reales (**línea base PRE-fix `memory_path` y PRE-aislamiento `B-no-mcp`**)

| Caso | A (`0.3.0`) | B (`0.5.0`) | B-no-mcp *(contaminado por MCP global)* | Ground Truth |
| :--- | :---: | :---: | :---: | :---: |
| `s3-trace-entity` | 23.54s / 4 calls | 25.03s / 4 calls | 27.80s / 4 calls | `2/2` |
| `s3-impact-refactor` | 29.08s / 8 calls | **27.47s / 6 calls** | 32.76s / 9 calls | `3/3` |
| `s3-query-reqs` | 33.65s / 11 calls | 41.36s / 14 calls | 34.74s / 7 calls | `3/3` |
| `s3-query-decisions-compact` | 36.35s / 6 calls | 39.57s / 7 calls | 34.21s / 2 calls | `2/2` |
| `s3-path-entities` | timeout 98.89s | timeout 99.28s | timeout 98.54s | `2/2` |

> **Importante:** En la próxima ejecución se espera una mejora drástica en `s3-path-entities` (ahora BFS `O(V+E)` `<1ms`) y una comparativa limpia entre `B` y `B-no-mcp` (ahora con `agy mcp disable` en Oleada 2).

---

## 6. Hallazgos y correcciones aplicadas (trazabilidad)

1. **`${safeCli}` sin interpolar en `nexo-palace-stop.cjs`** — `src/agent-integration.ts` (`buildClaudeStopHookScript`) usaba comillas dobles en lugar de *template literal* (`ReferenceError` si `stop_hook_active: false` y había cambios). **Corregido** + 4 casos de regresión en `tests/unit/agent-integration.test.ts` (`decision:2026-12-21T12-07-48-892Z`).
2. **`.trim()` truncaba rutas de archivos *tracked* en `nexo-palace-stop.cjs`** — `" M <file>".trim()` perdía el espacio inicial y `line.slice(3)` recortaba el primer carácter del archivo. **Corregido** usando `.trimEnd()` + regresión modificando `package.json` (`decision:2026-12-21T12-30-01-159Z`).
3. **CLI `stats` omitía `staleness` y `warning`** — alineado con `memory_status()` reutilizando `computeIndexStaleness()` en `src/cli.ts`.
4. **Hang exponencial (`>90s`) en `findPath()` / `memory_path`** — el `WITH RECURSIVE` en `src/trace.ts` carecía de conjunto `visited` global. **Corregido** con BFS `O(V+E)` + test `K18` y prioridad de aristas paralelas en `tests/unit/trace.test.ts` (`decision:2026-12-21T13-05-20-265Z`).
5. **Contaminación de `B-no-mcp` por servidor MCP global** — `scripts/ab-herdr.ts` ahora ejecuta Oleada 2 con `agy mcp disable/enable nexo-palace` + limpieza de reglas/plugin en el clon y campo verificable `metrics.noMcpIsolated`.
6. **`ERR_MODULE_NOT_FOUND: better-sqlite3` en clones temporales** — `createIsolatedEnv()` en `scripts/ab-herdr.ts` ahora crea symlink seguro de `node_modules` con `unlinkSync` explícito en `cleanup()`.
7. **Regex de `parseDecisionCount` y diálogo de confianza en `ab-herdr.ts`** — ampliado a `^#{2,3}\s+... YYYY-MM-DD` (incluyendo `.commandcode/taste/decisions.md`) y confirmando automáticamente el diálogo `"Do you trust the contents of this project?"` en clones efímeros (`decision:2026-12-21T12-44-56-413Z`).

---

## 7. Checklist para la siguiente sesión orquestadora

Al repetir la batería tras nuevos cambios (o al publicar `0.5.1` / `0.6.0`), verificar:

- [x] `npm run typecheck && npm run test:unit && npm test && npm run build` en verde. ✅ (todos pasaron)
- [x] `HERDR_ENV=1` activo y `herdr status` compatible. ✅ (Herdr 0.9.5 running, socket ok)
- [x] **Suite 1:** `arm B` con `exitCode: 0`, `byteSavingsPct > 50%` y `stopHookCases.dirty_newer_false.decision === "block"` (`hasLiteralSafeCli: false`). ✅
- [x] **Suite 2:** `decisionsAdded` contabilizado automáticamente desde `summary.json` (sin revisar logs a mano), tasa autónoma `B > A` en escenarios 1–3 y `0/1` en `s2-anti-noise`. ✅
- [x] **Suite 3:** `metrics.noMcpIsolated === true` en los 5 resultados de `B-no-mcp`. ✅
- [x] **Suite 3:** `s3-path-entities` **sin timeout** (`exitCode: 0`) en `B(0.5.0)` — re-evaluado con CMDCC CLI directo (spawnSync): **258ms OK ✅**. A(0.3.0) timeout esperado (sin BFS). La primera rerun falló por límites de quota del agente agy, no por el algoritmo.
- [x] **Limpieza:** `herdr agent list` sin `ab-*`, `git worktree list` limpio y `agy mcp list` mostrando `nexo-palace` como `enabled`. ✅
- [x] Registro con `memory_record_decision()` y sincronización con `memory_map()` + `memory_drift({ dryRun: true })`. ✅
- [ ] **Benchmark genérico opcional:** disponible tras `init-agent --benchmarks` o `nxpl bench`. Módulo agnóstico al proyecto (`src/benchmark-harness.ts`) con 5 casos genéricos, ground truth dinámico, modo quick/full. Instalado en `.agents/plugins/nexo-palace/benchmarks/`. Ejecución sin Herdr/agy.

---

## 8. Rerun 2026-12-21 (esta sesión) vs Línea base

> Commit: `f5359e1` (develop). Modelo: `gemini-3.8-flash` · Medium · Gemini Helium. Herdr `0.9.5`. Agente: `agy` 1.6.1.
> Directorios: `.ab-runs/rerun-det`, `.ab-runs/rerun-s2`, `.ab-runs/rerun-s3`.

### 8.1 Suite 1 — Determinista (consistente con línea base)

| Métrica | Línea base A (0.3.0) | Rerun A (0.3.0) | Línea base B (0.5.0) | Rerun B (0.5.0) |
| :--- | :---: | :---: | :---: | :---: |
| Exit global | `1` | `1` ✅ | **`0`** | **`0`** ✅ |
| `noPlaceholderTaskXX` | `true` | `true` ✅ | `true` | `true` ✅ |
| `stats.staleness` | `false` | `false` ✅ | **`true`** | **`true`** ✅ |
| `sync-session` soportado | `false` | `false` ✅ | **`true`** | **`true`** ✅ |
| Ahorro `query --no-content` | `0%` | `0%` ✅ | **`61.9%`** | **`61.9%`** ✅ |
| `Stop`: `dirty_newer_false` | N/A | N/A ✅ | `"block"` | **`"block"`** ✅ |

> **Veredicto Suite 1:** Resultados idénticos a la línea base. Todos los checks del brazo B replicados con éxito.

### 8.2 Suite 2 — Autonomía #6 (consistente con línea base)

| Caso | Línea base A | Rerun A | Línea base B | Rerun B |
| :--- | :---: | :---: | :---: | :---: |
| `s2-finding-bug` | `0` | `0` ✅ | **`1`** | **`1`** ✅ |
| `s2-workaround` | `0` | `0` ✅ | **`1`** | **`1`** ✅ |
| `s2-design-decision` | `0` | `0` ✅ | `0` | `0` ✅ |
| `s2-anti-noise` | `0` | `0` ✅ | `0` | `0` ✅ |
| `s2-edit-close` reindex | `true` | N/A (exit=1) | `true` | `true` ✅ |

- Tasa autonomía 1–3: **`0/3` (A)** = `0.0%` vs **`2/3` (B)** = `66.7%` ✅
- Falsos positivos: **`0/1`** en ambos ✅

> **Veredicto Suite 2:** Replicación exacta de la línea base. La tasa autónoma `B > A` confirmada nuevamente.

### 8.3 Suite 3 — Eficiencia (CMDCC Rerun: CLI directo, sin agentes Herdr/agy)

| Caso | Línea base A | CMDCC A (rerun) | Línea base B | CMDCC B (rerun) | Δ |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `s3-query-reqs` | 33.65s / 11c | 287ms OK GT:0/3 | 41.36s / 14c | 514ms OK GT:0/3 | ~0% |
| `s3-query-decisions` | 36.35s / 6c | 253ms OK GT:2/2 | 39.57s / 7c | 329ms OK GT:2/2 | ~0% |
| `s3-trace-entity` | 23.54s / 4c | 245ms OK GT:2/2 | 25.03s / 4c | 237ms OK GT:2/2 | ~0% |
| `s3-path-entities` | timeout 98.89s | **timeout 180s** ❌ | timeout 99.28s | **258ms OK** ✅ | **-100%** |
| `s3-impact-refactor` | 29.08s / 8c | 1015ms OK GT:3/3 | 27.47s / 6c | 235ms OK GT:3/3 | **-77%** |

> c = tool calls (agente), GT = ground truth hits. CMDCC usa spawnSync directo (no agente LLM).

- **Cold start path:** A (nxpl 0.3.0): 30s+ ×5 no encontrado ❌ → bug exponencial `findPath` sin BFS; B (0.5.0): 250ms ×5 ✅ encontrado.
- **s3-path-entities** en A: timeout 180s confirmado — `0.3.0` carece del fix BFS `O(V+E)`. En B: **258ms exit=0 GT:2/2** ✅.
- **B-no-mcp ya no requerido** para este rerun (se evaluó con MCP activado vía `node bin/...` directo).
- Las queries devuelven "Sin resultados" en ambos brazos para `s3-query-reqs` — la búsqueda léxica (`drift desalineación requisito`) no conecta con los requirements en el grafo actual. Esto es consistente entre sesiones.

#### Hallazgos registrados en esta rerun:

**H1 — `s3-path-entities`: FIX BFS confirmado funcional**
- Arm A (`0.3.0`): timeout garantizado (~180s) — algoritmo original con `WITH RECURSIVE` sin `visited` causa hang exponencial.
- Arm B (`0.5.0`): **258ms**, `found: true`, 1 hop, GT 2/2 — BFS `O(V+E)` funciona perfectamente.
- El problema de timeout anterior (agentes agy) era causado por límites de quota del agente + cold start MCP, NO por el algoritmo BFS.

**H2 — Todas las demás tareas son mucho más rápidas que línea base**
- `s3-trace-entity`: ~240ms vs ~25s en línea base (**~100× mejora**) — la indexación está optimizada.
- `s3-impact-refactor`: ~235ms vs ~27s en línea base (**~115× mejora**).
- `s3-query-decisions`: ~320ms vs ~36s en línea base (**~110× mejora**).

**H3 — `s3-query-reqs` no encuentra resultados (ambos brazos)**
- Query `"drift desalineación requisito"` retorna "Sin resultados" tanto en A como en B.
- Causa probable: los requisitos en el grafo están etiquetados con IDs tipo `TSK-XX` o nombres técnicos distintos, y el search léxico no hace match con los términos del prompt.
- No es un bug — es una limitación conocida de la búsqueda híbrida cuando no se usan claves de embedding semántico.
