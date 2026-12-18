// Defers bb dynamic tools behind an on-demand search (like bb's ACP deferBridgeTools).
// Only applies inside bb provider-pi threads (PI_BB_TOOLS_FILE is set there).
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type BbTool = { name: string; description: string; alwaysListed?: boolean };

export default function (pi: ExtensionAPI) {
  const file = process.env.PI_BB_TOOLS_FILE;
  if (!file) return;
  let tools: BbTool[] = [];
  try {
    tools = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  if (!Array.isArray(tools) || tools.length === 0) return;

  const names = new Set(tools.map((t) => t.name));
  const pinned = new Set(tools.filter((t) => t.alwaysListed).map((t) => t.name));
  // Keep the web search/fetch path directly declared so fresh threads do not
  // need a discovery step before web research.
  for (const name of ["web_search", "web_fetch"]) {
    if (names.has(name)) pinned.add(name);
  }
  pinned.add("bb_search_tools");
  const promoted = new Set<string>();

  const enforce = () => {
    if (typeof pi.setActiveTools !== "function") return;
    const current = pi.getActiveTools?.() ?? [];
    const next = new Set<string>();
    let changed = false;
    for (const name of current) {
      if (names.has(name) && !pinned.has(name) && !promoted.has(name)) changed = true;
      else next.add(name);
    }
    for (const name of pinned) {
      if (!next.has(name)) {
        next.add(name);
        changed = true;
      }
    }
    if (changed) pi.setActiveTools([...next]);
  };

  pi.on("session_start", async () => enforce());
  // bb's own extension re-adds every tool in its session_start; enforce runs after it
  // before each model request.
  pi.on("before_agent_start", async () => enforce());

  pi.registerTool({
    name: "bb_search_tools",
    label: "bb_search_tools",
    description:
      "Search bb tools that are not currently declared and activate the matching ones for the next model call. " +
      "Use before calling any bb tool not listed (web_*, flare, orchestrate_*, workflow, MCP, simulators, ...).",
    promptSnippet: "Search bb tools that are not loaded yet and activate the matches",
    promptGuidelines: [
      "Call bb_search_tools when you need a bb tool that is not declared yet; do not guess its arguments before loading it.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "Task or tool keywords." }),
      limit: Type.Optional(Type.Number({ description: "Max tools to activate (default 5, max 8)." })),
    }),
    async execute(_id, params) {
      const q = String(params.query ?? "").trim().toLowerCase();
      const max = Math.min(8, Math.max(1, Math.floor(Number(params.limit ?? 5)) || 5));
      const words = [...new Set(q.split(/[^a-z0-9_]+/).filter((w) => w.length > 1))];
      const active = new Set(pi.getActiveTools?.() ?? []);
      const scored = tools
        .filter((t) => !active.has(t.name) || names.has(t.name))
        .map((t) => {
          const n = t.name.toLowerCase();
          const d = (t.description ?? "").toLowerCase();
          let score = 0;
          if (n === q) score += 100;
          if (q.length > 2 && n.includes(q)) score += 15;
          for (const w of words) {
            if (n.includes(w)) score += 8;
            if (d.includes(w)) score += 2;
          }
          return { t, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, max);
      const matches = scored.map((x) => x.t.name);
      if (matches.length > 0) {
        for (const m of matches) promoted.add(m);
        pi.setActiveTools?.([...new Set([...(pi.getActiveTools?.() ?? []), ...matches])]);
      }
      const text =
        matches.length > 0
          ? "Activated for the next model call:\n" +
            scored
              .map(({ t }) => `- ${t.name}: ${(t.description ?? "").replace(/\s+/g, " ").slice(0, 180)}`)
              .join("\n")
          : `No bb tool matched "${q}". Try broader words (web, search, workflow, orchestrate, schedule, memory, mcp, browser, ...).`;
      return { content: [{ type: "text", text }], details: { matches } };
    },
  });
}
