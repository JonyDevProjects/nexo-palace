import { TOOL_DOCS } from "./tool-catalog.ts";

const PROTECTED_BRANCHES = new Set(["main", "master", "develop"]);

/**
 * Construye el campo `instructions` del servidor MCP a partir del conjunto
 * de herramientas efectivamente habilitadas y el contexto de rama Git.
 */
/** Compact examples embedded in the intent-routing guidance. */
const ROUTING_EXAMPLES = `\nINTENT-ROUTING (benchmark-driven):\n` +
  `- deep graph ops (memory_trace, memory_path, impact/dependency tracing) -> ALWAYS prefer MCP call\n` +
  `- simple lookups/doc scans -> use memory_query(query, scope:"doc", limit:3, includeContent:false) o read directo si ya sabes el path\n` +
  `- health/status -> memory_status({}) (NUNCA memory_trace para estado general)\n` +
  `- ejemplos: memory_query({query:"EPC",scope:"doc",limit:3}), memory_trace({entity:"src/auth.ts",depth:1}), memory_drift({dryRun:true});\n` +
  `- fallback CLI compacto: npx --yes @ijonydev/nexo-palace query "<q>" --scope doc --limit 3 [--no-content] | trace "<e>" --depth 1 | path "<a>" "<b>" | map --best-effort | drift --dry-run | decide --kind <decision|finding|workaround|convention>; sync-session.\n`;

export function buildServerInstructions(
  enabledTools: ReadonlySet<string>,
  projectLabel: string,
  options: { activeBranch?: string | null } = {},
): string {
  const docs = TOOL_DOCS.filter((d) => enabledTools.has(d.name));
  const lines = docs.map((d, i) => `${i + 1}. ${d.intent}: ${d.guidance}`);
  const gateParts: string[] = [];
  if (enabledTools.has("memory_record_decision")) {
    gateParts.push(
      "si hubo causa raíz, workaround, restricción no obvia o decisión técnica/de arquitectura, llama a `memory_record_decision` (con `kind` adecuado)",
    );
  }
  if (enabledTools.has("memory_map")) {
    gateParts.push("si editaste archivos, ejecuta `memory_map`");
  }
  const gateBlock =
    gateParts.length > 0
      ? `\nCHECKLIST DE CIERRE (antes de la respuesta final): ${gateParts.join("; ")}. Omite consultas triviales sin hallazgo nuevo.`
      : "";
  const branchWarning =
    options.activeBranch && PROTECTED_BRANCHES.has(options.activeBranch)
      ? `\nAVISO GITFLOW: la rama activa es \`${options.activeBranch}\` (rama protegida). No edites ni commitees directamente aquí; crea una rama \`feature/<nombre>\` o \`fix/<nombre>\`.`
      : "";
  return (
    `Memoria activa ${projectLabel}. PROTOCOLO DE USO:\n` +
    lines.join("\n") +
    ROUTING_EXAMPLES +
    gateBlock +
    branchWarning
  );
}
