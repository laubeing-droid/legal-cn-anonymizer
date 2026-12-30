import assert from "node:assert/strict";
import { test } from "node:test";
import { createEngine } from "../src/index.ts";
import { namedProjects } from "../src/rules/projects.ts";

test("project names are reviewable and bounded by the next fact or physical cell", async (t) => {
  const engine = createEngine({ ner: false });
  t.after(() => engine.dispose());
  const text = "项目名称：合成清溪，工程款 7000 元，签订日期2026年5月6日。\n项目代号\t联系人";
  const detection = await engine.detectText(text);
  const hits = detection.spans.filter((s) => s.type === "project");
  assert.equal(hits.length, 1);
  assert.ok(hits[0]!.reviewRequired);
  assert.ok(text.slice(hits[0]!.start, hits[0]!.end) === "合成清溪");
  const result = await engine.scrubText(text);
  assert.ok(
    !result.text.includes("合成清溪") && result.text.includes("工程款 7000 元，签订日期2026年5月6日"),
  );
});

test("do not erase roles, generic plans, project headers or unknown values", () => {
  assert.equal(
    namedProjects("本项目的项目经理启动还款计划。Project Manager. The project. 项目名称：待定。").length,
    0,
  );
  assert.equal(namedProjects("原告投资合成新村三期项目，代号为“落霞计划”。").length, 2);
  assert.equal(namedProjects("Project Indigo. The Celadon initiative.").length, 2);
});
