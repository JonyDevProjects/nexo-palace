# Prompt para Siguiente Sesión — Iteración v0.6.0 del Benchmark Harness Genérico

---

## Contexto

En la sesión anterior (2026-12-21) implementamos un **Benchmark Harness Genérico** agnóstico al proyecto (`src/benchmark-harness.ts`, ~780 líneas). Es ejecutable vía `nxpl bench [--mode quick|full]` y se integra opcionalmente en `setup` e `init-agent`. 5 casos genéricos con ground truth dinámico funcionan correctamente en nexo-palace (TypeScript), pero tienen limitaciones documentadas que deben refinarse.

El benchmark usa spawnSync directo (sin Herdr/agy) en modo `quick`. Para esta iteración queremos mejorar los casos usando agentes reales de CommandCode via Herdr cuando el modo es `full`, o mantener spawnSync pero con mejor lógica para modo `quick`.

---

## Archivos Clave de Referencia

| Archivo | Descripción |
|---------|-------------|
| `src/benchmark-harness.ts` | Motor principal — leer antes de cualquier cambio |
| `tests/unit/benchmark-harness.test.ts` | Tests unitarios existentes |
| `docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md` | **Documento de hallazgos y plan de iteración** — LEER COMPLETO |
| `docs/benchmarks/AB-herdr-protocol-and-results.md` | Protocolo histórico (sección 9 actualizada con benchmark genérico) |
| `src/cli.ts` | Routing CLI (caso `"bench"` añadido) |
| `src/installer.ts` | Integración setup (paso opcional benchmark añadido) |
| `package.json` | Scripts `bench:harness*` añadidos |
| `.nexo-palace/benchmarks/` | Resultados de ejecución actual |

---

## Objetivo de Esta Sesión

Implementar las fases prioritarias del plan v0.6.0 documentado en `BENCHMARK-FINDINGS-V0.5.0.md`:

### FASE 1 (Prioridad Alta): Robustez de Detección y Selección
Mejorar la detección de proyectos y selección inteligente de archivos fuente para reducir skips y falsos negativos.

**Cambios esperados en `detectProject()`:**
1. Detectar monorepos/workspace (lerna.json, pnpm-workspace.yaml, nx.json, lerna.json con multiple packages en package-lock)
2. Extender ENTRY_POINT_PATTERNS a Python, Rust, Go, Java, Kotlin, C#, PHP
3. Mejorar language detection para evitar falsos positivos (ej: proyecto JS accidentalmente con tsconfig.json)
4. Agregar campo `isMonorepo: boolean` y `workspaceCount: number` al manifest
5. Función nueva `selectBestSourceFile(sourceDirs, entryPoints, manifest)` que prioriza覆盖率 > nombre de archivo

**Cambios esperados en casos individuales:**
- b3-trace-entry: usar `selectBestSourceFile()` para elegir entry point con tests o docs
- b5-impact-src-file: fallback pragmático si no existe index.{ext} (usar primer .ts/.py/.rs/.go encontrado)
- b4-path-files: seleccionar pares conectados desde grafo (usando `path` como validador indirecto)

### FASE 2 (Prioridad Media): Queries Adaptativas por Lenguaje
Hacer que b2-query-scopes use términos de búsqueda relevantes según el lenguaje detectado.

**Cambios esperados:**
- Mapa de query terms por lenguaje:
  ```
  typescript/javascript → "project architecture"
  python → "project structure"  
  rust → "library crate"
  go → "package main"
  java/kotlin → "application entry"
  ```
- Soporte para overrides en config.json bajo `"bench.queries"`
- Validar que resultados contengan palabras clave del contexto del proyecto

### FASE 3 (Prioridad Baja para primera iteración): Métricas Accionables
Agregar coverage %, thresholds configurables y reporte mejorado.

---

## Especificaciones Técnicas Detalladas

### Modificaciones mínimas a `benchmark-harness.ts`

#### 1. Nuevos tipos en interfaces

```typescript
export interface ProjectManifest {
  // ... campos existentes ...
  isMonorepo: boolean;           // NUEVO
  workspaceCount?: number;       // NUEVO
  detectedLanguages: Language[]; // NUEVO (multilenguaje)
}
```

#### 2. Nueva función pública

```typescript
/** Selecciona el mejor archivo fuente basándose en prioridad configurable. */
export function selectBestSourceFile(
  manifest: ProjectManifest,
  cwd: string
): string | null;
```

Lógica:
1. Si existe `index.{ext}` donde ext = extensión del lenguaje principal → devolverlo
2. Si existe `main.{ext}` → devolverlo
3. Si existe `app.{ext}` → devolverlo
4. Listar todos los archivos fuente (.ts/.js/.py/.rs/.go/.java/.kt) en sourceDirs → devolver el primero con tests asociados (si detecta *.test.* o *_test.*)
5. Si no hay tests, devolver el primero archivo fuente encontrado
6. Retorna `null` si no encuentra nada

#### 3. Actualización de casos

| Caso | Cambio | Detalle |
|------|--------|---------|
| `caseMapCoverage` | Sin cambios mayores | Añadir campo `coveragePct` calculado desde nodes.type === "code" vs sourceDirs |
| `caseQueryScopes` | Query adaptativa | Usar mapa de queries por lenguaje; permitir override via config |
| `caseTraceEntry` | Smart file selection | Reemplazar fallback `${sourceDir}/index.ts` con `selectBestSourceFile()` |
| `casePathBetweenFiles` | Connected pairs | Primero verificar qué archivos están indexados como code, luego probar path entre ellos |
| `caseImpactAnalysis` | Smart file selection | Mismo patrón que b3 |

#### 4. Configuración extendida

Nueva sección en `nexo-palace.config.json`:
```json
{
  "bench": {
    "queries": {
      "doc": "project documentation",
      "code": "architecture patterns",
      "requirement": "functional requirements",
      "decision": "technical decisions"
    },
    "thresholds": {
      "minCoveragePct": 70,
      "maxLatencyPerCaseMs": 5000,
      "failUnderCoverage": false
    }
  }
}
```

Función helper: `loadBenchConfig(projectRoot): BenchConfig`

---

## Instrucciones de Ejecución

1. **Leer el hallazgo completo** en `docs/benchmarks/BENCHMARK-FINDINGS-V0.5.0.md` antes de tocar código.
2. **Ejecutar benchmark actual** para baseline: `nxpl bench --mode quick`
3. **Crear worktrees temporales** (como ya sabemos hacer) para aislar pruebas si se necesita cambiar estructura de directorios.
4. **Probar en mínimo 3 proyectos diferentes**:
   - El propio nexo-palace (TS, existente)
   - Un clon de un proyecto Python (Flask/Django)
   - Un clon de un proyecto Rust o Go
5. **Validar que todos los casos pasan** (5/5) en cada proyecto, incluso si difiere la estructura.

### Ejemplo de testing multi-proyecto:

```bash
# Test 1: repo actual
nxpl bench --mode quick

# Test 2: proyecto Python
cd /tmp/test-python-app
nxpl bench --mode quick --root .

# Test 3: proyecto Go  
cd /tmp/test-go-app
nxpl bench --mode quick --root .
```

---

## Herramientas Disponibles

- **Herdr:** daemon corriendo (`herdr status` verifica)
- **Agentes CommandCode:** usar `agent tool` para delegar trabajo en paralelo cuando sea posible
- **spawnSync:** para ejecutar CLI commands sin Herdr necesario
- **git worktrees:** para aislamiento temporal (ya sabemos crearlos)

No necesitas usar Herdr agents para esta tarea — el benchmark en modo `quick` funciona con spawnSync puro. Solo necesitas tu propia capacidad de agente CommandCode para escribir el código y validar.

---

## Entregables Esperados

1. `src/benchmark-harness.ts` actualizado (Fase 1 completa)
2. Tests unitarios actualizados en `tests/unit/benchmark-harness.test.ts`
3. Hallazgos de testing multi-proyecto en `docs/benchmarks/BENCHMARK-FINDINGS-V0.6.0-ITERATION.md`
4. Registro de decisión en memoria del proyecto
5. memory_map() + memory_drift({ dryRun: true }) verificados

---

## Notas Adicionales

- No rompas compatibilidad con la API existente de `runQuickBench()` ni de `InstallBenchReport`
- Mantén los nombres de caso existentes: b1-map-coverage, b2-query-scopes, etc.
- Los results JSON deben ser compatibles con el report.md existente
- Considera agregar versión al schema: `"version": "0.6.0"` en bench-defaults.json
- El script copy-assets.js NO necesita cambios — el .ts ya se publica como parte de `src/` en package.json files
