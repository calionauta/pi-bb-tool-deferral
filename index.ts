// Defers bb dynamic tools and pi-web-access tools behind an on-demand search.
// Only applies inside bb provider-pi threads (PI_BB_TOOLS_FILE is set there), so
// plain pi keeps pi-web-access direct.
import { readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type BbTool = { name: string; description: string; alwaysListed?: boolean };

const WEB_ACCESS_TOOLS = new Set([
  "web_enable",
  "web_search_pi",
  "source_check",
  "fetch_content",
  "get_search_content",
]);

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
  for (const name of ["web_search", "web_fetch", "human_task_create"]) {
    if (names.has(name)) pinned.add(name);
  }
  pinned.add("bb_search_tools");
  const promoted = new Set<string>();

  const webAccessTools = (): BbTool[] => {
    try {
      return (pi.getAllTools?.() ?? [])
        .filter((t) => WEB_ACCESS_TOOLS.has(t.name))
        .map((t) => ({ name: t.name, description: t.description ?? "" }));
    } catch {
      return [];
    }
  };
  const deferredNames = () => {
    const all = new Set(names);
    for (const t of webAccessTools()) all.add(t.name);
    return all;
  };

  const enforce = () => {
    if (typeof pi.setActiveTools !== "function") return;
    const current = pi.getActiveTools?.() ?? [];
    const deferred = deferredNames();
    const next = new Set<string>();
    let changed = false;
    for (const name of current) {
      if (deferred.has(name) && !pinned.has(name) && !promoted.has(name)) changed = true;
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
      "Search deferred tools (bb dynamic tools and pi-web-access) and activate the matching ones for the next model call. " +
      "Use before calling any tool not listed (web_*, human_task_*, flare, orchestrate_*, workflow, MCP, simulators, web_search_pi, fetch_content, source_check, ...).",
    promptSnippet: "Search deferred bb and pi-web-access tools and activate the matches",
    promptGuidelines: [
      "Call bb_search_tools when you need a deferred bb or pi-web-access tool; do not guess its arguments before loading it.",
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
      const catalog = [...tools, ...webAccessTools()];
      const scored = catalog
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
          : `No deferred tool matched "${q}". Try broader words (web, search, workflow, orchestrate, schedule, memory, mcp, browser, fetch, pdf, source, ...).`;
      return { content: [{ type: "text", text }], details: { matches } };
    },
  });
}
