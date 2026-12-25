# Roadmap y Próximos Pasos — Nexo-Palace

**Estado actual:** `@ijonydev/nexo-palace@0.7.5` (publicable desde `develop`/`main`)  
**Última actualización:** 25 de Diciembre de 2026

Este documento consolida todo lo pendiente recogido en [session-audit-2025-11-13.md](./session-audit-2025-11-13.md) y [README.md](../README.md), junto con la estrategia detallada para evolucionar la detección de requisitos y convenciones (`taste`) en la versión **`v0.2.0`**.

Para la planificación operativa de releases, ver [`docs/prioritization-v0.7.5.md`](./prioritization-v0.7.5.md) con scoping por bump.

---

## 1. Hitos ya completados (desde v0.1.0 → v0.1.1)

- [x] **Publicación en NPM** (`@ijonydev/nexo-palace@0.1.1`, binarios `nexo-palace` y `nxpl`).
- [x] **Seguridad del instalador y BD:** permisos `0700`/`0600`, escritura atómica con `.bak`, validación estricta de JSON y `x-goog-api-key` en cabecera HTTP.
- [x] **Autodescubrimiento de proyecto:** detección automática de subproyectos (`viz-app/src`, etc.) y Markdown en raíz sin configuración manual.
- [x] **Normalización bilingüe de requisitos:** diccionario cruzado ES ↔ EN (`RF` ↔ `FR`, `RNF` ↔ `NFR`, `US` ↔ `HU`, `CU` ↔ `UC`, etc.).
- [x] **TUI interactiva y feedback:** menú con flechas/espacio, mapeo post-instalación y barra de progreso en tiempo real.

---

## 2. Pendientes técnicos e infraestructura (Corto plazo — `v0.1.x`)

### P1 — CI/CD mínimo (GitHub Actions) (Completado)
- [x] Workflow en [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) ejecutando en `push`/`pull_request` (`main`, `develop`):
  - `npm run typecheck`
  - `npm run test:unit`
  - `npm test`
  - `npm pack --dry-run`

### P2 — Expandir la suite de pruebas (Completado)
- [x] Tests unitarios y de integración para los módulos núcleo:
  - `src/query.ts` (`tests/unit/query.test.ts`).
  - `src/ingest-docs.ts` (`tests/unit/ingest-docs.test.ts`).
  - `src/extract-code.ts` (`tests/unit/extract-code.test.ts`).
  - `src/trace.ts` (`tests/unit/trace.test.ts`).
  - `src/drift.ts` (`tests/unit/drift.test.ts`, aislado con fixtures en memoria y `paths` explícitos).

### P3 — Documentación bilingüe (Inglés / Español) (Completado)
- [x] Versión en inglés [`README.en.md`](../README.en.md) y guía de contribución [`CONTRIBUTING.md`](../CONTRIBUTING.md).

### P4 — Limpieza y tipado del esquema SQLite (Completado)
- [x] Depurado `src/schema.sql`: eliminadas relaciones fantasma (`derived_from`, `deprecated_by`) e incorporado `symbol` como tipo de nodo oficial.
- [x] Tipado estricto en `src/db.ts`: exportadas constantes y uniones `NODE_TYPES` (`NodeType`) y `EDGE_RELATIONS` (`EdgeRelation`).
- [x] Tests unitarios en `tests/unit/util.test.ts` verificando la integridad de entidades y relaciones del grafo.

### P5 — Suite de Benchmarking de Eficiencia y Costes de Agentes (Completado)
- [x] Implementado harness automatizado [`scripts/bench-agents.ts`](../scripts/bench-agents.ts) con soporte para Git Worktrees efímeros (`herdr worktree` / `git worktree`).
- [x] Evaluación matricial Con MCP vs. Sin MCP sobre 6 modelos (Gemini 2.5 Flash/Pro, Claude 3.5 Sonnet/Haiku, GPT-4o/GPT-4o-mini) y 3 niveles de razonamiento (`low`, `medium`, `high`).
- [x] Ejecución de los 3 casos de prueba empíricos: consulta de requisitos (`memory_query`), trazabilidad cruzada (`memory_trace`) y evaluación de impacto pre-refactor (`AGENTS.md`).
- [x] Gráfica comparativa vectorial SVG en [`docs/assets/benchmark-comparison.svg`](./assets/benchmark-comparison.svg) y reporte generado en [`docs/benchmarks/P5-agent-benchmark-results.md`](./benchmarks/P5-agent-benchmark-results.md).
- [x] Documentación y métricas integradas en `README.md` y `README.en.md` (-84.1% tokens, -74.1% coste, 3x velocidad, +17.3 pts precisión).

### P6 — Extractor de Scripts Shell / Bash (`BashExtractor` — Issue #1)
- [x] Especificación técnica formal en [`docs/specs/P6-bash-extractor.md`](./specs/P6-bash-extractor.md).
- [x] Integrar `tree-sitter-bash` y nuevo `BashExtractor` en `src/extractors/bash-extractor.ts`.
- [x] Soporte para extensiones `.sh`, `.bash`, `.zsh` en `DEFAULT_CONFIG.codeExtensions` y `createDefaultRegistry()`.
- [x] Detección de funciones, variables exportadas, sourcing (`source`, `.`) y requisitos (`@implements`).
- [x] Cobertura de tests unitarios en `tests/unit/bash-extractor.test.ts` y pruebas de integración políglota.

#### Casos de prueba estándar para el Benchmark y Verificación MCP:

1. **Prueba de consulta de requisitos y decisiones (`memory_query`):**
   - **Hipótesis:** En un enfoque tradicional sin MCP, el agente se ve obligado a leer secuencialmente archivos extensos (`docs/decisions.md` o múltiples specs en `docs/specs/`). Con Nexo-Palace, realiza una búsqueda directa indexada (vectorial y léxica RRF).
   - **Prompts de prueba:**
     - `¿Cuáles son los requisitos y decisiones de diseño relacionados con la detección de drift o desalineación en el proyecto?`
     - `¿Qué decisiones se tomaron sobre el soporte de proveedores de embeddings locales (LiteRT vs Ollama)?`
   - **Traza y comportamiento esperado:**
     - Invocación de la herramienta MCP `memory_query` con parámetros contextuales (ej. `{ "query": "drift desalineación requisitos", "limit": 5 }`).
     - Obtención inmediata de fragmentos exactos (`RF-xx`, fragmentos de specs/decisions) sin abrir archivos secuencialmente.

2. **Prueba de trazabilidad cruzada de código (`memory_trace`):**
   - **Hipótesis:** Sin MCP, el agente abre archivos `.ts` con `read_file`, inspecciona manualmente imports y ejecuta múltiples búsquedas grep para inferir qué tests cubren el módulo. Con `memory_trace`, consulta directamente el grafo precomputado.
   - **Prompt de prueba:**
     - `Muestra la trazabilidad de src/installer.ts: qué tests lo cubren, qué símbolos exporta y qué requisitos implementa.`
   - **Traza y comportamiento esperado:**
     - Invocación de `memory_trace` con `{ "filePath": "src/installer.ts" }`.
     - Retorno instantáneo de nodos vinculados: tests (`tests/unit/installer.test.ts`), símbolos exportados (`registerAntigravity`, `detectClients`, etc.) y requisitos conectados en el grafo.

3. **Prueba de impacto previo a un refactor (cumplimiento de directiva activa):**
   - **Hipótesis:** Evaluar si el agente respeta las reglas de memoria activa y consulta el contexto del proyecto antes de modificar código, minimizando alucinaciones y regresiones.
   - **Prompt de prueba:**
     - `Quiero refactorizar src/server.ts. Antes de tocar código, consulta la memoria del proyecto para ver qué directivas, requisitos o tests dependen de él.`
   - **Comportamiento esperado:**
     - Cumplimiento de la directiva de memoria activa (`AGENTS.md`):
       1. Ejecución de `memory_trace` sobre `src/server.ts`.
       2. Ejecución de `memory_query` para revisar convenciones o requisitos asociados.
       3. Ausencia total de lecturas lineales a ciegas de archivos no relacionados.

---

### P7 — Higiene del protocolo MCP: `serverInfo.version` e `instructions` autogeneradas (Issue #7) (Completado)
- [x] Especificación técnica formal en [`docs/specs/P7-mcp-protocol-metadata.md`](./specs/P7-mcp-protocol-metadata.md).
- [x] `src/version.ts` como fuente única de verdad de la versión (`PACKAGE_VERSION`), catálogo único de herramientas (`src/tool-catalog.ts`) del que se generan tanto `instructions` (`src/instructions.ts`) como el protocolo multi-harness (`buildAgentProtocolMarkdown()`), y flag `--version`/`-v` en el CLI.
- [x] Tests de paridad tools↔instructions y consistencia de versión en `tests/unit/server-instructions.test.ts` y `src/test-mcp.ts` (ejecutándose en CI).

---

## 3. Evolución de Trazabilidad y Memoria (Inspirado en Graphify / Engram)

### T1 — Aristas tipadas por confianza (`EXTRACTED` vs `INFERRED`) (Completado)
- [x] Columna `origin` (`'extracted' | 'inferred'`) añadida a `edges` en `src/schema.sql` con migración incremental en `src/db.ts`.
- [x] `src/extract-code.ts`, `src/ingest-docs.ts` y `src/episodes.ts` etiquetan declaraciones explícitas (`import`, `@implements`, `contains`, `decision`) como `extracted` y menciones heurísticas (`path-mention`) como `inferred` (`confidence: 0.7`).
- [x] `memory_trace` y `memory_path` (`src/trace.ts`) exponen `confidence` y `origin` en cada entrada/salto.

### T2 — Camino más corto entre entidades (`memory_path A B`) (Completado)
- [x] Implementado en `src/trace.ts` mediante consulta recursiva (`WITH RECURSIVE` en SQLite con detección de ciclos BFS).
- [x] Expuesto como herramienta MCP `memory_path` en `src/server.ts` y comando CLI `nexo-palace path <from> <to>` en `src/cli.ts`.
- [x] Tests unitarios en `tests/unit/trace.test.ts` y `tests/unit/mcp-server.test.ts`.

### T3 — Exportación / sincronización Git-friendly (Completado)
- [x] Implementadas `exportEpisodes()` e `importEpisodes()` en `src/episodes.ts` usando JSONL determinista (`nexo-palace.episode.v1`, ordenado por `created_at ASC, id ASC`, por defecto `docs/episodes.jsonl`).
- [x] Expuestos los comandos CLI `nxpl export [--out <file>]` y `nxpl import [--in <file>] [--dry-run]` en `src/cli.ts`.
- [x] Importación idempotente (omite IDs ya existentes) con cobertura en `tests/unit/episodes.test.ts`.

---

## 4. Estrategia para Detección de Requisitos y Convenciones (`v0.2.0`)

Hoy `nexo-palace` detecta requisitos por regex de prefijos (`RF-001`, `US-101`) y convenciones (`taste`) solo en rutas fijas (`DECISION_DIRS`). Para convivir con harnesses como **CommandCode**, **Claude Code**, **Cursor** o **Antigravity**, se proponen 5 líneas de evolución:

### 4.1. Detección multi-harness de convenciones (`taste`) e integración con Herdr 🔄 v0.8.0+
Ampliar el descubridor en `src/config.ts` para reconocer automáticamente los ficheros estándar de reglas de agentes y etiquetarlos con el tipo de nodo `taste` (prioritario frente a `doc` genérico):
- `.commandcode/taste/*.md`
- `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`
- `.cursorrules` y `.cursor/rules/*.mdc` (soportando frontmatter `globs` / `alwaysApply`)
- `.github/copilot-instructions.md`
- **Integración nativa con Herdr (Multi-Agent Swarm Memory):**
  - Soporte para que múltiples agentes que corran simultáneamente en paneles/workspaces de Herdr compartan una misma base de memoria viva (`.nexo-palace/memory.sqlite3`).
  - Habilitar que las decisiones registradas por un agente en un panel (`memory_record_decision`) estén inmediatamente disponibles para los agentes en los demás paneles (`memory_query`), reduciendo redundancia en swarms y equipos autónomos.

### 4.2. Parseo de metadatos y ponderación por confianza (`Confidence`) ✅ v0.7.5
En `.commandcode/taste/taste.md`, CommandCode registra preferencias aprendidas con un valor de confianza (ej. `- ... Confidence: 0.9`).
- **Acción:** Parsear cada regla individualmente extrayendo `confidence` (0.0–1.0), `source` y `category` en `meta`.
- **Impacto:** Inyectar el factor de confianza en el scoring de `memory_query` (`scope: "taste"`) para que las convenciones consolidadas (`>= 0.8`) prevalezcan sobre notas tentativas o documentación histórica.

### 4.3. Aprendizaje pasivo de convenciones (estilo CommandCode) 🔄 v0.8.0+
Replicar la capacidad de descubrir *taste* sin acoplarse a un único IDE/harness:
- **Consolidación desde `episodes`:** Cuando `memory_record_decision` acumula decisiones recurrentes con etiquetas afines, sugerir o promover automáticamente una regla consolidada en `decisionsFile` / `taste`.
- **Inferencia desde el proyecto y Git:** Detectar convenciones reales del repositorio (gestor de paquetes, framework de tests, linter, estructura de carpetas, estilo de commits) y almacenarlas como perfil base de `taste`.

### 4.4. Detección de requisitos sin IDs explícitos y trazabilidad híbrida 🔄 v0.8.0+
Muchos proyectos no numeran sus requisitos (`RF-001`), sino que usan prosa, PRDs o checklists:
- **Detección estructural:** Extraer requisitos implícitos de secciones tituladas `## Requisitos`, `## Requirements`, `## Criterios de aceptación`, listas con checkboxes (`- [ ] ...`) e historias en lenguaje natural (*"Como \<rol\> quiero \<acción\>..."*).
- **Trazabilidad híbrida (AST + Embeddings + Git):** Complementar los comentarios explícitos (`@implements`) con enlaces inferidos (`origin: 'inferred'`, `confidence: 0.6–0.75`) cruzando similitud semántica entre requisitos y símbolos/tests, así como referencias en `git log` (ej. `closes #12`, `feat(RF-005): ...`).

### 4.5. Arquitectura modular por adaptadores (`Detectors`) 🔄 v0.8.0+
Evitar que `src/markdown.ts` y `src/config.ts` crezcan con condicionales por cada formato:
- Definir interfaces ligeras `TasteDetector` y `RequirementDetector`.
- Implementar cada estándar como un detector independiente (`commandcode-taste`, `cursor-mdc`, `agents-md`, `adr`, `markdown-checklist`), facilitando añadir soporte a nuevos ecosistemas o herramientas mediante plugins.

### 4.6. Mapeo de Gobernanza de Workflow (Gitflow) y Adopción Proactiva en Harnesses (Completado)
- [x] **Indexación de `CONTRIBUTING.md` como nodo `taste`:** `src/config.ts` (`HARNESS_TASTE_FILES`) y `src/ingest-docs.ts` clasifican automáticamente `CONTRIBUTING.md`, `CONTRIBUTING.en.md` y `CONTRIBUTING.es.md` con tipo `taste`.
- [x] **Inyección de directivas de branching en `init-agent`:** `detectGitflow()` en `src/agent-integration.ts` detecta repositorios con `develop` y `main`/`master` e inyecta la sección `## 3. Gobernanza Gitflow` en las reglas generadas (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/`, `SKILL.md`).
- [x] **Consciencia de rama en el servidor MCP (`src/server.ts` / `src/instructions.ts`):** `memory_status` expone `git.branch` y `buildServerInstructions()` inyecta un `AVISO GITFLOW` cuando la rama activa es `main`, `master` o `develop`.
- [x] **Guardarraíles en Git Hooks (`init-agent --hooks`):** `installGitHooks()` instala un bloque `pre-commit` en repositorios Gitflow que advierte (o bloquea con `strict: true`) commits directos sobre ramas protegidas.

### 4.7. Detección de Malas Prácticas en Implementaciones de Agentes (Prompt Hardcoding & AST Smells) 🔄 v0.8.0+
Los agentes de IA y desarrolladores de soluciones basadas en LLMs incurren frecuentemente en malas prácticas de implementación, tales como **hardcodear prompts, system prompts o directivas Markdown directamente en el cuerpo de funciones** (por ejemplo, arrays de cadenas concatenadas con `.join("\n")` o template literals extensos, como en `buildAgentProtocolMarkdown` en `src/agent-integration.ts`).

Esta práctica incrementa la deuda técnica, eleva el consumo innecesario de tokens al leer código fuente, entorpece la internacionalización/versionado de instrucciones y acopla la lógica de negocio con la formulación de prompts. Investigar cómo la memoria activa y el motor de Nexo-Palace pueden detectar y guiar la resolución de este anti-patrón:

- **Detección Estática en el Grafo AST (`src/extract-code.ts`):**
  - Identificar literales de cadena multilinea de longitud significativa (>150-200 caracteres), arrays extensos de strings o template literals masivos dentro de declaraciones de funciones y constantes exportadas.
  - Calcular la densidad texto/código (ratio de caracteres textuales frente a sentencias lógicas ejecutables).
- **Clasificación Híbrida de Prompts y Directivas:**
  - **Heurística léxica:** Detección de patrones canónicos de prompts para LLMs (encabezados `#`, listas de directivas en modo imperativo, menciones a herramientas MCP, marcadores de contexto o roles `<system>`, etc.).
  - **Similitud semántica vectorial:** Clasificar bloques sospechosos frente a un espacio de embeddings calibrado para instrucciones/prompts frente a constantes o mensajes de error habituales.
- **Registro de Hallazgos y Trazabilidad en el Grafo:**
  - Modelar advertencias de calidad o anti-patrones (`code_smell:hardcoded_prompt`) asociados al nodo del símbolo infractor en SQLite, accesibles desde `memory_trace` y el comando de drift/gobernanza.
- **Estrategias de Refactorización Asistida:**
  - Guiar a los agentes y desarrolladores para extraer prompts a recursos externos desacoplados:
    - Archivos Markdown dedicados (ej. `prompts/*.md`, `templates/*.md`) con interpolación de variables.
    - Catálogos estructurados en JSON/YAML (`prompts.json`) que faciliten versionado y gobernanza.
  - Ofrecer utilidades de referencia o resolución dinámica en tiempo de ejecución.
- **Superficie MCP y CLI de Calidad (`nxpl audit` / `memory_audit`):**
  - Evaluar la exposición de una herramienta MCP de auditoría que los agentes puedan ejecutar antes de cerrar sus tareas, validando que el código recién escrito respete las directivas arquitectónicas y no introduzca prompts hardcodeados.

### 4.8. Optimización de Eficiencia, Coste de Tokens y Calidad de Respuestas en Harnesses (Tool Steering & Payload Compactness) ✅ v0.7.5
A partir de la comparativa empírica de consumo y precisión de respuestas entre agentes para consultas de estado y arquitectura, se identificó un patrón de ineficiencia por sobre-uso de herramientas y dispersión de contexto (hasta +20% en tokens y degradación de frescura):

- **Enrutamiento por Intención en Directivas y Protocolos (`src/agent-integration.ts`, `src/server.ts`) — P4:**
  - Actualizar `buildAgentProtocolMarkdown` y las `instructions` del `McpServer` con una matriz clara de decisión completa y ejemplos concretos por escenario de benchmark.
  - Actualizar el hook `SessionStart` (`buildAntigravitySessionHookScript`) con una chuleta explícita de subcomandos CLI (`stats`, `drift`, `query --scope`, `trace --depth 1`) para evitar lecturas intermedias de `SKILL.md` o `--help`.
- **Desduplicación y Fidelidad de Decisiones (`src/ingest-docs.ts`, `src/episodes.ts`) — P3(a):**
  - Extraer en `parseAsDecisions` el ID original de la línea `* **Episodio:** \`decision:...\`` en `docs/decisions.md` para evitar duplicar nodos (`decision:<fecha>:<titulo>` frente a `decision:<timestamp>`) en `nodes` y `chunks`.
  - Purgar la saturación de fragmentos idénticos en las respuestas de `memory_trace` y `memory_query`.
- **Enriquecimiento Operativo de `memory_status` y `stats` (`src/server.ts`, `src/db.ts`) — P2:**
  - Incorporar en el payload de `memory_status` información viva y compacta del proyecto: rama Git activa, estado del árbol de trabajo (`dirty`), último commit (`HEAD`), versión en `package.json`, distribución de requisitos por estado (`done`, `draft`, `NEEDS_REVIEW`) y títulos de las últimas 3 decisiones registradas.
  - Resolver consultas de estado global en una única llamada MCP compacta sin necesidad de múltiples consultas suplementarias.
- **Compactación de Respuestas y Control de Verbosidad (`src/trace.ts`, `src/query.ts`, `src/server.ts`) — P3(b,c,d):**
  - Ajustar la profundidad por defecto de `memory_trace` a `depth: 1` y acotar menciones débiles (`via: "path-mention"` en `documents`) para eliminar respuestas de +250 líneas.
  - Exponer y documentar oficialmente `scope: "decision"` en el schema MCP de `memory_query`.
  - Añadir soporte de ordenación temporal (`sort: "recent" | "relevance"`) y flag `includeContent: false` en `memory_query` para recuperar listados de referencias ultraligeros (-80% tokens) antes de decidir qué fragmento inspeccionar en detalle.
   - Aclarar en el schema de `memory_trace` qué entidades son trazables (excluyendo manifiestos JSON como `package.json` para evitar consultas fallidas).

### 4.9. Routing Adaptativo y Memoria Activa por-Proyecto (Baseline-Driven Agent Steering) 🔄 v0.8.0+

Los benchmarks A/B con Herdr (Suite 3, sección 5.3 de [`AB-herdr-protocol-and-results.md`](./benchmarks/AB-herdr-protocol-and-results.md)) revelaron una divergencia sistemática: las operaciones de grafo profundo (`trace-entity`, `impact-refactor`) son **~100× más rápidas con MCP** (~240ms vs ~28s), pero las consultas documentales simples (`query-decisions`, `query-reqs`) son **más eficientes sin MCP** (menos llamadas, menor overhead de protocolo y handshake). Esto indica que la memoria activa debe adaptarse al perfil de cada proyecto, no aplicar una estrategia única.

#### Problema
La directiva genérica de "tool steering" actual (sección 4.8) asume un routing estático por tipo de consulta. En realidad, el rendimiento óptimo depende de:
- **Complejidad del grafo del proyecto**: repositorios con muchos nodos cruzados se benefician más de MCP para traza e impacto.
- **Patrón de acceso a decisiones/requisitos**: si los documentos son cortos (<50 líneas) y estructurados, la lectura directa es superior.
- **Coste percibido del handshake MCP**: cada sesión introduce latencia fija que penaliza tareas triviales.

#### Estrategia de implementación

- **Profiler de herramientas MCP (`src/mcp-profiler.ts`):**
  - Middleware no intrusivo que registre latencia, tool calls y resultado por tipo de operación en cada proyecto.
  - Almacenamiento incremental en SQLite (`mcp_profile_stats`: `operation_type`, `avg_latency_ms`, `calls_count`, `mcp_vs_direct_delta`).
  - Umbral configurable: cuando `avg_latency_ms` + overhead_handshake supera la alternativa directa, ajustar el routing.

- **Motor de routing adaptativo (`src/adaptive-routing.ts`):**
  - Clasificador binario (MCP vs. filesystem) entrenado con datos empíricos por-proyecto.
  - Reglas por defecto basadas en hallazgos P5/Suite 3:
    - **MCP:** `trace`, `path`, `drift`, `impact-analysis`, `dependency-graph`.
    - **Directo:** `read-document`, `list-decisions`, `query-single-file`, `grep-pattern`.
  - Capa de aprendizaje: el profiler recalibra las reglas periódicamente (cada 7 días o tras N operaciones).

- **Benchmark de calibración por-proyecto (`nxpl bench --calibrate`):**
  - Ejecuta 3-5 tareas representativas contra ambos brazos (MCP y directo) en un solo paso.
  - Genera `nexo-palace.config.json#bench.calibration` con umbral óptimo detectado.
  - Output: JSONL determinista integrable en `docs/episodes.jsonl`.

- **Generación de reglas de agente adaptadas:**
  - `buildAgentProtocolMarkdown()` inyecta el routing óptimo basado en el benchmark del proyecto, no una matriz genérica.
  - Las reglas incluyen un `AVISO CALIBRACION` con el perfil detectado (`grafo-denso`, `doc-centric`, `mixto`).
  - Soporte para actualización incremental sin regenerar todas las reglas existentes.

- **Documentación técnica:**
  - Especificación formal en `docs/specs/ADV-adaptive-routing.md`.
  - Hallazgo persistente vía `memory_record_decision` con tags `benchmark,routing,memory-active,adaptive-efficiency,per-project`.

### 4.10. Refinamiento Post-Benchmark `v0.7.5` (Decisiones en `trace`, Granularidad `taste` y Harness CommandCode) 🔄 v0.7.6 / v0.8.0+

Derivado de la auditoría A/B `v0.7.0` vs `v0.7.5` vs `no-mcp` ejecutada con 12 workers reales de `commandcode` en Herdr + suite determinista multi-proyecto (`nexo-palace`, `TSI_Project_G1`, `nuclear`), donde `v0.7.5` alcanzó **12/12 (100%) Ground Truth** y **-58.0% latencia (2.38× más rápido)** frente a `no-mcp`, se identificaron 3 mejoras concretas para el próximo bump:

- [ ] **4.10.1 — Preservar referencias de `docs/decisions.md` en `memory_trace` (`src/trace.ts`, `src/ingest-docs.ts`):**
  - El cap de P3 sobre aristas `path-mention` débiles (`origin: 'inferred'`) redujo el payload un `-39.2%` eliminando ruido como `CHANGELOG.md`, pero también filtró `docs/decisions.md` cuando solo menciona un archivo por ruta.
  - Marcar referencias originadas en `decisionsFile` (`docs/decisions.md`) como `origin: 'extracted'` (o conservar top-2 referencias de decisiones) manteniendo el filtrado de ruido en el resto de documentos.
- [ ] **4.10.2 — Granularidad por regla en `Confidence:` de `taste.md` (`src/taste-confidence.ts`, `src/ingest-docs.ts`, `src/query.ts`):**
  - Actualmente P1 calcula la confianza promedio del archivo completo (`+0.1050` con media `0.70`), por lo que en un mismo `taste.md` las reglas con `Confidence: 0.95` y `Confidence: 0.25` comparten el mismo score.
  - Fragmentar cada regla de `.commandcode/taste/*.md` en chunks/nodos independientes con su propia `confidence` en `meta` para rankear reglas de alta confianza por encima de tentativas.
- [ ] **4.10.3 — Prioridad de directivas MCP y detección de conflictos en harness CommandCode (`src/agent-integration.ts`):**
  - En Suite 2 E2E (`e2e-3-trace-impact`, `e2e-4-path-connect`), los workers `commandcode` hicieron `0` llamadas MCP pese a tener el servidor conectado, debido a que `.commandcode/taste/taste.md` contenía una regla contradictoria (`Confidence: 0.9` priorizando CLI sobre MCP) con mayor precedencia que `AGENTS.md`.
  - Ajustar `init-agent --harness commandcode` para emitir la matriz de Intent Routing en un canal de alta precedencia para CommandCode y emitir una advertencia explícita si detecta en `.commandcode/taste/taste.md` reglas que contradigan el uso de herramientas MCP de grafo profundo.

---

## 5. Visión a Largo Plazo (`v0.3.0+`)

- **Modo Watch / Ingesta incremental:** Reindexar automáticamente al guardar archivos (`chokidar` o `fs.watch`) sin lanzar `nxpl map` manualmente.
- **Análisis políglota:** Soporte AST más allá de TypeScript/JavaScript (Python, Go, Rust) mediante `tree-sitter`.
- **Visualizador web del grafo:** Comando `nxpl ui` que levante una vista interactiva local del grafo (Requisitos ↔ Código ↔ Tests ↔ Decisiones).
- **Más proveedores de embeddings:** Adaptadores nativos para OpenAI, Voyage o modelos ONNX embebidos sin servidor externo.
