# Especificación Técnica: P7 — Metadata del Protocolo MCP (`serverInfo.version` e `instructions` autogeneradas)

**Objetivo:** Garantizar que el metadata que el servidor MCP de `nexo-palace` publica hacia el agente sea **veraz y auto-consistente**: una `serverInfo.version` derivada del manifiesto real del paquete y un campo `instructions` generado a partir del registro efectivo de herramientas, con un test de paridad que impida la regresión.

**Issue vinculada:** [#7 — fix(mcp): serverInfo.version desactualizada, instructions desalineadas con el registro de herramientas y CLI sin --version](https://github.com/JonyDevProjects/nexo-palace/issues/7)

**Módulos afectados:** `src/server.ts` (construcción del servidor), `src/cli.ts` (parseso de flags), `src/agent-integration.ts` (protocolo multi-harness), `src/version.ts` (nuevo), `tests/unit/server-instructions.test.ts` (nuevo), `src/test-mcp.ts` (smoke test MCP)

**Base de la especificación:** `origin/develop` en `0e02452` (`@ijonydev/nexo-palace@0.3.0`)

---

## 1. Contexto y justificación

El protocolo MCP permite que un servidor declare su identidad y un protocolo de uso en el handshake `initialize`:

```jsonc
{
  "serverInfo": { "name": "nexo-palace", "version": "0.2.0" },
  "instructions": "Memoria activa del proyecto X. PROTOCOLO DE USO: ..."
}
```

Ese metadata es **la primera documentación que ve el modelo** y determina qué herramientas considera disponibles y para qué. En `nexo-palace` hoy se construye a mano en un único punto:

```ts
// src/server.ts:249-258 (origin/develop)
const server = new McpServer(
  { name: "nexo-palace", version: "0.2.0" },
  {
    capabilities: { tools: {} },
    instructions:
      `Memoria activa ${projectLabel}. PROTOCOLO DE USO:\n` +
      "1. ANTES de explorar a ciegas con find/grep o abrir varios archivos, usa `memory_query` ... y `memory_trace` sobre archivos clave.\n" +
      "2. Al tomar decisiones técnicas, de diseño o resolver bugs complejos, usa `memory_record_decision`.\n" +
      "3. Tras modificar código o documentación, usa `memory_map` para sincronizar el índice y `memory_drift` para revisar impacto en requisitos.",
  },
);
```

De ahí se derivan tres defectos independientes, todos verificados empíricamente contra el paquete publicado `0.3.0`.

### 1.1. `serverInfo.version` es un literal desactualizado

`package.json:3` declara `"version": "0.3.0"`, pero el handshake anuncia `0.2.0`. No existe ninguna constante de versión en `src/`: el literal del servidor es una **copia manual** del manifiesto que nadie sincroniza al bumpear la release.

**Impacto:** el agente y el usuario reciben una versión que no corresponde al binario en ejecución. En soporte, esto dirige el triage hacia código obsoleto.

### 1.2. `instructions` documenta un subconjunto de las herramientas registradas

El servidor registra 7 herramientas en `origin/develop`, pero `instructions` solo menciona 5:

| Herramienta registrada | Registro en `src/server.ts` | ¿En `instructions`? |
| --- | --- | --- |
| `memory_query` | `:291` | ✅ |
| `memory_trace` | `:352` | ✅ |
| `memory_path` | `:377` | ❌ **Ausente** |
| `memory_record_decision` | `:408` | ✅ |
| `memory_map` | `:441` | ✅ |
| `memory_drift` | `:488` | ✅ |
| `memory_status` | `:518` | ❌ **Ausente** |

Sobre el árbol que incorpora `feat/memory-delete-prune` (`4c00769`), la superficie sube a **9** herramientas y `memory_delete` / `memory_prune` quedan igualmente sin documentar.

**Impacto:** el modelo no sabe que `memory_status` existe (la herramienta de referencia para el estado del índice) ni que `memory_path` existe (camino más corto en el grafo), pese a que ambas están registradas y son invocables. Para `memory_path` el problema es cualitativo: su `input_schema` describe los parámetros, pero **`instructions` es donde vive el criterio de uso**, y sin él el modelo no puede decidir cuándo preferir `memory_path` sobre `memory_trace` (que es más costosa).

### 1.3. La deriva ya ocurrió en una release publicada

El paquete `@ijonydev/nexo-palace@0.3.0` publicado en NPM declara en `instructions` únicamente `memory_query`, `memory_trace`, `memory_record_decision`, `memory_map` y `memory_drift`. Es decir, `memory_status` ya se perdió en el camino de `develop` a la release. No es un riesgo teórico: ya ocurrió.

### 1.4. El CLI no permite contrastar la versión

```
$ npx -y @ijonydev/nexo-palace --version
Nexo-Palace — El Arquitecto del Sueño: memoria de proyecto para agentes
Comandos:
  map | index [--provider <litert|gemini|ollama|offline>] ...
# exit 0 — imprime el help, no la versión

$ npx -y @ijonydev/nexo-palace -v
Comando desconocido: -v
```

`src/cli.ts` no implementa `--version`; el flag se acepta y se descarta **en silencio** (exit code 0, sin mensaje de error). El bloque `Opciones globales` del `--help` solo documenta `--root` y `--config`. Sin un canal de lectura desde el binario, la deriva de §1.1 es indetectable sin herramientas externas.

---

## 2. Causa raíz

El inventario de herramientas vive en **tres copias independientes** que evolucionan por separado:

1. **Registro efectivo:** `PHASE1_TOOLS` / `PHASE23_TOOLS` (`src/server.ts:40-49`) más los bloques `if (isEnabled("memory_*"))` que registran cada tool.
2. **Documentación al modelo:** la prosa literal de `instructions` (`src/server.ts:253-257`).
3. **Protocolo multi-harness:** `buildAgentProtocolMarkdown()` (`src/agent-integration.ts`, ~líneas 175-185), que genera `AGENTS.md`, `SKILL.md`, reglas de Cursor y `copilot-instructions.md`.

Las tres copias se divergen porque no existe ninguna validación que las vincule. El agravante es el mecanismo `PALACE_TOOLS` (`src/server.ts:61-69`), que permite activar/desactivar tools en runtime: la documentación **no puede saber qué subconjunto está activo**, así que describe un conjunto fijo que puede no coincidir con el real.

La versión tiene el mismo problema de duplicación, con una diferencia: en lugar de tres copias, hay una copia (el literal) y ninguna fuente de verdad compartida con `package.json`.

---

## 3. Alcance

### 3.1. Dentro de alcance

- Versión como fuente única de verdad, leída de `package.json`.
- Generación programática de `instructions` a partir del conjunto de herramientas habilitadas.
- Catálogo único de documentación por herramienta, compartido entre el servidor MCP y el protocolo multi-harness.
- Flag `--version` / `-v` en el CLI.
- Tests de paridad tools↔instructions y de consistencia de versión.
- Documentación: este spec + enlace desde `docs/roadmap-next-steps.md`.

### 3.2. Fuera de alcance

- **No se modifica el contrato de las herramientas:** ni nombres, ni `title`, ni `description`, ni `inputSchema` de `tools/list`. Este P7 toca únicamente el metadata a nivel de servidor.
- No se cambian los textos de las tools individuales que ya son correctos.
- No se altera la semántica de `memory_map`, `memory_drift`, `memory_record_decision` ni ninguna otra tool.
- No se rediseña el protocolo multi-harness de `src/agent-integration.ts` más allá de compartir el catálogo de herramientas.

---

## 4. Arquitectura y diseño técnico

### 4.1. `src/version.ts` — módulo nuevo de versión

```ts
// src/version.ts
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/**
 * Versión del paquete publicada en `package.json`.
 *
 * Se resuelve en runtime (no como constante generada) para que `serverInfo.version`,
 * la CLI y los tests lean siempre el mismo valor que el manifiesto, sin literales duplicados.
 */
export function readPackageVersion(): string {
  try {
    // Desde `dist/version.js` el manifiesto está un nivel arriba; desde `src/version.ts`
    // (ejecución con --experimental-strip-types) también.
    const pkg = require("../package.json");
    return typeof pkg.version === "string" ? pkg.version : "0.0.0-unknown";
  } catch {
    // Fallback: nunca debe impedir que el servidor levante.
    return "0.0.0-unknown";
  }
}

export const PACKAGE_VERSION: string = readPackageVersion();
```

**Requisitos de robustez:**

- La resolución debe funcionar tanto desde `dist/` (paquete publicado) como desde `src/` (desarrollo con `npm start` / `npm run mcp`), resolviendo la ruta **relativa al módulo**, nunca al `cwd`.
- El fallback **nunca debe lanzar**: si la lectura falla, el servidor debe arrancar igual y reportar una versión centinela inequívoca (`0.0.0-unknown`), que un test puede detectar.
- Prohibido cualquier otro literal de versión en `src/`.

### 4.2. Catálogo único de herramientas documentadas

La documentación por herramienta debe vivir en **un único sitio**, del que se alimenten tanto `instructions` como el protocolo multi-harness:

```ts
// src/tool-catalog.ts (nuevo)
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

export const TOOL_DOCS: readonly ToolDoc[] = [
  {
    name: "memory_query",
    intent: "Búsqueda documental o de decisiones",
    guidance:
      "Úsala ANTES de explorar a ciegas o abrir varios archivos. Admite query en lenguaje natural o identificadores exactos (`EPC`, `US`, `RF`).",
    phase: 1,
  },
  {
    name: "memory_status",
    intent: "Estado y salud operativa del índice",
    guidance:
      "Úsala para saber si el índice está sincronizado, cuántos documentos/vectores hay y qué proveedor de embeddings está activo. NO la sustituyas por `memory_trace` para preguntas de estado.",
    phase: 1,
  },
  {
    name: "memory_trace",
    intent: "Exploración de código: el ORIGEN de una entidad",
    guidance:
      "Trazabilidad de UN archivo o símbolo: qué requisitos lo originaron, qué tests lo validan y qué convenciones aplican. Para CONECTAR dos entidades usa `memory_path`.",
    phase: 2,
  },
  {
    name: "memory_path",
    intent: "Exploración de código: CONECTAR dos entidades",
    guidance:
      "Camino más corto en el grafo entre dos entidades (UI → servicio → requisito → test). Úsala cuando la pregunta es «¿cómo se relacionan A y B?»; si la pregunta es «¿de dónde viene este archivo?», usa `memory_trace`.",
    phase: 2,
  },
  // ... memory_record_decision, memory_delete, memory_prune, memory_map, memory_drift
];
```

**Regla de paridad:** `TOOL_DOCS` debe cubrir exactamente el conjunto de tools registradas. El test de §5.1 falla si alguna tool registrada carece de entrada o si alguna entrada no corresponde a una tool registrada.

### 4.3. Generación de `instructions`

```ts
// src/instructions.ts (nuevo)
import { TOOL_DOCS, type ToolDoc } from "./tool-catalog.ts";

export function buildServerInstructions(
  enabledTools: ReadonlySet<string>,
  projectLabel: string,
): string {
  const docs = TOOL_DOCS.filter((d) => enabledTools.has(d.name));
  const lines = docs.map(
    (d, i) => `${i + 1}. ${d.intent}: ${d.guidance}`,
  );
  return (
    `Memoria activa ${projectLabel}. PROTOCOLO DE USO:\n` +
    lines.join("\n") +
    `\nSi tu arnés no expone las tools MCP, usa el respaldo CLI: ` +
    `npx --yes @ijonydev/nexo-palace <map|query|trace|path|stats|drift|decide>.`
  );
}
```

**Contrato del generador:**

- Recibe el conjunto **efectivamente habilitado** (`enabledTools()` en `src/server.ts`), por lo que con `PALACE_TOOLS=phase1` las instrucciones mencionan solo `memory_query` y `memory_status`.
- Es una **función pura**: sin E/S, sin `ctx`, testeable de forma aislada.
- El texto mantiene el idioma español por defecto y la estructura de "matriz de decisión por intención" del texto actual, que es su mayor valor.
- El respaldo CLI se incluye siempre: cubre los arneses donde las tools MCP no llegan a inyectarse (caso verificado empíricamente en MiniMax Code, donde `tool_search` no devuelve `memory_*`).

### 4.4. Integración en el servidor

```ts
// src/server.ts
import { PACKAGE_VERSION } from "./version.ts";
import { buildServerInstructions } from "./instructions.ts";

const enabled = enabledTools();
const projectLabel = /* ... */;

const server = new McpServer(
  { name: "nexo-palace", version: PACKAGE_VERSION },
  {
    capabilities: { tools: {} },
    instructions: buildServerInstructions(enabled, projectLabel),
  },
);
```

El `enabled` debe calcularse **antes** de construir el servidor (ya lo está: `const enabled = enabledTools()` en `src/server.ts:242`), de modo que la documentación y el registro consuman exactamente el mismo conjunto.

### 4.5. Sincronización con `buildAgentProtocolMarkdown()`

`src/agent-integration.ts` genera el protocolo multi-harness (`AGENTS.md`, `SKILL.md`, reglas de Cursor, `copilot-instructions.md`) con su propia prosa, actualmente **más actualizada** que `instructions` (ya menciona `memory_status`, `memory_map` y `memory_drift`, pero no `memory_path`).

El objetivo es que ambas salidas se compongan desde `TOOL_DOCS`:

- Las secciones de "exploración" se generan a partir de las entradas `phase: 2` del catálogo.
- Las secciones de "cierre" (registro, mapeo, deriva) a partir de las entradas correspondientes.
- El texto literal residual (opciones globales de CLI, reglas de Git hooks, comandos de respaldo) permanece en `agent-integration.ts`, pero la **lista de herramientas** deja de estar duplicada.

Resultado: añadir una tool nueva al registro obliga a añadirla al catálogo, y el test de paridad bloquea el merge si se olvida.

### 4.6. `--version` en el CLI

```ts
// src/cli.ts
import { PACKAGE_VERSION } from "./version.ts";

// En el parseo de flags globales, antes de cualquier comando:
if (process.argv.includes("--version") || process.argv.includes("-v")) {
  process.stdout.write(`${PACKAGE_VERSION}\n`);
  return 0;
}
```

**Reglas:**

- Imprime **solo** la versión (una línea), sin banner ni help, y termina con exit code 0.
- `-v` es alias exacto de `--version`.
- Tiene prioridad sobre el resto del parseo: `nexo-palace --version --help` imprime la versión.
- Se documenta en el bloque `Opciones globales` del `--help`.
- Reutiliza `PACKAGE_VERSION`, por lo que la igualdad con `serverInfo.version` es por construcción, no por convención.

---

## 5. Criterios de aceptación

- [ ] **AC1.** `initialize` devuelve `serverInfo.version` idéntica a la versión de `package.json`. No existen literales de versión en `src/`.
- [ ] **AC2.** Con la superficie por defecto, `instructions` menciona **todas** las herramientas registradas (7 en `develop`; 9 si se incorpora `feat/memory-delete-prune`).
- [ ] **AC3.** Con `PALACE_TOOLS=phase1`, `instructions` menciona únicamente `memory_query` y `memory_status`, y no sugiere ninguna tool deshabilitada.
- [ ] **AC4.** `instructions` incluye criterio de uso distinguible entre `memory_path` y `memory_trace`, y advertencia explícita de confirmación del usuario para `memory_delete`/`memory_prune`.
- [ ] **AC5.** Existen tests automatizados de paridad tools↔instructions y de versión, y pasan en CI.
- [ ] **AC6.** `nexo-palace --version` / `nxpl --version` / `-v` devuelven la misma cadena que `serverInfo.version`, con exit 0 y sin imprimir el help.
- [ ] **AC7.** `tools/list` (nombres, `title`, `description`, `inputSchema`) **no cambia**. Este P7 no toca el contrato de las herramientas.
- [ ] **AC8.** Existe `docs/specs/P7-mcp-protocol-metadata.md` y está enlazado desde `docs/roadmap-next-steps.md`.
- [ ] **AC9.** El bloque `Opciones globales` del `--help` documenta `--version`, y `--version` deja de ignorarse en silencio.
- [ ] **AC10.** `instructions` incluye la línea de respaldo CLI para arneses sin tools MCP inyectadas.

---

## 6. Plan de pruebas

### 6.1. Tests unitarios (`tests/unit/server-instructions.test.ts`)

1. **Paridad tools↔instructions (superficie completa):** para cada tool registrada, su nombre aparece en el `instructions` generado.
2. **Paridad inversa:** cada nombre de tool mencionado en `instructions` está registrado.
3. **Paridad con `PALACE_TOOLS=phase1`:** solo aparecen `memory_query` y `memory_status`.
4. **Catálogo:** el conjunto de nombres de `TOOL_DOCS` coincide exactamente con el conjunto de tools registradas (fail-fast si se añade una tool sin documentar).
5. **Versión:** `PACKAGE_VERSION === require("../package.json").version`.
6. **Generador:** `buildServerInstructions` es puro — dos llamadas con la misma entrada producen la misma cadena.
7. **Contenido:** el texto incluye el criterio de `memory_path` vs `memory_trace` y la advertencia de las tools destructivas.

### 6.2. Integración MCP (`src/test-mcp.ts`)

Ampliar el smoke test existente para afirmar:

- `serverInfo.version` === versión de `package.json`.
- Para cada tool de `tools/list`, su nombre aparece en `instructions`.

### 6.3. CLI

- `nexo-palace --version` → una línea con la versión, exit 0, sin help.
- `nexo-palace -v` → idéntico.
- `nexo-palace --version --help` → la versión (prioridad del flag).
- `nexo-palace --help` → incluye `--version` en `Opciones globales`.

### 6.4. Smoke manual reproducible

Sondeo JSON-RPC sobre stdio (el mismo usado en la issue #7):

```bash
{ printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"probe","version":"1.0"}}}';
  sleep 3;
  printf '%s\n' '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}';
  sleep 4; } | npx -y @ijonydev/nexo-palace serve
```

Verificar que `serverInfo.version` coincide con la versión instalada y que `instructions` nombra todas las tools de `tools/list`.

### 6.5. CI

`npm run typecheck` && `npm run test:unit` && `npm pack --dry-run` en verde (P1 del roadmap).

---

## 7. Compatibilidad y riesgos

| Riesgo | Nivel | Mitigación |
| --- | --- | --- |
| El texto de `instructions` cambia el comportamiento de selección de herramientas del modelo | Bajo | Es el objetivo del P7. Cubierto por AC2-AC4 y validado en el smoke test funcional (una llamada real de `memory_query` y otra de `memory_path` sobre un proyecto real). |
| Lectura de `package.json` en runtime falla en algún modo de instalación | Medio | Fallback centinela `0.0.0-unknown`; el servidor debe levantar siempre. La ruta se resuelve relativa al módulo, no al `cwd`. |
| Ruptura de compatibilidad para clientes que comparen `serverInfo.version` con un literal | Bajo | La versión pasa a ser **correcta**; ningún cliente razonable depende de que sea desactualizada. Sin cambios en `tools/list` ni en los esquemas. |
| El `--version` imprime la versión donde antes se imprimía el help | Bajo | Mejora de UX. El caso de uso "imprimir el help" sigue cubierto por `--help`. |
| Divergencia entre el texto del servidor y el del protocolo multi-harness durante la migración | Bajo | Ambos se alimentan de `TOOL_DOCS`; el test de paridad falla ante cualquier tool registrada sin documentar en el catálogo. |

**Compatibilidad:** este P7 **no es breaking change**. El único cambio observable en el contrato es `serverInfo.version`, que pasa a reportar el valor correcto, y `instructions`, que pasa a ser completo. `tools/list` permanece idéntico.

---

## 8. Versionado

- **v0.3.1** si se publica como corrección de higiene aislada (solo_metadata del protocolo y flag de CLI).
- **v0.4.0** si la release siguiente incorpora además la superficie de `develop` (`memory_delete` / `memory_prune`), que es lo previsible dado el estado del árbol.

---

## 9. Referencias

- Issue: [#7](https://github.com/JonyDevProjects/nexo-palace/issues/7)
- Servidor MCP: `src/server.ts`
- Registro de tools: `src/server.ts:40-69` (`PHASE1_TOOLS`, `PHASE23_TOOLS`, `enabledTools()`)
- Registro efectivo por tool: `src/server.ts:291`, `:352`, `:377`, `:408`, `:441`, `:488`, `:518` (+ `memory_delete` / `memory_prune` tras `4c00769`)
- CLI: `src/cli.ts`
- Protocolo multi-harness: `src/agent-integration.ts` (`buildAgentProtocolMarkdown()`)
- Specs del mismo formato: [`P6-bash-extractor.md`](./P6-bash-extractor.md)
- Hallazgos de adopción relacionados: [`mcp-agent-adoption-findings.md`](../mcp-agent-adoption-findings.md)
- Roadmap: [`roadmap-next-steps.md`](../roadmap-next-steps.md)
