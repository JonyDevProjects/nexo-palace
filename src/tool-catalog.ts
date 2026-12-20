export interface ToolDoc {
  /** Nombre de la tool registrada en el servidor MCP. */
  name: string;
  /** Intención principal que activa esta tool. */
  intent: string;
  /** Criterio de uso y matiz frente a las tools vecinas. */
  guidance: string;
  /** Fase del roadmap a la que pertenece (Fase 1 / Fases 2-3). */
  phase: 1 | 2 | 3;
}

/**
 * Catálogo único de herramientas MCP de Nexo-Palace.
 *
 * Alimenta tanto `instructions` del servidor MCP (`src/instructions.ts`)
 * como el protocolo multi-harness (`src/agent-integration.ts`).
 */
export const TOOL_DOCS: readonly ToolDoc[] = [
  {
    name: "memory_query",
    intent: "Búsqueda documental o de decisiones",
    guidance:
      "Usa `memory_query` ANTES de explorar a ciegas con find/grep o abrir varios archivos. Admite query en lenguaje natural o identificadores exactos (`EPC`, `US`, `RF`).",
    phase: 1,
  },
  {
    name: "memory_status",
    intent: "Estado y salud operativa del índice",
    guidance:
      "Usa `memory_status` para saber si el índice está sincronizado, cuántos documentos/vectores hay y qué proveedor de embeddings está activo. NO uses herramientas de trazabilidad para preguntas de estado general.",
    phase: 1,
  },
  {
    name: "memory_trace",
    intent: "Exploración de código: el ORIGEN de una entidad",
    guidance:
      "Usa `memory_trace({ entity, depth: 1 })` para trazabilidad de UN archivo o símbolo (qué requisitos lo originaron, qué tests lo validan y qué convenciones aplican; no JSON como `package.json`). Para CONECTAR dos entidades usa `memory_path`.",
    phase: 2,
  },
  {
    name: "memory_path",
    intent: "Exploración de código: CONECTAR dos entidades",
    guidance:
      "Usa `memory_path` para hallar el camino más corto en el grafo entre dos entidades (UI → servicio → requisito → test). Úsala cuando la pregunta es «¿cómo se relacionan A y B?»; si es «¿de dónde viene este archivo?», usa `memory_trace`.",
    phase: 2,
  },
  {
    name: "memory_record_decision",
    intent: "Registro proactivo de decisiones y hallazgos",
    guidance:
      "Usa `memory_record_decision` (con `kind`: `decision` | `finding` | `workaround` | `convention`) al adoptar un patrón, elegir una biblioteca, cambiar un contrato, resolver un bug complejo o descubrir causas raíz, workarounds o restricciones no obvias — incluso en sesiones de solo lectura. No registres consultas triviales sin hallazgo nuevo.",
    phase: 3,
  },
  {
    name: "memory_delete",
    intent: "Borrado puntual de memoria episódica",
    guidance:
      "Usa `memory_delete` para eliminar decisiones obsoletas o erróneas por ID. Requiere confirmación explícita del usuario antes de ejecutar cambios destructivos.",
    phase: 3,
  },
  {
    name: "memory_prune",
    intent: "Poda masiva de memoria episódica",
    guidance:
      "Usa `memory_prune` para limpiar episodios antiguos o por etiqueta/lote. Requiere confirmación explícita del usuario antes de ejecutar cambios destructivos.",
    phase: 3,
  },
  {
    name: "memory_map",
    intent: "Sincronización del índice",
    guidance:
      "Usa `memory_map` tras editar código o documentación para mantener sincronizados el grafo AST y los embeddings (especialmente si `memory_status` indica `staleness.isStale: true`).",
    phase: 3,
  },
  {
    name: "memory_drift",
    intent: "Verificación de deriva",
    guidance:
      "Usa `memory_drift` antes de cerrar la tarea para comprobar si algún requisito vinculado requiere revisión.",
    phase: 3,
  },
] as const;

export const PHASE1_TOOL_NAMES = TOOL_DOCS.filter((d) => d.phase === 1).map((d) => d.name);
export const PHASE23_TOOL_NAMES = TOOL_DOCS.filter((d) => d.phase !== 1).map((d) => d.name);
export const ALL_TOOL_NAMES = TOOL_DOCS.map((d) => d.name);
