# Priorización de Roadmap para `v0.7.5` — Nexo-Palace

> **Fecha:** 2026-12-22
> **Versión actual:** `@ijonydev/nexo-palace@0.7.0`
> **Objetivo:** Definir el scope de la siguiente release intermedia priorizando mejoras inmediatas con bajo riesgo y alto impacto verificable.

---

## Criterios de Selección

Un ítem entra en `v0.7.5` si cumple al menos uno de:
1. **Bajo acoplamiento** — Modifica ≤4 archivos, no rompe contratos públicos existentes.
2. **Alto impacto percibido** — Mejora directamente lo que los benchmarks revelaron como doloroso.
3. **Complemento natural** — Extiende funcionalidad ya existente sin requerir refactor masivo.

---

## ✅ INCLUIDO EN v0.7.5 (prioridad creciente)

### P1 — Parseo de confianza desde taste.md (Sección 4.2)
**Impacto directo:** Los benchmarks demostraron que las consultas con contexto rico (`taste`) mejoran precisión. Inyectar `confidence` como peso de prioridad da cuerpo a ese dato.

| Aspecto | Detalle |
| --- | --- |
| **Ficheros** | `src/ingest-docs.ts`, `src/query.ts`, `src/db.ts` (schema migration) |
| **Alcance** | Parsear `Confidence: 0.XX` de cada regla en `.commandcode/taste/taste.md`; migrar tabla `nodes` para añadir columna `meta->confidence`; incluir en scoring de `memory_query(scope: "taste")` |
| **Dependencias** | Ninguna interna (funcionalidad autocontenida) |
| **Testing** | Unit test para parser regex de confianza; verify weighted ranking en query results |
| **Riesgo** | Bajo — solo lectura parseada + nueva columna opcional |

---

### P2 — Enriquecimiento completo de `memory_status` y `stats` (Sección 4.8 — parte 3)
**Impacto directo:** Permite diagnosticar deriva y estado del proyecto en una sola llamada, evitando roundtrips innecesarios.

| Aspecto | Detalle |
| --- | --- |
| **Ficheros** | `src/server.ts`, `src/cli.ts`, `src/db.ts` |
| **Alcance** | Completar campos faltantes en `memory_status`: distribución de requisitos por estado con conteo exacto, nodos por tipo recientes, tiempo de última indexación relativa (no solo warning), estado de staleness calibrado. Añadir resumen compacto en CLI `stats`. |
| **Dependencias** | P1 (opcional: mostrar avg confidence del taste si está disponible) |
| **Testing** | Snapshots en `src/test-mcp.ts` para verificación de payload completo |
| **Riesgo** | Muy bajo — extensión de payload, no cambio de estructura |

---

### P3 — Deduplicación y control de verbosidad en respuestas (Sección 4.8 — partes 2, 4, 5)
**Impacto directo:** Reduce tokens consumidos por respuestas largas y elimina fragmentos repetidos que degradan la experiencia del agente.

| Aspecto | Detalle |
| --- | --- |
| **Ficheros** | `src/query.ts`, `src/trace.ts`, `src/schema.sql` |
| **Alcance** | (a) Deduplicar chunks idénticos en resultados de `memory_query` y `memory_trace`; (b) Acotar menciones débiles `path-mention` filtrando aquellas sin `origin: 'extracted'`; (c) Documentar oficialmente los limits en schema MCP; (d) Exponer `includeContent: false` como flag nativo (ya implementado pero no documentado en schema). |
| **Dependencias** | Ninguna |
| **Testing** | Aserciones de chunk count en tests existentes; verificar límite superior de resultados |
| **Riesgo** | Bajo — cambios en formato de salida, no en lógica de búsqueda |

---

### P4 — Matriz de intent routing finalizada en instrucciones generadas (Sección 4.8 — parte 1)
**Impacto directo:** Da al agente reglas claras y accionables sobre cuándo usar cada herramienta, basadas en hallazgos empíricos de benchmarking.

| Aspecto | Detalle |
| --- | --- |
| **Ficheros** | `src/instructions.ts`, `src/agent-integration.ts` |
| **Alcance** | Revisar y completar la matriz de decisión en `buildAgentProtocolMarkdown()` e `instructions` del servidor: asegurar que cubra todos los escenarios relevantes identificados por benchmarks (query simples vs grafo profundo), con ejemplos concretos de prompts por escenario. Incluir chuleta de subcomandos CLI para hooks de sesión. |
| **Dependencias** | Ninguna interna. Referencia externa: benchmarks `P5`, `AB-herdr-Suite3`. |
| **Testing** | Paridad check entre `instructions` texto y herramientas registradas (`tests/unit/server-instructions.test.ts`) |
| **Riesgo** | Muy bajo — cambio documental en strings generados, no código ejecutable |

---

## 🔄 PENDIENTE PARA v0.8.0+ (scope mayor, requiere arquitectura)

Estos items son valiosos pero requieren refactor significativo o tienen dependencias complejas. Se mantienen en el roadmap como objetivos futuros.

| Ítem | Razón del retraso | Estimación scope |
| --- | --- | --- |
| **4.5 — Arquitectura modular por adaptadores (Detectors)** | Requiere reestructurar `src/config.ts` y `src/markdown.ts` con interfaces nuevas. Es fundacional para todo lo demás. | ~3 días — refactor media complejidad |
| **4.9 — Motor de routing adaptativo completo** | Profiler + clasificador binario entrenado + benchmark `--calibrate` es un sistema nuevo con middleware, persistencia propia y UI CLI. | ~5-7 días — feature grande |
| **4.1 — Integración Herdr multi-agent swarm** | Compartición de SQLite entre agentes requiere locking concurrente, WAL mode tuning, o shared temp file protocol. No es trivial. | ~4-6 días — infraestructura |
| **4.3 — Aprendizaje pasivo de convenciones** | Necesita detección heurística de patrones Git/project y consolidación automática de decisiones recurrentes. Lógica de ML ligera. | ~5-7 días — algoritmo complejo |
| **4.4 — Detección de requisitos sin IDs explícitos** | Requiere análisis semántico de prosa, embeddings cruzados, y correlación git log ↔ código. Depende de proveedores de embeddings fiables. | ~5-7 días — investigación activa |
| **4.7 — Detección de prompt hardcoding & AST smells** | Analizador estático propio con reglas de detección, clasificación léxica + vectorial, y superficie MCP de auditoría. Feature completa en sí misma. | ~4-6 días — herramienta nueva |

---

## 🗑️ Visión a Largo Plazo — Mantener separados

Los elementos de sección 5 (modo watch, visualizador web, más providers) no deben mezclarse con releases funcionales. Se mantienen como metas `v0.9.0+` o contribuciones externas.

---

## Resumen Visual

```
v0.7.5  [████████░░] P1: Confidence parse    →  Taste queries con peso real
                 [████████░░] P2: Memory status enrich →  Un call para diagnosticar
                 [███████ ░░] P3: Response cleanup    →  Menos ruido, mismos datos
                 [███████ ░░] P4: Intent routing docs →  Agente sabe cuándo qué usar

v0.8.0+   [░░░░░░░░░░] 4.5: Modular detectors     →  Refactorización base
                   [░░░░░░░░░░] 4.9: Adaptive routing   →  Sistema nuevo completo
                   [░░░░░░░░░░] 4.1: Herdr swarm        →  Infraestructura compartida
                   [░░░░░░░░░░] 4.3: Passive learning   →  Algoritmo heurístico
                   [░░░░░░░░░░] 4.4: ID-less reqs       →  Semántica + embeddings
                   [░░░░░░░░░░] 4.7: AST smell detector  →  Auditoría estática

v0.9.0+   [░░░░░░░░░░] Watch mode, Web UI, Extra providers →  Vision projects
```
