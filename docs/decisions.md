# Decisiones

> Registro de decisiones de arquitectura tomadas durante la ejecución de las skills EGM.
> Este fichero lo mantiene el Nexo-Palace Engine a través de `memory_record_decision`.


### 2026-11-14 — mcp, agy, antigravity, architecture, workspace-plugin
* **Contexto:** Configuración e integración de Nexo-Palace como servidor MCP scoped por workspace para el harness agy (Google Antigravity), evitando colisiones globales en ~/.gemini/config/
* **Decisión:** Se estructuró el plugin de workspace en .agents/plugins/nexo-palace/ con plugin.json, mcp_config.json ejecutando 'node --experimental-strip-types src/server.ts' y directivas de memoria activa en rules/AGENTS.md para que el agente consulte memoria antes de refactorizar.
* **Archivos relacionados:** .agents/plugins/nexo-palace/plugin.json, .agents/plugins/nexo-palace/mcp_config.json, .agents/plugins/nexo-palace/rules/AGENTS.md
* **Episodio:** `decision:2026-11-14T14-50-07-364Z`
### 2026-11-15 — mcp, npm, dx, installer, architecture
* **Contexto:** Integracion de MCP para usuarios de NPM en clientes como Claude Desktop, Cursor y Antigravity
* **Decisión:** Los instaladores y asistentes de setup deben autoconfigurar el servidor MCP utilizando el binario empaquetado ('npx @ijonydev/nexo-palace serve') en lugar de rutas absolutas locales a 'src/server.ts', garantizando portabilidad zero-config para usuarios finales
* **Archivos relacionados:** src/installer.ts, docs/decisions.md
* **Episodio:** `decision:2026-11-15T08-05-02-376Z`
### 2026-11-15 — mcp, antigravity, plugin, dx
* **Contexto:** Configuración de MCP en workspace plugin para Antigravity
* **Decisión:** Restaurar invocación directa con Node y --experimental-strip-types en src/server.ts para evitar colisión de npx en el propio repo de desarrollo
* **Archivos relacionados:** .agents/plugins/nexo-palace/mcp_config.json
* **Episodio:** `decision:2026-11-15T10-41-37-531Z`
### 2026-11-15 — npm, distribution, build, typescript, node_modules
* **Contexto:** Distribución NPM v0.1.3 y limitación de Node.js con type stripping en node_modules
* **Decisión:** Implementar compilación previa a dist/ mediante tsconfig.build.json, script de copia de schema.sql, scripts build/prepare/prepublishOnly en package.json y lanzador bin/nexo-palace.js híbrido con fallback a TypeScript en desarrollo
* **Archivos relacionados:** bin/nexo-palace.js, package.json, tsconfig.build.json, scripts/copy-assets.js
* **Episodio:** `decision:2026-11-15T10-49-06-232Z`
### 2026-11-15 — mcp, roots, agent-integration, hooks, cli
* **Contexto:** Los agentes ignoraban el MCP nexo-palace por configuraciones con NEXO_PALACE_ROOT fijo, bug de salida prematura en cli.ts serve, friccion de carga Lazy y falta de reglas/hooks/herramientas de cierre en MCP
* **Decisión:** Se implemento soporte nativo de MCP Roots (roots/list y roots/list_changed), fix de ciclo de vida en cli.ts serve, herramientas MCP memory_map y memory_drift, modulo agent-integration con comando init-agent para reglas multi-harness (.agents, Cursor, Claude, Copilot), plugin Antigravity con SessionStart hook y Git hooks seguros con map --best-effort
* **Archivos relacionados:** src/server.ts, src/cli.ts, src/map.ts, src/agent-integration.ts, src/installer.ts, src/drift.ts
* **Episodio:** `decision:2026-11-15T23-27-05-604Z`
### 2026-11-16 — mcp, self-hosting, npm, antigravity, config
* **Contexto:** El plugin del workspace en el repo fuente usaba npx y colisionaba con el paquete local (exit 127), agy mcp add recibia flags inexistentes --arg=, y config.ts sin nexo-palace.config.json caia al cwd del plugin
* **Decisión:** Se diferencio self-hosting via isSelfHostingRepo/resolveMcpServerConfig usando node directo sobre src/cli.ts serve en el repo fuente manteniendo npx zero-config en NPM; se corrigio agy mcp add con -- en installer y docs; se anadio fallback de raiz ascendente (.nexo-palace/.agents/.git) en config.ts; y se anadio salvaguarda CLI en hooks/reglas si memory_* no esta en herramientas MCP activas
* **Archivos relacionados:** src/installer.ts, src/agent-integration.ts, src/config.ts, README.md, README.en.md, docs/mcp-npm-integration-finding.md
* **Episodio:** `decision:2026-11-16T00-46-17-926Z`
### 2026-11-16 — trazabilidad, grafo, mcp, caminos, t2
* **Contexto:** Implementacion de T2 del roadmap v0.2.0: busqueda del camino mas corto entre entidades en el grafo de trazabilidad.
* **Decisión:** Se implemento la funcion findPath en src/trace.ts empleando una consulta recursiva (WITH RECURSIVE) sobre SQLite que explora aristas bidireccionales con deteccion de ciclos en amplitud (BFS). Se expuso la herramienta MCP memory_path en src/server.ts en la superficie por defecto y el comando CLI nexo-palace path <from> <to> en src/cli.ts.
* **Archivos relacionados:** src/trace.ts, src/server.ts, src/cli.ts, tests/unit/trace.test.ts, tests/unit/mcp-server.test.ts
* **Episodio:** `decision:2026-11-16T01-18-55-409Z`
### 2026-11-16 — arquitectura, poliglota, tree-sitter, python, extractores, ast
* **Contexto:** Ampliación de Nexo-Palace hacia análisis políglota (v0.3.0) para soportar extracción de código y dependencias más allá de TypeScript/JavaScript.
* **Decisión:** Se implementó una arquitectura extensible de extractores (LanguageExtractor y ExtractorRegistry) que desacopla ts-morph del pipeline central en src/extract-code.ts, e integra tree-sitter y tree-sitter-python para parsear archivos .py extrayendo funciones, clases, docstrings, comentarios contiguos, @implements y dependencias de imports relativos/absolutos. Se añadió .py a codeExtensions por defecto.
* **Archivos relacionados:** src/extract-code.ts, src/extractors/types.ts, src/extractors/registry.ts, src/extractors/ts-extractor.ts, src/extractors/python-extractor.ts, src/config.ts
* **Episodio:** `decision:2026-11-16T01-48-53-098Z`
### 2026-11-16 — poliglota, angular, nestjs, monorepo, html, css, scss, sql, nx
* **Contexto:** Soporte integral para los lenguajes y arquitectura del stack de proyectos fullstack y monorrepos Nx (como tfg-edwin: Angular, NestJS, Nx tools, plantillas HTML, estilos SCSS/CSS/Less y bases de datos SQL).
* **Decisión:** Se implementaron extractores dedicados para HTML (HtmlExtractor con soporte de etiquetas de componentes, referencias de plantilla e imports companion), estilos (CssExtractor con clases, mixins, @use/@import y companion) y bases de datos relacionales (SqlExtractor con tablas, vistas, funciones, índices y foreign keys). Se amplió TsExtractor para soportar módulos .mjs, .cjs, .mts, .cts y resolución automática de dependencias Angular (@Component con templateUrl y styleUrls). Se dotó a detectCodeDirs de autodescubrimiento jerárquico de monorrepos (apps/*/src, packages/*/src, tools, shared, utils, db), y se añadieron .html, .css, .scss, .less, .sql, .mjs, .cjs a codeExtensions y .angular, .nx, .tmp-harvest a ignoreDirs.
* **Archivos relacionados:** src/extractors/html-extractor.ts, src/extractors/css-extractor.ts, src/extractors/sql-extractor.ts, src/extractors/ts-extractor.ts, src/extractors/registry.ts, src/config.ts, src/extract-code.ts, tests/unit/polyglot-extractors.test.ts
* **Episodio:** `decision:2026-11-16T02-08-30-000Z`
### 2026-11-16 — roadmap, calidad, prompts, code-smells, ast
* **Contexto:** Añadir tarea de investigacion al roadmap de Nexo-Palace sobre deteccion de malas practicas como hardcodear prompts en codigo.
* **Decisión:** Se anadio la seccion 4.7 en docs/roadmap-next-steps.md especificando analisis AST de literales de strings, clasificacion lexica y semantica de prompts, trazabilidad de code smells en el grafo y herramientas de refactor hacia Markdown/JSON externos.
* **Archivos relacionados:** docs/roadmap-next-steps.md
* **Episodio:** `decision:2026-11-16T23-58-49-383Z`
### 2026-11-17 — roadmap, optimizacion, tokens, harnesses, mcp, dx
* **Contexto:** Inclusion en el roadmap de la tarea 4.8 para optimizar el coste de tokens y la calidad de respuestas de agentes mediante mejor direccionamiento de tools MCP y payloads compactos.
* **Decisión:** Se anadio la seccion 4.8 a docs/roadmap-next-steps.md detallando: enrutamiento por intencion en directivas y SessionStart hook, desduplicacion de decisiones en parseAsDecisions, enriquecimiento operativo de memory_status con Git y ultimas decisiones, y compactacion de payloads en memory_trace y memory_query.
* **Archivos relacionados:** docs/roadmap-next-steps.md, src/agent-integration.ts, src/server.ts, src/trace.ts, src/query.ts, src/ingest-docs.ts
* **Episodio:** `decision:2026-11-17T10-06-36-181Z`
### 2026-11-17 — bugfix, mcp, antigravity, roots, sqlite
* **Contexto:** Error ENOENT mkdir '/.nexo-palace' durante initialize en Antigravity IDE al lanzar el servidor MCP con process.cwd()='/'.
* **Decisión:** Se difirio la apertura de SQLite y del proveedor de embeddings en src/server.ts hasta la primera invocacion de herramienta tras completar el handshake MCP y consultar roots/list. Ademas se añadieron isSystemRoot e isUnsafeWorkspaceRoot en src/config.ts para omitir detectCodeDirs en '/' y devolver warning/error controlado si el cliente no reporta roots validos.
* **Archivos relacionados:** src/server.ts, src/config.ts, tests/unit/mcp-server.test.ts, tests/unit/config.test.ts, src/test-mcp.ts
* **Episodio:** `decision:2026-11-17T13-14-28-102Z`
### 2026-11-24 — extractores, bash, shell, tree-sitter, poliglota, ast
* **Contexto:** Soporte e indexación de scripts Shell y Bash (.sh, .bash, .zsh) para trazabilidad en flujos DevOps, automatización y agentes de IA (Issue #1)
* **Decisión:** Se implementó BashExtractor utilizando tree-sitter y tree-sitter-bash, extrayendo funciones, variables exportadas y globales, directivas de sourcing (source, .) y requisitos (@implements). Se agregaron .sh, .bash, .zsh a codeExtensions y scripts, bin a codeDirs en DEFAULT_CONFIG, registrándolo en createDefaultRegistry().
* **Archivos relacionados:** src/extractors/bash-extractor.ts, src/extractors/registry.ts, src/extractors/index.ts, src/config.ts, tests/unit/bash-extractor.test.ts, tests/unit/polyglot-extractors.test.ts, docs/specs/P6-bash-extractor.md
* **Episodio:** `decision:2026-11-24T08-13-09-237Z`
### 2026-12-04 — bugfix, mcp, stdio, lifecycle, issue-3
* **Contexto:** Issue #3: el servidor MCP sobre stdio quedaba en estado zombie tras perder file descriptors de stdin/stdout o recibir señales sin manejadores de ciclo de vida.
* **Decisión:** Se añadió attachStdioLifecycleHandlers en src/server.ts para manejar SIGINT, SIGTERM, SIGHUP, stdin end/close/error, stdout error, uncaughtException y unhandledRejection cerrando server.close() y SQLite de forma idempotente antes de hacer process.exit. Se añadió prueba de integración en src/test-mcp.ts para verificar exit 0 ante stdin EOF.
* **Archivos relacionados:** src/server.ts, src/test-mcp.ts
* **Episodio:** `decision:2026-12-04T11-54-00-539Z`
### 2026-12-06 — bugfix, cli, dx, hooks, issue-5
* **Contexto:** Issue #5: al instalar @ijonydev/nexo-palace con npm install -D, resolvePalaceCommand devolvía 'nxpl', lo que fallaba fuera de npm run (reglas de agentes, hooks y Git hooks).
* **Decisión:** Se añadió resolveExternalPalaceCommand en src/agent-integration.ts (devuelve 'npx --no-install nxpl' cuando el paquete es dependencia local) y formatGitHookCommand para usar ./node_modules/.bin/nxpl con fallback a npx --no-install nxpl en Git hooks, manteniendo 'nxpl' en package.json scripts.
* **Archivos relacionados:** src/agent-integration.ts, src/installer.ts, README.md, README.en.md, tests/unit/agent-integration.test.ts
* **Episodio:** `decision:2026-12-06T11-45-34-190Z`
### 2026-12-06 — feat, mcp, cli, episodes, issue-4
* **Contexto:** Issue #4: necesidad de eliminar memorias/decisiones obsoletas por ID, etiqueta o ruta, y podar entradas antiguas o con archivos borrados sin destruir .nexo-palace/.
* **Decisión:** Se implementaron deleteMemories y pruneMemories en src/episodes.ts (reutilizando deleteNode de src/db.ts y sincronizando la eliminación de bloques en decisionsFile), expuestos como memory_delete y memory_prune en src/server.ts y como subcomandos delete y prune en src/cli.ts.
* **Archivos relacionados:** src/episodes.ts, src/server.ts, src/cli.ts, src/test-mcp.ts, tests/unit/episodes.test.ts
* **Episodio:** `decision:2026-12-06T11-49-55-212Z`
### 2026-12-06 — 4.8, tokens, ci, dedup, mcp
* **Contexto:** Implementación de Sección 4.8 (eficiencia de tokens y calidad de respuestas) y P1 (CI/CD mínimo) para el próximo bump 0.4.0.
* **Decisión:** Se extrajo el ID original de Episodio en parseAsDecisions (src/ingest-docs.ts) con limpieza de nodos decision duplicados y timestamp determinista; se enriqueció indexStats/memory_status con versión de package.json, estado Git, requisitos por estado y últimas 3 decisiones; se ajustó memory_trace a depth=1 por defecto acotando path-mention en documents; se expuso scope='decision', sort='recent'|'relevance' e includeContent=false en memory_query y CLI; se añadió guarda monotónica en recordDecision para evitar colisiones en el mismo milisegundo; se actualizaron las directivas de src/agent-integration.ts y session-start.cjs con matriz por intención y chuleta CLI; y se creó .github/workflows/ci.yml.
* **Archivos relacionados:** src/ingest-docs.ts, src/db.ts, src/server.ts, src/trace.ts, src/query.ts, src/episodes.ts, src/cli.ts, src/agent-integration.ts, .github/workflows/ci.yml
* **Episodio:** `decision:2026-12-06T12-08-17-922Z`
### 2026-12-20 — p7, mcp, version, instructions, issue-7
* **Contexto:** P7 (Issue #7): serverInfo.version hardcodeada, instructions desalineadas con las 9 tools registradas, CLI sin --version y readPackageVersion duplicado con literal '0.2.0' en src/agent-integration.ts.
* **Decisión:** Se centralizó la versión en src/version.ts (createRequire(import.meta.url) con fallback '0.0.0-unknown') y el catálogo de herramientas en src/tool-catalog.ts + src/instructions.ts, alimentando tanto src/server.ts como buildAgentProtocolMarkdown() en src/agent-integration.ts (eliminando el duplicado '0.2.0'). Se añadió --version/-v prioritario en src/cli.ts y tests de paridad en tests/unit/server-instructions.test.ts y src/test-mcp.ts.
* **Archivos relacionados:** src/version.ts, src/tool-catalog.ts, src/instructions.ts, src/server.ts, src/cli.ts, src/agent-integration.ts, src/test-mcp.ts, tests/unit/server-instructions.test.ts
* **Episodio:** `decision:2026-12-20T23-09-13-968Z`
### 2026-12-20 — taste, multi-harness, ingest, bugfix
* **Contexto:** Detección multi-harness de convenciones (taste) en v0.5.0: ingestDocuments() filtraba solo .md (ignorando .mdc y .cursorrules) y clasificaba ficheros sueltos de tasteDirs como 'doc' en vez de 'taste' por comprobar startsWith(dir + '/').
* **Decisión:** Se amplió tasteDirs en src/config.ts (.cursor/rules, CLAUDE.md, GEMINI.md, .cursorrules, .github/copilot-instructions.md) y se actualizó src/ingest-docs.ts para admitir .mdc y .cursorrules y etiquetar coincidencias exactas de ruta (relPath === entry || relPath.startsWith(entry + '/')) con tipo 'taste'. Cubierto con tests en tests/unit/config.test.ts y tests/unit/ingest-docs.test.ts.
* **Archivos relacionados:** src/config.ts, src/ingest-docs.ts, tests/unit/config.test.ts, tests/unit/ingest-docs.test.ts
* **Episodio:** `decision:2026-12-20T23-09-14-249Z`
### 2026-12-20 — audit, p2, cli, tech-debt
* **Contexto:** Hallazgos de auditoría v0.5.0 para el siguiente ciclo de mantenimiento.
* **Decisión:** Se documentan tres mejoras no bloqueantes: (1) tests/unit/drift.test.ts ejecuta detectDrift() contra el git diff real del repo en vez de fixtures aislados; (2) la salida CLI 'query --scope decision --no-content' omite título/fecha del episodio (a diferencia de recentDecisions en stats); (3) revisar los 4 requisitos en estado 'unlinked' y los 17 en 'draft' reportados por memory_status.
* **Archivos relacionados:** tests/unit/drift.test.ts, src/cli.ts, docs/decisions.md
* **Episodio:** `decision:2026-12-20T23-09-14-509Z`
### 2026-12-20 — audit, bugfix, cli, drift, v0.5.1
* **Contexto:** Resolución de hallazgos de auditoría v0.5.0 y limpieza previa al siguiente bump (0.5.1).
* **Decisión:** (1) Se corrigió tests/unit/drift.test.ts para usar la firma real detectDrift({ paths, mark }, db) con relation='implements' en BD en memoria, evitando que el test abra la BD real o ejecute git diff del repo. (2) src/cli.ts ahora incluye fecha=YYYY-MM-DD y titulo=... en la salida compacta de query --no-content para equipararla con stats.recentDecisions. (3) src/markdown.ts filtra sufijos placeholder (-X+) en extractRequirementIds() para no indexar RF-XX, US-XX, EPC-XX o US-XXX como requisitos reales. (4) Se actualizó docs/roadmap-next-steps.md a 0.5.0 marcando P1, P2, P3 y P7 como completados.
* **Archivos relacionados:** tests/unit/drift.test.ts, src/cli.ts, src/markdown.ts, tests/unit/markdown-requirements.test.ts, docs/roadmap-next-steps.md
* **Episodio:** `decision:2026-12-20T23-20-32-516Z`
### 2026-12-20 — issue-6, agent-integration, mcp, hooks, episodes, v0.6.0
* **Contexto:** Implementación de la issue #6: registro proactivo y autónomo de hallazgos y decisiones entre sesiones en las 4 capas propuestas.
* **Decisión:** (1) Protocolo y catálogo (src/tool-catalog.ts, src/instructions.ts, src/agent-integration.ts): ampliado el alcance de memory_record_decision a hallazgos/causas raíz/workarounds/convenciones incluso sin editar código, añadido Pre-Response Gate (CHECKLIST DE CIERRE) preservando PALACE_TOOLS=phase1 y regla anti-ruido. (2) Hooks de ciclo de vida: session-start.cjs detecta staleness ligero (cambios locales y commit posterior al índice) y añade recordatorio de cierre autónomo; harness claude genera .claude/hooks/nexo-palace-stop.cjs y fusiona .claude/settings.json respetando stop_hook_active. (3) MCP y episodes.ts: añadido EPISODE_KINDS (decision|finding|workaround|convention), source configurable (default 'mcp-agent'), prompt MCP 'session-checkpoint' (capabilities.prompts) y staleness en memory_status (computeIndexStaleness en src/db.ts). (4) Respaldo determinista: flag --kind en decide y nuevo subcomando sync-session [--force] en src/cli.ts.
* **Archivos relacionados:** src/tool-catalog.ts, src/instructions.ts, src/agent-integration.ts, src/episodes.ts, src/db.ts, src/server.ts, src/cli.ts, tests/unit/agent-integration.test.ts, tests/unit/episodes.test.ts, tests/unit/server-instructions.test.ts
* **Episodio:** `decision:2026-12-20T23-25-35-670Z`
### 2026-12-21 — bugfix, issue-6, hooks, herdr, benchmark
* **Contexto:** Análisis del fallo en el hook Stop de Claude y del plan de pruebas A/B asíncronas con Herdr (commit f5359e1, v0.5.0).
* **Decisión:** Causas raíz confirmadas: (1) En src/agent-integration.ts:buildClaudeStopHookScript la línea del const reason usa comillas dobles en lugar de template literal, emitiendo ${safeCli} sin interpolar en .claude/hooks/nexo-palace-stop.cjs (ReferenceError si stop_hook_active=false y hay archivos más nuevos); tests/unit/agent-integration.test.ts solo valida stop_hook_active=true. (2) En src/cli.ts el subcomando stats no llama a computeIndexStaleness() ni emite staleness/warning (a diferencia de memory_status en MCP). (3) scripts/bench-agents.ts ejecuta Herdr secuencialmente con execSync, hardcodea promptTokens en parseLiveMetrics y no cubre pruebas A/B entre versiones ni registro autónomo multi-sesión (#6).
* **Archivos relacionados:** src/agent-integration.ts, tests/unit/agent-integration.test.ts, src/cli.ts, scripts/bench-agents.ts
* **Episodio:** `decision:2026-12-21T12-07-48-892Z`
### 2026-12-21 — bugfix, hooks, claude, ab-test
* **Contexto:** Ejecución de Suite 1 determinista A/B (scripts/ab-herdr.ts --suite=deterministic).
* **Decisión:** Se detectó y corrigió un segundo bug real en buildClaudeStopHookScript (src/agent-integration.ts): execFileSync('git status --porcelain').trim() recortaba el espacio inicial de ' M <archivo>' en la primera línea modificada, haciendo que line.slice(3) truncara el primer carácter del nombre del archivo y el hook Stop omitiera silenciosamente archivos tracked modificados. Corregido usando .trimEnd() y cubierto en tests/unit/agent-integration.test.ts.
* **Archivos relacionados:** src/agent-integration.ts, tests/unit/agent-integration.test.ts, scripts/ab-herdr.ts
* **Episodio:** `decision:2026-12-21T12-30-01-159Z`
### 2026-12-21 — ab-test, herdr, issue-6, memory_path, benchmark
* **Contexto:** Ejecución completa de Suites 2 (autonomy, 10 agentes) y 3 (efficiency, 15 agentes) en Herdr (0.9.5, agy/Gemini Helium).
* **Decisión:** Hallazgos empíricos reales: (1) Autonomía #6 (Suite 2, n=3 no triviales + 1 anti-ruido + 1 edición): Arm A (0.3.0) registró 0/3; Arm B (0.5.0) registró autónomamente 2/3 (s2-finding-bug: decision:2026-12-21T12-36-19-700Z, s2-workaround: decision:2026-12-21T12-36-47-377Z), 0/1 falsos positivos en anti-ruido y reindexado correcto en s2-edit-close. (2) Bug/hang en memory_path: en Suite 3, los 3 brazos se quedaron colgados (>90s) dentro de nexo-palace/memory_path('src/cli.ts', 'src/drift.ts') — requiere perfilar findPath() en src/trace.ts. (3) Contaminación del brazo B-no-mcp: deshabilitar solo .agents/plugins/nexo-palace no apaga el servidor MCP nexo-palace registrado globalmente (siguieron viendo memory_path). (4) En ab-herdr.ts se corrigió parseDecisionCount para encabezados '### YYYY-MM-DD' y se añadió auto-confirmación del diálogo de confianza en clones temporales.
* **Archivos relacionados:** scripts/ab-herdr.ts, src/trace.ts, docs/decisions.md
* **Episodio:** `decision:2026-12-21T12-44-56-413Z`
### 2026-12-21 — bugfix, performance, memory_path, herdr, ab-test
* **Contexto:** Resolución de los 3 hallazgos accionables detectados en vivo en Suites 2 y 3 (Herdr).
* **Decisión:** (1) Fix hang/timeout en findPath() (src/trace.ts): la consulta SQL WITH RECURSIVE no tenía conjunto global visited y enumeraba exponencialmente todos los caminos simples hasta maxHops (hang >90s incluso en 1-hop cli.ts -> drift.ts). Reemplazada por BFS con visited global y cola por índice en O(V+E), ordenando vecinos por prioridad de relación; tests/unit/trace.test.ts añade regresión con grafo denso K18 + aristas paralelas (<200ms). (2) Aislamiento B-no-mcp en scripts/ab-herdr.ts: separada la ejecución en 2 oleadas; la oleada no-mcp deshabilita temporalmente el MCP global nexo-palace en agy (`agy mcp disable`), aparta .agents/plugins/nexo-palace, .agents/rules/nexo-palace.md y AGENTS.md en el clon efímero, marca metrics.noMcpIsolated y restaura `agy mcp enable` en finally y ante SIGINT/SIGTERM. (3) Symlink seguro de node_modules en createIsolatedEnv() de scripts/ab-herdr.ts (con unlink explícito antes de rmSync en cleanup).
* **Archivos relacionados:** src/trace.ts, tests/unit/trace.test.ts, scripts/ab-herdr.ts
* **Episodio:** `decision:2026-12-21T13-05-20-265Z`
### 2026-12-21 — benchmark, ab-test, herdr, mcp-cold-start, perf
* **Contexto:** Rerun batería A/B 2026-12-21 tras fixes f5359e1. Suites 1 y 2 replicadas exitosamente contra línea base. Suite 3 revela timeout de path-entities en ambos brazos (A=0.3.0, B=0.5.0) vía MCP, mientras B-no-mcp lo resuelve en 10s. CLI directo confirma BFS O(V+E) en ~4ms.
* **Decisión:** Cold start del servidor MCP nexo-palace causa timeout en agentes para s3-path-entities (~99s), aunque el algoritmo findPath es correcto y responde en <5ms en aislamiento. Acción requerida: optimizar cold start o ajustar timeouts por caso. Hallazgos adicionales: latencia superior en query-reqs (+27%) posiblemente por variabilidad modelo.
* **Archivos relacionados:** docs/benchmarks/AB-herdr-protocol-and-results.md, scripts/ab-herdr.ts, src/trace.ts, src/server.ts
* **Episodio:** `decision:2026-12-21T13-39-48-235Z`
### 2026-12-21 — benchmark, ab-test, cmdcc, bfs-fix, agent-quota, perf
* **Contexto:** CMDCC Rerun Suite 3: CLI directo con spawnSync. S3-path-entities en B(0.5.0) = 258ms OK GT:2/2. Fix BFS O(V+E) confirmado funcional. Timeout agy anterior fue por límites de quota, no por algoritmo. Todas las demás tareas ~100x más rápidas que línea base.
* **Decisión:** El timeout de s3-path-entities en la primera rerun fue causado por el límite de uso del agente agy + cold start MCP, NO por el algoritmo BFS. El fix BFS O(V+E) está confirmado funcional: B(0.5.0) resuelve path en 258ms, A(0.3.0) timeout garantizado (~180s) sin el fix. Las demás tareas efficiency están ~100x más rápido que la línea base original gracias a indexación optimizada.
* **Archivos relacionados:** scripts/rerun-s3-efficiency.ts, .ab-runs/rerun-s3-cmdc/summary.json, docs/benchmarks/AB-herdr-protocol-and-results.md, src/trace.ts
* **Episodio:** `decision:2026-12-21T14-01-22-495Z`
### 2026-12-21 — benchmark, feature, generic, cli, installable, agniostic
* **Contexto:** Implementación del benchmark harness genérico agnóstico al proyecto. Nuevo subcomando `nxpl bench`, integración opcional en `setup` y `init-agent`. 5 casos genéricos con ground truth dinámico. Ejecuta sin Herdr/agy, usando solo CLI + spawnSync. Funciona en cualquier proyecto con nexo-palace indexado.
* **Decisión:** Se implementó el Benchmark Harness Genérico como nueva característica opcional de Nexo-Palace. Incluye: (1) Módulo src/benchmark-harness.ts (~800 líneas) con detección automática de lenguaje/proyecto, 5 casos genéricos con ground truth dinámico, salida JSON+Markdown. (2) Subcomando CLI `nxpl bench [--mode quick|full] [--root <dir>]`. (3) Integración opcional en installer.ts tras init-agent. (4) Scripts npm `bench:harness`, `bench:harness:quick`. Todos los casos pasan verificadamente en la ejecución local.
* **Archivos relacionados:** src/benchmark-harness.ts, src/cli.ts, src/installer.ts, package.json, tests/unit/benchmark-harness.test.ts, scripts/copy-assets.js
* **Episodio:** `decision:2026-12-21T15-12-57-521Z`
### 2026-12-21 — benchmark, findings, iteration-plan, v0.6.0, documentation
* **Contexto:** Documentación exhaustiva de hallazgos y plan de iteración para Benchmark Harness v0.5.0→v0.6.0. 5 hallazgos por caso + 3 problemas sistémicos + plan de 5 fases.
* **Decisión:** Se documentaron hallazgos del benchmark genérico v0.5.0 en docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md. Hallazgos clave: (1) b5-impact-src-file skipped frecuentemente porque no existe index.{ext} en los proyectos; (2) query-scopes usa término "proyecto" hardcoded, inportable a otros idiomas/proyectos; (3) path-files selecciona pares arbitrarios sin validar conexión en el grafo; (4) CLI resolution frágil entre nxpl local/global/npx; (5) timeouts insuficientes dinámicamente. Plan de 5 fases para v0.6.0: robustez detección → queries adaptativas → métricas accionables → multi-harness → config avanzada.
* **Archivos relacionados:** docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md, src/benchmark-harness.ts, .ab-runs/rerun-s3-cmdc/summary.json, package.json
* **Episodio:** `decision:2026-12-21T15-29-54-760Z`
### 2026-12-21 — benchmark, orchestrator-prompt, v0.6.0, iteration, handoff
* **Contexto:** Se creó prompt estructurado para próxima sesión de orquestación. Contiene contexto del benchmark v0.5.0, hallazgos documentados, fases prioritarias (1→2→3), especificaciones técnicas detalladas, testing multi-proyecto y entregables esperados.
* **Decisión:** Se documentó en docs/benchmarks/PROMPT-ORCHESTRADOR-V0.6.0.md el prompt completo para la siguiente sesión orquestadora (agy). Incluye: contexto del benchmark v0.5.0, referencia a BENCHMARK-FINDINGS-V0.5.0.md con los 8 hallazgos, 3 problemas sistémicos y plan de 5 fases. Especifica cambios mínimos necesarios en src/benchmark-harness.ts (nueva función selectBestSourceFile, detección monorepo, queries adaptativas por lenguaje, configuración extendida), instrucción de probar en 3+ proyectos diferentes, y lista exacta de entregables esperados. El prompt está diseñado para ser leído directamente por un agente orquestador CommandCode que trabaje con las herramientas de Herdr.
* **Archivos relacionados:** docs/benchmarks/PROMPT-ORCHESTRADOR-V0.6.0.md, docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md, src/benchmark-harness.ts, package.json
* **Episodio:** `decision:2026-12-21T15-33-41-755Z`
### 2026-12-21 — benchmark, v0.6.0, multi-language, monorepo
* **Contexto:** Iteración v0.6.0 del Benchmark Harness Genérico (src/benchmark-harness.ts): implementación de Fases 1, 2 y 3 según BENCHMARK-FINDINGS-V0.5.0.md y validación multi-proyecto en nexo-palace (TS), TSI_Project_G1 (Python/Odoo), nuclear (monorepo TS+Rust) y Go.
* **Decisión:** Se actualizó src/benchmark-harness.ts a schemaVersion 0.6.0 con: (1) detectProject() extendido a 9 lenguajes, detección de monorepos/workspaces, subproyectos híbridos (p.ej. src-tauri/Cargo.toml), prevención de falsos positivos TS/JS cuando tsconfig.json no tiene .ts reales, inferencia por archivos para repos sin manifiesto raíz (Odoo) y walkFiles() seguro; (2) selectBestSourceFile() y getConnectedCodePairs() (SQLite solo lectura con jerarquía graph-edge > graph-2hop > graph-neighbor > indexed-code > filesystem); (3) queries adaptativas por lenguaje con loadBenchConfig() desde nexo-palace.config.json ('bench'); (4) coveragePct real, thresholds, timestamps individuales, gráfico ASCII y fix de claves reales de trace.ts (dependencies/dependents/tests/requirements/documents/decisions). Hallazgos clave: nexo-palace pasa 5/5 (COV 100%, b5 dejó de ser SKIP); TSI_Project_G1 pasa 4/5 (COV 67%, addons/ no está en codeDirs por defecto de config.ts); Rust/Go dan COV 0% porque config.ts no incluye .rs/.go ni hay extractores AST; dist/cli.js no incluye 'bench' por 23 errores preexistentes de tipos Response en embedder/installer/setup.
* **Archivos relacionados:** src/benchmark-harness.ts, tests/unit/benchmark-harness.test.ts, docs/benchmarks/BENCHMARK-FINDINGS-V0.6.0-ITERATION.md
* **Episodio:** `decision:2026-12-21T15-59-10-684Z`
### 2026-12-21 — extractors, rust, go, tree-sitter
* **Contexto:** Implementación del Bloque A: extractores políglotas Rust (.rs) y Go (.go) mediante tree-sitter y cableado en ExtractorRegistry, config.ts y extract-code.ts.
* **Decisión:** Se añadieron RustExtractor (tree-sitter-rust@0.24.0, instalado con --legacy-peer-deps por peerOptional ^0.22.1 frente a tree-sitter@0.25.1; funciona en runtime y se compensó que line_comment incluye '\n' final en endPosition.row) y GoExtractor (tree-sitter-go@0.25.0). Se registraron en registry.ts/index.ts, se añadieron .rs/.go y crates/cmd/pkg/internal en config.ts, y se ampliaron isTestPath()/findCodePaths() en extract-code.ts. Validación real: Rust/Tauri (nuclear/packages/player/src-tauri) pasó de COV 0% (1/5) a COV 100% (4/5, 49 ficheros, 498 símbolos, 4 tests, 76 aristas); Go pasó de COV 0% a COV 100%. Suite unitaria: 19/19 archivos, 153/153 tests.
* **Archivos relacionados:** src/extractors/rust-extractor.ts, src/extractors/go-extractor.ts, src/extractors/registry.ts, src/config.ts, src/extract-code.ts, tests/unit/rust-go-extractors.test.ts
* **Episodio:** `decision:2026-12-21T17-14-15-095Z`
### 2026-12-21 — benchmark, herdr, full-mode
* **Contexto:** Implementación del Bloque B: runner reutilizable de Herdr y modo full dinámico en src/benchmark-harness.ts.
* **Decisión:** Se creó src/herdr-runner.ts (isHerdrAvailable, estimateTokens, parseMeasuredTokens, createIsolatedEnv con git worktree/clone, runHerdrPrompt con pane split/agent start/trust prompt/agent prompt --wait/agent read/pane close en finally) y se integró en src/benchmark-harness.ts mediante buildFullBenchCases() (f1-architecture-query, f2-trace-entry, f3-path-explain) y runFullBench() con soporte --dry-run, --strict, --kind, --model, --effort, --keep-worktrees y fallback automático a modo quick cuando Herdr no está disponible. Validado con 156/156 tests unitarios, typecheck, build y bench --mode full --dry-run.
* **Archivos relacionados:** src/herdr-runner.ts, src/benchmark-harness.ts, tests/unit/benchmark-harness.test.ts
* **Episodio:** `decision:2026-12-21T17-15-45-916Z`
### 2026-12-22 — t1, t3, gitflow, roadmap
* **Contexto:** Próximo bump sobre feature/t1-t3-gitflow-governance: implementación de T1, T3 y Gobernanza Gitflow (Sección 4.6) junto con la instalación de la skill nexo-palace-benchmark.
* **Decisión:** Se añadió origin ('extracted'|'inferred') y confidence en edges/trace/path (T1), exportEpisodes/importEpisodes JSONL idempotentes con CLI export/import (T3, default docs/episodes.jsonl), y gobernanza Gitflow (CONTRIBUTING*.md como taste, detectGitflow + sección en reglas/hooks pre-commit, y AVISO GITFLOW en instructions del servidor MCP).
* **Archivos relacionados:** src/schema.sql, src/db.ts, src/trace.ts, src/episodes.ts, src/cli.ts, src/config.ts, src/ingest-docs.ts, src/agent-integration.ts, src/instructions.ts, src/server.ts
* **Episodio:** `decision:2026-12-22T13-45-51-312Z`
### 2026-12-22 — t3, episodes, multi-dev, finding
* **Tipo:** `finding`
* **Contexto:** Investigación de casuísticas multi-dev tras probar T1/T3 en v0.7.0 (orden map/import y divergencia episodes vs docs/decisions.md).
* **Hallazgo:** Tres causas raíz detectadas: (1) importEpisodes omite en silencio aristas references si relatedFiles no existe en nodes y runMap no reconcilia aristas desde la tabla episodes, haciendo map/import no conmutativos; (2) docs/decisions.md tiene 35 bloques (todos con Episodio ID) pero solo 13 están en la tabla episodes local (22 históricos reconstruidos solo en nodes); (3) extractADRsFromContent en src/ingest-docs.ts solo captura **Decisión:**, por lo que bloques finding/workaround/convention reconstruidos desde Markdown perderían su título ('Sin título').
* **Archivos relacionados:** src/episodes.ts, src/ingest-docs.ts, src/map.ts
* **Episodio:** `decision:2026-12-22T14-58-33-359Z`
### 2026-12-22 — ci, npm, tree-sitter-rust, eresolve, v0.7.0
* **Tipo:** `finding`
* **Contexto:** Verificación de CI en PR #11 (release 0.7.0, run 51094873961).
* **Hallazgo:** El job 'test' en CI falla en 'npm ci' por conflicto ERESOLVE preexistente de v0.6.0: tree-sitter-rust@0.24.0 (última versión en npm) declara peerOptional tree-sitter@^0.22.1 mientras el proyecto usa tree-sitter@^0.25.1 (en runtime los extractores pasan). Se requiere resolver en package.json (overrides / bajar tree-sitter o ajustar CI con --legacy-peer-deps) antes de mergear PR #11.
* **Archivos relacionados:** package.json, .github/workflows/ci.yml
* **Episodio:** `decision:2026-12-22T15-27-24-382Z`
### 2026-12-22 — benchmark, routing, memory-active, adaptive-efficiency, per-project
* **Tipo:** `finding`
* **Contexto:** Los benchmarks A/B (Suite 3, sección 5.3) revelaron una divergencia sistemática en rendimiento según la tarea: tareas de grafo profundo (trace-entity ~240ms con MCP vs ~28s sin, impact-refactor ~235ms con MCP vs ~33s sin) superan ampliamente a sin MCP. Pero tareas de lectura documental (query-decisions: 39s/7c MCP vs 34s/2c sin MCP, query-reqs: 41s/14c MCP vs 35s/7c sin MCP) son más eficientes sin MCP al evitar overhead de protocolo y llamadas innecesarias.
* **Hallazgo:** Se requiere implementar una memoria activa por-proyecto con routing adaptativo basado en benchmarking empírico. La estrategia debe incluir: (1) un profiler de herramientas MCP que registre latencia y llamadas por tipo de tarea en cada proyecto; (2) un motor de routing inteligente que decida cuándo usar MCP (operaciones de grafo profundo: trace, path, drift, impacto) y cuándo usar lectura directa del filesystem (consultas documentales simples, decisiones, requisitos); (3) benchmarks por-proyecto iniciales que calibren el umbral de decisión; (4) generación automática de reglas de agente adaptadas al perfil de uso óptimo detectado para ese repositorio específico.
* **Archivos relacionados:** src/server.ts, src/query.ts, src/agent-integration.ts, docs/benchmarks/AB-herdr-protocol-and-results.md, docs/benchmarks/P5-agent-benchmark-results.md
* **Episodio:** `decision:2026-12-22T21-48-39-944Z`
### 2026-12-22 — prioritization, v0.7.5, release-planning, benchmark-driven
* **Tipo:** `finding`
* **Contexto:** Después de analizar los benchmarks P5 y AB-herdr-Suite3, se priorizó el roadmap para v0.7.5 enfocándose en tareas de bajo acoplamiento y alto impacto inmediato, dejando work más grande para v0.8.0+.
* **Hallazgo:** Priorización v0.7.5: P1 (parseo confidence taste), P2 (enriquecer memory_status), P3 (deduplicación/compactación respuestas), P4 (matriz intent routing completa). Todo el resto (4.1 Herdr swarm, 4.3 passive learning, 4.4 reqs sin IDs, 4.5 modular detectors, 4.7 AST smells, 4.9 routing adaptativo completo) trasladado a v0.8.0+. Documento de scoping en docs/prioritization-v0.7.5.md.
* **Archivos relacionados:** docs/prioritization-v0.7.5.md, docs/roadmap-next-steps.md, docs/benchmarks/P5-agent-benchmark-results.md, docs/benchmarks/AB-herdr-protocol-and-results.md
* **Episodio:** `decision:2026-12-22T22-06-46-867Z`
### 2026-12-25 — v0.7.5, orchestration, herdr, commandcode, integration
* **Contexto:** Orquestación asíncrona de v0.7.5 (P1, P2, P3, P4) delegada a agentes CommandCode CLI vía Herdr en git worktrees aislados desde develop (b9e81ac). Durante la revisión se detectaron 3 defectos antes de integrar.
* **Decisión:** Se integraron P1 (cd2364a), P2 (7257e03 + cd4fb27), P3 (f502a11) y P4 (3394c94) sin conflictos en la rama feature/v0.7.5-integration (HEAD f434621). Correcciones clave aplicadas antes del merge: (1) P1 src/taste-confidence.ts: flag /gi + matchAll para evitar bucle infinito y manejo explícito de decimales (1.0 -> 1.0 vs porcentaje 85 -> 0.85); (2) P2 src/cli.ts: preservar JSON válido en stdout para `nxpl stats` (requerido por scripts/ab-herdr.ts y src/benchmark-harness.ts) y mover la vista humana compacta tras --pretty/--human; (3) P3 src/trace.ts: corregir `if (!isPM) continue;` para conservar todos los documentos no-path-mention antes de aplicar el cap selectivo. Validación final: typecheck, 22/22 archivos (197/197 tests unitarios), test-mcp.ts y build en verde.
* **Archivos relacionados:** src/taste-confidence.ts, src/ingest-docs.ts, src/query.ts, src/trace.ts, src/db.ts, src/cli.ts, src/server.ts, src/instructions.ts, src/agent-integration.ts
* **Episodio:** `decision:2026-12-25T00-15-53-711Z`
### 2026-12-25 — benchmark, v0.7.5, herdr, commandcode, audit, roadmap
* **Tipo:** `finding`
* **Contexto:** Benchmark A/B v0.7.0 vs v0.7.5 vs no-mcp con 12 workers commandcode en Herdr y suite determinista multi-proyecto (nexo-palace, TSI_Project_G1, nuclear).
* **Hallazgo:** v0.7.5 validada sin regresiones: 100% GT E2E (12/12 vs 11/12 en 0.7.0 y no-mcp), -58.0% latencia (2.38x mas rapida vs no-mcp), -18% input tokens, COV 100% en los 3 repos y -39.2% bytes en trace (P3). Hallazgos accionables registrados en roadmap 4.10 para v0.7.6/v0.8.0+: (1) P3 filtra docs/decisions.md en trace si es path-mention inferred -> promover referencias de decisionsFile o conservar top-2; (2) P1 pondera promedio de Confidence por archivo taste.md -> fragmentar por regla individual; (3) workers commandcode tuvieron 0 llamadas MCP en trace/path por conflicto con .commandcode/taste/taste.md (Confidence 0.9 priorizando CLI sobre MCP) y menor precedencia de AGENTS.md -> ajustar init-agent --harness commandcode y detectar conflictos.
* **Archivos relacionados:** docs/roadmap-next-steps.md, src/trace.ts, src/taste-confidence.ts, src/agent-integration.ts
* **Episodio:** `decision:2026-12-25T10-47-41-474Z`
### 2026-12-25 — benchmark, v0.7.6, herdr, commandcode, mcp-coercion, go-decision
* **Contexto:** Implementación paralela vía Herdr/commandcode y auditoría A/B v0.7.5 vs v0.7.6 vs no-mcp del bloque 4.10 (4.10.1 trace decisionsFile, 4.10.2 granularidad por regla taste.md, 4.10.3 harness commandcode + detección de conflictos) en rama feature/v0.7.6-refinements.
* **Decisión:** Veredicto GO para v0.7.6: (1) 4.10.1 preserva docs/decisions.md en trace (origin=extracted, conf=0.9, 3264 B, -32.4% vs 0.7.0) manteniendo filtrado de CHANGELOG.md; (2) 4.10.2 fragmenta reglas de taste.md en nodos individuales rankeando 0.95 (score=0.158629) sobre 0.25 (score=0.053893, delta +0.105); (3) 4.10.3 añade harness commandcode con .commandcode/taste/nexo-palace-routing.md (Confidence 0.99), permisos MCP en .commandcode/settings.json y advertencia de conflictos en taste.md; (4) Hallazgo crítico corregido en src/server.ts: z.coerce.number() en limit/depth/maxHops eliminó errores MCP -32602 cuando modelos como Qwen3.7-Flash serializan enteros como strings; (5) Suite 2 E2E (12 workers commandcode): 12/12 (100%) GT, mcpCalls=2 en e2e-3 y mcpCalls=1 en e2e-4 (vs 0 en e2e-3 en 0.7.5), -52.5% latencia y -66.1% input tokens en e2e-3 vs 0.7.5, -29.9% latencia total y -51.7% input tokens globales vs 0.7.5; (6) Suite 1: 100% COV en nexo-palace, TSI_Project_G1 (-7.1% ms) y nuclear; typecheck, 203/203 unit tests, 29/29 checks MCP y build en verde.
* **Archivos relacionados:** src/trace.ts, src/extract-code.ts, src/taste-confidence.ts, src/ingest-docs.ts, src/agent-integration.ts, src/server.ts, docs/roadmap-next-steps.md
* **Episodio:** `decision:2026-12-25T11-27-36-886Z`
