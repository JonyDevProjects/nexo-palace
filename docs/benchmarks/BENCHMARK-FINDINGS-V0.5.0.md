# Hallazgos y Plan de Iteración — Benchmark Harness Genérico v0.5.0

> **Fecha:** 2026-12-21  
> **Versión actual:** `src/benchmark-harness.ts` (implementado)  
> **Objetivo de próxima iteración:** Afianzar el benchmark agnóstico para cualquier lenguaje, harness y proyecto, con cobertura completa y métricas accionables.

---

## 1. Ejecución Actual — Resumen

```
Proyecto: @ijonydev/nexo-palace · typescript · 3 entry points
Casos: b1-map-coverage, b2-query-scopes, b3-trace-entry, b4-path-files, b5-impact-src-file

▶ b1-map-coverage          394ms  ✅ OK  GT:2/2
▶ b2-query-scopes         1084ms  ✅ OK  GT:4/4
▶ b3-trace-entry          234ms  ✅ OK  GT:3/3
▶ b4-path-files           259ms  ✅ OK  GT:3/3
▶ b5-impact-src-file        0ms  ⚠ SKIP  GT:0/0  (skipped)

TOTAL: 5/5 PASSED · 1971ms · AVG 394ms
```

**Estado:** Funcional en nexo-palace (TS), pero limitado por la estructura específica del proyecto y casos incompletos.

---

## 2. Hallazgos por Caso

### H1 — b1-map-coverage: Cobertura de Indexación
| | Detalle |
| :--- | :--- |
| **Estado** | ✅ OK (2/2 GT) |
| **Duración** | 394ms |
| **Métricas capturadas** | nodes: 335, edges: 773, chunks: 681 |
| **Limitación actual** | Solo valida existencia de datos, no profundidad. No verifica que los source dirs detectados estén indexados ni la proporción code/docs/tests. |
| **Detección de proyecto** | Bien detecta TS cuando tsconfig.json existe. Pero si solo hay package.json se queda en javascript sin verificar .ts/.tsx reales. |

**Propuesta iteración:**
- Calcular `coveragePct = indexedDirs / detectedSourceDirs × 100` usando nodos de tipo `code` filtrados por path-prefix vs sourceDirs detectados
- Reportar breakdown por tipo: `code:X docs:Y tests:Z decisions:N requirements:M`
- Umbral de fallo configurable: `--fail-under-coverage <pct>` (default 80%)

---

### H2 — b2-query-scopes: Consulta por Scope
| | Detalle |
| :--- | :--- |
| **Estado** | ✅ OK (4/4 GT) |
| **Duración** | 1084ms (el más lento) |
| **Métricas capturadas** | doc:8, code:18, requirement:0, decision:0 |
| **Limitación actual** | Usa query `"proyecto"` hardcoded — término genérico que funciona en nexo-palace pero no en otros proyectos. No valida semántica de resultados, solo presencia/ausencia. |
| **Problema de portabilidad** | El término de búsqueda debe ser adaptable al contexto del proyecto. En un repositorio Java buscar "proyecto" es inútil. |

**Propuesta iteración:**
- Detectar idioma del proyecto y usar query adaptativa:
  - Python: `"project architecture"` o `"main module"`
  - TypeScript/JS: `"project architecture"` o `"entry point"`
  - Rust: `"library structure"`
  - Go: `"package main"`
- Agregar campo `queriesCustom` en `bench-defaults.json` para overrides por usuario
- Validar que resultados contengan al menos una palabra clave relevante al proyecto

---

### H3 — b3-trace-entry: Traza Punto de Entrada
| | Detalle |
| :--- | :--- |
| **Estado** | ✅ OK (3/3 GT) |
| **Duración** | 234ms |
| **Métricas capturadas** | targetFile: src/cli.ts, symbols: 1, testsFound: 0, docsFound: 5 |
| **Limitación actual** | El primer entry point encontrado (`src/cli.ts`) no tiene tests asociados → `testsFound: 0`. Esto reduce la precisión del ground truth porque 0 tests ≠ bug sino ausencia de cobertura. |

**Propuesta iteración:**
- Escanear múltiples entry points y elegir el primero con tests o docs (priorizar cobertura > cantidad)
- Si ningún entry point tiene tests, reportar `testsFound: null` como "no applicable" en vez de fallar
- Capturar también `importsCount`, `importedFromCount`, `implementedByCount` del resultado trace
- Benchmark adicional opcional: medir tiempo de respuesta de trace vs profundidad

---

### H4 — b4-path-files: Camino Entre Archivos
| | Detalle |
| :--- | :--- |
| **Estado** | ✅ OK (3/3 GT) |
| **Duración** | 259ms |
| **Métricas capturadas** | from: src/cli.ts, to: src/server.ts, hops: 1, explanation: "cli.ts --(depends_on via import)--> server.ts" |
| **Limitación actual** | La lógica de selección de archivos es frágil: toma entryPoints[0] + busca segundo archivo en same source dir. En proyectos con estructura diferente puede elegir archivos desconectados en el grafo. |

**Propuesta iteración:**
- Seleccionar pares desde el grafo real: encontrar dos archivos que tengan aristas entre sí (ya conectados) o cuya distancia mínima sea <= 2 hops
- Validar que ambos están indexados como tipo `code` antes de invocar `path`
- Soporte para paths multi-hop: `pathA→B direct`, `pathA→B indirect (X hops)`
- Casos extra: `b4a-direct-path` (archivos con arista directa), `b4b-multi-hop` (archivos requeridos conectarlos)

---

### H5 — b5-impact-src-file: Análisis de Impacto
| | Detalle |
| :--- | :--- |
| **Estado** | ⚠ SKIPPED (GT: 0/0) — falló por找不到 archivo de entrada |
| **Causa raíz** | El código usa `${sourceDirs[0]}/index.ts` como fallback. En nexo-palace, `src/index.ts` NO existe. `readdirSync` no encontró `index.ts` en `src/` (solo `cli.ts`, `server.ts`, etc.). |
| **Limitación actual** | Lógica rígida: asume siempre existe `{sourceDir}/index.ts`. Proyectos con nombres de archivo diferentes (`app.py`, `main.go`, `lib.rs`) fallan silenciosamente. |

**Propuesta iteración:**
- Mejorar selección de archivo fuente objetivo: priorizar `index.{ext}` si existe, luego `main.{ext}`, luego `app.{ext}`, luego el primer `.ts/.py/.rs/.go` en sourceDirs
- Cuando no hay buen candidato: ejecutar b5 con entryPoint[0] en vez de index.ts (fallback pragmático)
- Mantener el caso SKIP con GT: 0/0 pero agregar campo `skipReasonType`: `"noEntry"` vs `"noIndex"`

---

### H6 — Detección de Proyecto
| | Detalle |
| :--- | :--- |
| **Estado** | Funcional pero mejorable |
| **Detectado correctamente** | Lenguaje TS con package.json+tsconfig.json, sourceDirs: [src], 3 entry points |
| **Limitaciones** | (1) language detection depende del orden del array CONFIG_FILES — si un proyecto JS tiene tsconfig.json accidentalmente, se clasifica como TS. (2) No detecta monorepos (lerna, turborepo, nx). (3) No detecta workspaces. (4) testPatterns hardcodeados: ["*test*", "*spec*"]. |

**Propuesta iteración:**
- Agregar detección de monorepo: buscar `lerna.json`, `pnpm-workspace.yaml`, `nx.json`, `package-lock.json` con multiple packages
- Extender ENTRY_POINT_PATTERNS por lenguaje:
  ```typescript
  python: ["__init__.py", "main.py", "app.py", "manage.py", "wsgi.py"]
  rust: ["main.rs", "lib.rs", "mod.rs", "bin/main.rs", "src/lib.rs"]
  go: ["main.go"]
  java: ["Application.java", "Main.java", "App.java"]
  kotlin: ["Main.kt", "Application.kt"]
  ```
- Configuración extensible vía `nexo-palace.config.json` → `"bench.detectPatterns"`

---

## 3. Problemas Sistémicos Detectados

### S1 — CLI Resolution Frágil
El `resolvePalaceCmd()` prefiere `node bin/nexo-palace.js` sobre `nxpl`. Funciona bien en desarrollo pero falla en CI donde se instala via npm global. Debería detectar automáticamente:

```typescript
// Prioridad correcta:
// 1. node_modules/.bin/nxpl (si está instalado como dependencia local)
// 2. nxpl global (si existe en PATH)
// 3. npx --yes @ijonydev/nexo-palace serve
// 4. error explícito
```

**Impacto:** Alto. Determina si el benchmark ejecuta o no en cada entorno.

---

### S2 — Timeouts Insuficientes
Timeout default de 30s para queries y 60s para path. En repositorios grandes (>10K archivos indexados), `trace` y `path` pueden superar estos límites.

**Impacto:** Medio. Causaría timeouts falsos negativos.

---

### S3 — Output Variable (JSON Parse Fails)
Varios casos hacen `tryParseJson(r.stdout)` pero la salida del CLI no siempre es JSON válido (ej: query retorna texto plano con "Sin resultados."). Los cases deben manejar tanto output JSON como texto legible.

**Impacto:** Medio. Algunos casos podrían fallar silenciosamente.

---

## 4. Plan de Iteración v0.6.0

### Fase 1: Robustez de Selección de Casos
- [ ] Mejorar `detectProject()` con detección de monorepos y workspace
- [ ] Ampliar `ENTRY_POINT_PATTERNS` a 10+ lenguajes
- [ ] Smart file selection para b3 y b5 (priorizar覆盖率 sobre nombre arbitrario)
- [ ] Agregar función `getConnectedPairs(graph)` para seleccionar buenos pares en b4

### Fase 2: Queries Adaptativas
- [ ] Mapear query terms por lenguaje detectado
- [ ] Permitir overrides vía config.json `bench.queries.<scope>: "<term>"`
- [ ] Validar resultados contra vocabulario detectado (nombres de clases, funciones, modules)

### Fase 3: Métricas Accionables
- [ ] Calcular coveragePct basado en sourceDirs indexados
- [ ] Agregar thresholds configurables: `bench.failUnderCoverage: 70`, `bench.maxLatencyMs: 5000`
- [ ] Exportar summary.json con timestamps individuales por caso (no solo total)
- [ ] Agregar `benchmark-report.md` con gráfico ASCII de barras comparando benchmarks

### Fase 4: Multi-Harness Support
- [ ] Modo `full` con Herdr/Agente real (actualmente skeleton)
- [ ] Soporte para comparar rendimiento entre agents (Gemini, Claude, Codex)
- [ ] Capturar tokens usados y costos estimados

### Fase 5: Configuración Avanzada
- [ ] Crear `bench-config.json.example` con todos los campos opcionales
- [ ] Comando `nxpl bench init` para generar configuración base
- [ ] Integrar con `palace:bench` script en package.json auto-generado por installer

---

## 5. Matriz de Cobertura Próxima Versión

| Caso | v0.5.0 | v0.6.0 Target | Mejora Principal |
|------|--------|---------------|-----------------|
| b1-map-coverage | ✅ Básico | ✅ Con coverage % real | Metricas cuantitativas |
| b2-query-scopes | ✅ Con query hardcoded | ✅ Query adaptativa por lenguaje | Portabilidad |
| b3-trace-entry | ✅ Con fallback débil | ✅ Smart file priority | Coverage > nombre |
| b4-path-files | ✅ Basic pair selection | ✅ Connected pairs from graph | Calidad de rutas |
| b5-impact-src-file | ⚠️ Skipped común | ✅ Fallback robusto | Menos skips |
| Multi-language | ❌ TS-only | ✅ 10+ languages | Universal |
| Monorepo | ❌ | ✅ Detectado | Enterprise ready |

---

## 6. Decisiones Pendientes

| # | Decisión | Opciones | Recomendación |
|---|----------|----------|--------------|
| D1 | ¿Qué CLI usar en prod? | nxpl global vs npx vs local | Preferir nxpl local > global > npx |
| D2 | ¿Query term por defecto? | "proyecto" vs "architecture" vs adaptativo | Adaptativo por lenguaje |
| D3 | ¿Tiempo out default? | 30s fijo vs dinámico según repo size | Dinámico: 50ms per indexed node min |
| D4 | ¿Config portable? | JSON dentro del repo vs ~/.config | Local (.bench-config.json) con fallback global |
| D5 | ¿Incluir benchmark en setup por defecto? | Siempre ON vs siempre OFF vs pregunta | Por defecto OFF (user chooses explicitly) |

---

## 7. Registros de Decisión Relacionados

- `decision:2026-12-21T14-01-22-495Z` — Cmdcc rerun Suite 3 (agent-quota descubrimiento)
- `decision:2026-12-21T15-12-57-521Z` — Implementación benchmark genérico v0.5.0

---

*Documento generado para referencia de la próxima iteración sobre benchmark-harness.*
