// Tests for pi-bb-tool-deferral with a minimal fake pi extension API.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import extension from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-bb-tool-deferral-test-"));
const toolsPath = join(dir, "tools.json");

const tools = [
  { name: "AskUserQuestion", description: "ask the user", alwaysListed: true },
  { name: "update_environment_directory", description: "move environment", alwaysListed: true },
  { name: "web_search", description: "search the web with forage" },
  { name: "web_fetch", description: "fetch a URL with forage" },
  { name: "web_map", description: "map a site", },
  { name: "orchestrate_stage", description: "run a workflow stage" },
  { name: "workflow_cycle", description: "run a workflow cycle" },
  { name: "flare", description: "list flare tools" },
  { name: "human_task_create", description: "Hand the user a step only a human can do" },
  { name: "human_task_update", description: "Act on a human task this thread created" },
  { name: "human_task_list", description: "List human tasks" },
];

const webAccess = [
  { name: "web_enable", description: "Enable web tools when needed" },
  { name: "web_search_pi", description: "Web research with queries" },
  { name: "source_check", description: "Gather source evidence with passage citations for a claim." },
  { name: "fetch_content", description: "Use to fetch URL content, direct images, GitHub repos, and videos." },
  { name: "get_search_content", description: "Use after web_search_pi or fetch_content to read stored content." },
];

function makeHarness(initialActive: string[], allTools: any[] = []) {
  const active = new Set(initialActive);
  const handlers = new Map<string, Array<(event: any, ctx?: any) => any>>();
  const registered: any[] = [];
  let setActiveCalls = 0;
  const pi: any = {
    getAllTools: () => allTools,
    on(event: string, handler: (event: any, ctx?: any) => any) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    registerTool(def: any) {
      registered.push(def);
      active.add(def.name);
    },
    getActiveTools: () => [...active],
    setActiveTools(next: string[]) {
      setActiveCalls++;
      active.clear();
      for (const name of next) active.add(name);
    },
  };
  const fire = async (event: string) => {
    for (const h of handlers.get(event) ?? []) await h({});
  };
  return { pi, active, handlers, registered, fire, setActiveCalls: () => setActiveCalls };
}

function run(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(() => console.log("PASS", name));
}

const native = ["read", "write", "edit", "bash", "codemode"];

await run("defers non-alwaysListed tools and pins web_search/web_fetch", async () => {
  writeFileSync(toolsPath, JSON.stringify(tools));
  process.env.PI_BB_TOOLS_FILE = toolsPath;
  const h = makeHarness([...native, ...tools.map((t) => t.name)]);
  extension(h.pi);
  assert.equal(h.registered.length, 1);
  assert.equal(h.registered[0].name, "bb_search_tools");
  await h.fire("session_start");
  for (const name of native) assert.ok(h.active.has(name), name);
  assert.ok(h.active.has("AskUserQuestion"));
  assert.ok(h.active.has("update_environment_directory"));
  assert.ok(h.active.has("web_search"));
  assert.ok(h.active.has("web_fetch"));
  assert.ok(h.active.has("bb_search_tools"));
  assert.ok(h.active.has("human_task_create"), "human_task_create stays declared (the plugin addendum asks for it)");
  for (const name of [
    "web_map",
    "orchestrate_stage",
    "workflow_cycle",
    "flare",
    "human_task_update",
    "human_task_list",
  ]) {
    assert.ok(!h.active.has(name), `${name} should be deferred`);
  }
});

await run("re-enforces deferred tools before each model request", async () => {
  writeFileSync(toolsPath, JSON.stringify(tools));
  process.env.PI_BB_TOOLS_FILE = toolsPath;
  const h = makeHarness([...native, ...tools.map((t) => t.name)]);
  extension(h.pi);
  await h.fire("session_start");
  h.active.add("workflow_cycle");
  await h.fire("before_agent_start");
  assert.ok(!h.active.has("workflow_cycle"));
});

await run("promotes matching tools for the next call and keeps them active", async () => {
  writeFileSync(toolsPath, JSON.stringify(tools));
  process.env.PI_BB_TOOLS_FILE = toolsPath;
  const h = makeHarness([...native, ...tools.map((t) => t.name)]);
  extension(h.pi);
  await h.fire("session_start");
  const search = h.registered.find((t) => t.name === "bb_search_tools");
  const res = await search.execute("call-1", { query: "orchestrate stage" });
  assert.ok(res.content[0].text.includes("orchestrate_stage"));
  assert.deepEqual(res.details.matches, ["orchestrate_stage"]);
  assert.ok(h.active.has("orchestrate_stage"));
  await h.fire("before_agent_start");
  assert.ok(h.active.has("orchestrate_stage"), "promoted tool stays active");
});

await run("defers pi-web-access tools and activates them on demand", async () => {
  writeFileSync(toolsPath, JSON.stringify(tools));
  process.env.PI_BB_TOOLS_FILE = toolsPath;
  const h = makeHarness([...native, ...tools.map((t) => t.name), ...webAccess.map((t) => t.name)], webAccess);
  extension(h.pi);
  await h.fire("session_start");
  for (const t of webAccess) assert.ok(!h.active.has(t.name), `${t.name} should be deferred`);
  const search = h.registered.find((t) => t.name === "bb_search_tools");
  const res = await search.execute("call-wa", { query: "fetch url pdf video", limit: 1 });
  assert.deepEqual(res.details.matches, ["fetch_content"]);
  assert.ok(h.active.has("fetch_content"));
  for (const name of ["web_enable", "web_search_pi", "source_check", "get_search_content"]) {
    assert.ok(!h.active.has(name), `${name} stays deferred`);
  }
  await h.fire("before_agent_start");
  assert.ok(h.active.has("fetch_content"), "promoted web-access tool stays active");
  h.active.add("source_check");
  await h.fire("before_agent_start");
  assert.ok(!h.active.has("source_check"), "unpromoted web-access tool re-hidden");
});

await run("does nothing outside bb threads", () => {
  delete process.env.PI_BB_TOOLS_FILE;
  const h = makeHarness([...native]);
  extension(h.pi);
  assert.equal(h.handlers.size, 0);
  assert.equal(h.registered.length, 0);
});

await run("ignores malformed and empty manifests", () => {
  for (const body of ["{", "{}", "[]"]) {
    writeFileSync(toolsPath, body);
    process.env.PI_BB_TOOLS_FILE = toolsPath;
    const h = makeHarness([...native]);
    extension(h.pi);
    assert.equal(h.handlers.size, 0);
    assert.equal(h.registered.length, 0);
  }
  process.env.PI_BB_TOOLS_FILE = join(dir, "missing.json");
  const h = makeHarness([...native]);
  extension(h.pi);
  assert.equal(h.handlers.size, 0);
});

await run("search with no match does not throw or activate anything", async () => {
  writeFileSync(toolsPath, JSON.stringify(tools));
  process.env.PI_BB_TOOLS_FILE = toolsPath;
  const h = makeHarness([...native, ...tools.map((t) => t.name)]);
  extension(h.pi);
  await h.fire("session_start");
  const search = h.registered[0];
  const before = [...h.active].sort();
  const res = await search.execute("call-2", { query: "zzzzzz" });
  assert.equal(res.details.matches.length, 0);
  assert.deepEqual([...h.active].sort(), before);
});

rmSync(dir, { recursive: true, force: true });
delete process.env.PI_BB_TOOLS_FILE;
console.log("All tests passed");
