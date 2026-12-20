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
  return (
    `Memoria activa ${projectLabel}. PROTOCOLO DE USO:\n` +
    lines.join("\n") +
    `\nSi tu arnés no expone las tools MCP, usa el respaldo CLI: ` +
    `npx --yes @ijonydev/nexo-palace <map|query|trace|path|stats|drift|decide>.`
  );
}
