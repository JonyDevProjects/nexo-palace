/**
 * Nexo-Palace Engine — Extractor de código Go mediante tree-sitter.
 *
 * Analiza archivos `.go` para extraer:
 *   - Símbolos: funciones (`function_declaration`), métodos con receptor (`method_declaration`),
 *     structs, interfaces y alias de tipo (`type_spec`);
 *   - Documentación: comentarios previos a `package` y comentarios contiguos por declaración;
 *   - Identificadores de requisitos citados en comentarios;
 *   - Dependencias reales dentro del módulo declarado en `go.mod`.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import Parser from "tree-sitter";
// @ts-ignore - tree-sitter-go no provee tipos nativos
import Go from "tree-sitter-go";
import { projectRoot } from "../config.ts";
import { extractRequirementIds } from "../markdown.ts";
import type {
  ExtractedFile,
  ExtractedSymbol,
  ExtractorContext,
  LanguageExtractor,
} from "./types.ts";

/** Normaliza rutas relativas al formato POSIX (`/`). */
function toPosix(p: string): string {
  return normalize(p).replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Lee `module <path>` desde `go.mod` si existe en la raíz del proyecto. */
function readGoModulePath(rootDir: string): string | null {
  const goModPath = join(rootDir, "go.mod");
  if (!existsSync(goModPath)) return null;
  try {
    const content = readFileSync(goModPath, "utf8");
    const match = /^\s*module\s+(\S+)/m.exec(content);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/** Limpia comillas de un literal de importación Go. */
function stripQuotes(text: string): string {
  return text.trim().replace(/^["`]|["`]$/g, "");
}

/** Extrae el comentario de cabecera previo a la cláusula `package`. */
function extractGoHeader(root: Parser.SyntaxNode): { headerDoc: string; fileReqIds: string[] } {
  const lines: string[] = [];
  for (const child of root.children) {
    if (child.type === "comment") {
      const raw = child.text.trim();
      if (raw.startsWith("//")) {
        lines.push(raw.slice(2).trim());
      } else {
        lines.push(
          raw
            .replace(/^\/\*/, "")
            .replace(/\*\/$/, "")
            .replace(/^\s*\*\s?/gm, "")
            .trim(),
        );
      }
    } else {
      break;
    }
  }
  const headerDoc = lines.join("\n").trim();
  return {
    headerDoc,
    fileReqIds: extractRequirementIds(headerDoc),
  };
}

/** Extrae comentarios contiguos previos a un nodo AST de primer nivel. */
function extractLeadingDoc(
  node: Parser.SyntaxNode,
  siblings: Parser.SyntaxNode[],
  index: number,
): string {
  const lines: string[] = [];
  let prevIdx = index - 1;
  let expectedRow = node.startPosition.row - 1;

  while (prevIdx >= 0) {
    const prev = siblings[prevIdx];
    if (prev.type === "comment" && prev.endPosition.row === expectedRow) {
      const raw = prev.text.trim();
      if (raw.startsWith("//")) {
        lines.unshift(raw.slice(2).trim());
      } else {
        lines.unshift(
          raw
            .replace(/^\/\*/, "")
            .replace(/\*\/$/, "")
            .replace(/^\s*\*\s?/gm, "")
            .trim(),
        );
      }
      expectedRow = prev.startPosition.row - 1;
      prevIdx--;
    } else {
      break;
    }
  }

  return lines.join("\n").trim();
}

/** Devuelve la firma truncando el cuerpo `{ ... }`. */
function extractSignature(text: string): string {
  const braceIdx = text.indexOf("{");
  const base = braceIdx !== -1 ? text.slice(0, braceIdx) : text.split("\n")[0];
  return base.replace(/\s+/g, " ").trim().slice(0, 220);
}

/** Extrae el nombre del tipo receptor en `func (s *Server) Start(...)`. */
function extractReceiverName(node: Parser.SyntaxNode): string | null {
  const receiver = node.childForFieldName("receiver");
  if (!receiver) return null;
  const match = /(\*?[A-Za-z_][A-Za-z0-9_]*)\s*\)$/.exec(receiver.text.trim());
  if (!match) return null;
  return match[1].startsWith("*") ? `(${match[1]})` : match[1];
}

/** Extractor de código Go basado en `tree-sitter-go`. */
export class GoExtractor implements LanguageExtractor {
  readonly name = "go";
  readonly extensions = [".go"] as const;
  private parser: Parser;
  private modulePath: string | null = null;

  constructor() {
    this.parser = new Parser();
    this.parser.setLanguage(Go as unknown as Parser.Language);
  }

  init(_files: string[], context: ExtractorContext): void {
    this.modulePath = readGoModulePath(context.root || projectRoot());
  }

  extract(filePath: string, fileContent: string, context: ExtractorContext): ExtractedFile {
    const rootDir = context.root || projectRoot();
    const relPath = toPosix(relative(rootDir, filePath));
    const modPath = this.modulePath ?? readGoModulePath(rootDir);
    const tree = this.parser.parse(fileContent);
    const { headerDoc, fileReqIds } = extractGoHeader(tree.rootNode);

    const symbols: ExtractedSymbol[] = [];
    const importTargets = new Set<string>();
    const children = tree.rootNode.children;

    for (let i = 0; i < children.length; i++) {
      const node = children[i];

      if (node.type === "import_declaration" && modPath) {
        const specs = node.descendantsOfType("import_spec");
        for (const spec of specs) {
          const pathNode = spec.childForFieldName("path");
          if (!pathNode) continue;
          const imp = stripQuotes(pathNode.text);
          if (imp !== modPath && !imp.startsWith(`${modPath}/`)) continue;
          const relDir = imp === modPath ? "" : imp.slice(modPath.length + 1);
          const prefix = relDir ? `${relDir}/` : "";
          for (const candidate of context.knownPaths) {
            if (!candidate.endsWith(".go") || candidate.endsWith("_test.go")) continue;
            if (candidate === relPath) continue;
            const candDir = dirname(toPosix(candidate));
            const targetDir = relDir ? toPosix(relDir) : ".";
            if (candDir === targetDir && (prefix === "" || candidate.startsWith(prefix))) {
              importTargets.add(candidate);
              break; // Una arista representativa por paquete importado
            }
          }
        }
        continue;
      }

      if (node.type === "function_declaration") {
        const name = node.childForFieldName("name")?.text;
        if (!name) continue;
        const doc = extractLeadingDoc(node, children, i);
        symbols.push({
          name,
          kind: "function",
          signature: extractSignature(node.text),
          doc,
          reqIds: extractRequirementIds(doc),
          bodyReqIds: extractRequirementIds(node.text),
          line: node.startPosition.row + 1,
        });
        continue;
      }

      if (node.type === "method_declaration") {
        const rawName = node.childForFieldName("name")?.text;
        if (!rawName) continue;
        const receiver = extractReceiverName(node);
        const doc = extractLeadingDoc(node, children, i);
        symbols.push({
          name: receiver ? `${receiver}.${rawName}` : rawName,
          kind: "method",
          signature: extractSignature(node.text),
          doc,
          reqIds: extractRequirementIds(doc),
          bodyReqIds: extractRequirementIds(node.text),
          line: node.startPosition.row + 1,
        });
        continue;
      }

      if (node.type === "type_declaration") {
        const declDoc = extractLeadingDoc(node, children, i);
        for (const spec of node.namedChildren) {
          if (spec.type !== "type_spec") continue;
          const name = spec.childForFieldName("name")?.text;
          const typeNode = spec.childForFieldName("type");
          if (!name) continue;
          const kind =
            typeNode?.type === "struct_type"
              ? "struct"
              : typeNode?.type === "interface_type"
                ? "interface"
                : "type";
          symbols.push({
            name,
            kind,
            signature: extractSignature(spec.text),
            doc: declDoc,
            reqIds: extractRequirementIds(declDoc),
            bodyReqIds: extractRequirementIds(spec.text),
            line: spec.startPosition.row + 1,
          });
        }
      }
    }

    return {
      relPath,
      headerComment: headerDoc,
      fileReqIds,
      symbols,
      importTargets: Array.from(importTargets),
    };
  }
}
