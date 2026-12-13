# Memoria Activa del Proyecto (nexo-palace) — Nexo-Palace

Este repositorio utiliza el servidor MCP `nexo-palace` para consultar requisitos, arquitectura, trazabilidad y decisiones.
Para reducir tokens, evitar exploraciones extensas con `find`/`grep` y mantener la trazabilidad, sigue esta matriz por intención:

## 1. Matriz de Decisión por Intención
- **Estado y salud operativa:** usa `memory_status({})` + `memory_drift({ dryRun: true })` (o `npm run palace:stats` / `npm run palace:drift`) y verificación en vivo (`git log`, `npm test`, `typecheck`) si hace falta. NO invoques `memory_trace` para preguntas de estado general.
- **Búsqueda documental o de decisiones:** usa `memory_query({ query, scope: "doc", limit: 3 })` (o `scope: "decision"`, `sort: "recent"`, `includeContent: false` para listados compactos) antes de leer archivos a ciegas o usar `find`/`grep`.
- **Exploración de código y dependencias:** usa `memory_trace({ entity, depth: 1 })` acotado exclusivamente a archivos de código/tests/docs Markdown o símbolos concretos (no JSON como `package.json`). Lee únicamente las líneas necesarias.

## 2. Registro de Decisiones
- Cuando adoptes un patrón arquitectónico, cambies un contrato público o resuelvas un bug complejo, invoca `memory_record_decision({ context, decision, tags?, relatedFiles? })`.

## 3. Sincronización y Cierre
- Tras editar código o documentación, ejecuta `memory_map({})` (o `npm run palace:map`) para mantener sincronizados el grafo AST y los embeddings.
- Antes de cerrar la tarea, ejecuta `memory_drift({ dryRun: true })` (o `npm run palace:drift`) para verificar si algún requisito vinculado requiere revisión.

## Convenciones del Repositorio
- Mantén importaciones relativas con extensión `.ts` explícita (`--experimental-strip-types`).
- Ejecuta `npm run typecheck`, `npm run test:unit`, `npm test` y `npm run build` antes de entregar cambios.
