import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { buildAgentProtocolMarkdown } from "../../src/agent-integration.ts";
import { buildServerInstructions } from "../../src/instructions.ts";
import {
  ALL_TOOL_NAMES,
  PHASE1_TOOL_NAMES,
  TOOL_DOCS,
} from "../../src/tool-catalog.ts";
import { PACKAGE_VERSION } from "../../src/version.ts";

const require = createRequire(import.meta.url);
const pkg = require("../../package.json") as { version: string };

describe("server-instructions y catálogo de herramientas", () => {
  it("PACKAGE_VERSION coincide con package.json", () => {
    expect(PACKAGE_VERSION).toBe(pkg.version);
    expect(PACKAGE_VERSION).not.toBe("0.0.0-unknown");
  });

  it("TOOL_DOCS cubre exactamente el conjunto de tools registradas", () => {
    const docNames = TOOL_DOCS.map((d) => d.name);
    expect(new Set(docNames)).toEqual(new Set(ALL_TOOL_NAMES));
    expect(docNames.length).toBe(ALL_TOOL_NAMES.length);
  });

  it("paridad tools ↔ instructions con superficie completa", () => {
    const enabled = new Set(ALL_TOOL_NAMES);
    const instructions = buildServerInstructions(enabled, "del proyecto test");

    for (const name of ALL_TOOL_NAMES) {
      expect(instructions).toContain(name);
    }
  });

  it("paridad con PALACE_TOOLS=phase1: solo menciona memory_query y memory_status", () => {
    const enabled = new Set(PHASE1_TOOL_NAMES);
    const instructions = buildServerInstructions(enabled, "del proyecto test");

    for (const name of PHASE1_TOOL_NAMES) {
      expect(instructions).toContain(name);
    }
    for (const name of ALL_TOOL_NAMES) {
      if (!enabled.has(name)) {
        expect(instructions).not.toContain(name);
      }
    }
  });

  it("buildServerInstructions es pura y contiene criterios clave", () => {
    const enabled = new Set(ALL_TOOL_NAMES);
    const a = buildServerInstructions(enabled, "del proyecto demo");
    const b = buildServerInstructions(enabled, "del proyecto demo");
    expect(a).toBe(b);

    expect(a).toContain("memory_path");
    expect(a).toContain("memory_trace");
    expect(a).toContain("confirmación explícita");
    expect(a).toContain("npx --yes @ijonydev/nexo-palace");
    expect(a).toContain("CHECKLIST DE CIERRE");
    expect(a).toContain("sync-session");
  });

  it("buildAgentProtocolMarkdown incluye todas las herramientas del catálogo", () => {
    const md = buildAgentProtocolMarkdown("demo-project");
    for (const name of ALL_TOOL_NAMES) {
      expect(md).toContain(name);
    }
    expect(md).toContain("Pre-Response Gate");
    expect(md).toContain("sync-session");
  });

  it("inyecta advertencia Gitflow en instructions y protocolo cuando corresponde", () => {
    const enabled = new Set(ALL_TOOL_NAMES);
    const protectedInstructions = buildServerInstructions(enabled, "del proyecto demo", {
      activeBranch: "develop",
    });
    expect(protectedInstructions).toContain("AVISO GITFLOW");
    expect(protectedInstructions).toContain("`develop`");

    const featureInstructions = buildServerInstructions(enabled, "del proyecto demo", {
      activeBranch: "feature/test",
    });
    expect(featureInstructions).not.toContain("AVISO GITFLOW");

    const gitflowMd = buildAgentProtocolMarkdown("demo-project", "nxpl", {
      gitflow: { isGitflow: true, protectedBranches: ["main", "develop"] },
    });
    expect(gitflowMd).toContain("Gobernanza Gitflow");
    expect(gitflowMd).toContain("feature/<nombre>");
  });
});
