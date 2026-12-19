import { describe, expect, it } from "vitest";
import { parseAndValidatePlanText, parseEdgeShorthand } from "../cli/plan-parser.js";

describe("cli/plan-parser", () => {
  it("parses solid and dashed shorthand edges with ASCII and CJK colons", () => {
    expect(parseEdgeShorthand("n1 -> n2")).toEqual({ from: "n1", to: "n2" });
    expect(parseEdgeShorthand("n1 --> n2 : 阻塞")).toEqual({
      from: "n1",
      to: "n2",
      label: "阻塞",
    });
    expect(parseEdgeShorthand("a_1 -.-> b-2：补充说明")).toEqual({
      from: "a_1",
      to: "b-2",
      label: "补充说明",
      dashed: true,
    });
    expect(parseEdgeShorthand("not an edge")).toBeNull();
  });

  it("parses valid YAML plans with shorthand edges, stages, and nested sub-canvases", () => {
    const yaml = [
      "name: 迭代计划",
      "stages:",
      "  - id: s1",
      "    title: 准备阶段",
      "    tint: sky",
      "    nodes: [n1, n2]",
      "nodes:",
      "  - id: n1",
      "    orb: core",
      "    md: 明确目标",
      "    children:",
      "      nodes:",
      "        - id: sub1",
      "          md: 子任务一",
      "        - id: sub2",
      "          md: 子任务二",
      "      edges:",
      "        - sub1 -> sub2 : 推进",
      "  - id: n2",
      "    orb: fuzzy",
      "    md: 核对依赖",
      "edges:",
      "  - n1 -> n2: 触发",
      "  - n2 -.-> n1 : 回流",
    ].join("\n");

    const res = parseAndValidatePlanText(yaml);
    expect(res.validation.valid).toBe(true);
    expect(res.validation.errors).toHaveLength(0);
    expect(res.plan.name).toBe("迭代计划");
    expect(res.plan.edges).toEqual([
      { from: "n1", to: "n2", label: "触发" },
      { from: "n2", to: "n1", label: "回流", dashed: true },
    ]);
    expect(res.plan.nodes[0]?.children?.edges).toEqual([
      { from: "sub1", to: "sub2", label: "推进" },
    ]);
  });

  it("reports structured errors on YAML syntax errors, non-object roots, and bad shorthands", () => {
    const badSyntax = parseAndValidatePlanText("name: [unclosed");
    expect(badSyntax.validation.valid).toBe(false);
    expect(badSyntax.validation.errors.length).toBeGreaterThan(0);

    const scalarRoot = parseAndValidatePlanText("just a string");
    expect(scalarRoot.validation.valid).toBe(false);
    expect(scalarRoot.validation.errors[0]?.path).toBe("$");

    const badEdge = parseAndValidatePlanText(
      "name: 错边\nnodes:\n  - id: a\n    md: A\nedges:\n  - bad edge syntax\n"
    );
    expect(badEdge.validation.valid).toBe(false);
    expect(badEdge.validation.errors.some((e) => e.message.includes("invalid edge shorthand"))).toBe(true);
  });
});
