import { TOOL_DOCS } from "./tool-catalog.ts";

/**
 * Construye el campo `instructions` del servidor MCP a partir del conjunto
 * de herramientas efectivamente habilitadas.
 */
export function buildServerInstructions(
  enabledTools: ReadonlySet<string>,
  projectLabel: string,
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
  return (
    `Memoria activa ${projectLabel}. PROTOCOLO DE USO:\n` +
    lines.join("\n") +
    gateBlock +
    `\nSi tu arnés no expone las tools MCP, usa el respaldo CLI: ` +
    `npx --yes @ijonydev/nexo-palace <map|query|trace|path|stats|drift|decide|sync-session>.`
  );
}
