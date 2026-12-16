import { parseAdrContent } from "@hivemind/contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { describeEvent } from "../src/server/dashboard/event-text";
import { SafeMarkdown, safeLinkUrl } from "../src/server/dashboard/markdown";
import { canary } from "./support/future-events";

function render(source: string, headingOffset?: number): string {
  return renderToStaticMarkup(createElement(SafeMarkdown, { source, headingOffset }));
}

function expectInert(html: string) {
  expect(html).not.toMatch(
    /<(?:script|iframe|object|embed|style|img|svg|math|form|input|link|meta)/i,
  );
  for (const tag of html.match(/<[^>]*>/g) ?? []) {
    expect(tag).not.toMatch(/\son[a-z]+\s*=/i);
    expect(tag).not.toMatch(/\s(?:style|src|srcset|action|formaction|xlink:href)\s*=/i);
    expect(tag).not.toMatch(/href\s*=\s*"\s*(?:javascript|data|vbscript|file):/i);
  }
}

describe("SafeMarkdown", () => {
  it("keeps headings, lists, emphasis, code, tables and safe links", () => {
    const html = render(
      [
        "# Title",
        "",
        "Some **bold**, _italic_ and `inline code`.",
        "",
        "- one",
        "- two",
        "",
        "1. first",
        "2. second",
        "",
        "```ts",
        "const x = 1 < 2;",
        "```",
        "",
        "| a | b |",
        "|---|---|",
        "| 1 | 2 |",
        "",
        "[docs](https://example.com/docs?a=1&b=2) and <mailto:someone@example.com>",
      ].join("\n"),
    );
    expect(html).toContain("<h3>Title</h3>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>inline code</code>");
    expect(html).toMatch(/<ul>\s*<li>one<\/li>/);
    expect(html).toMatch(/<ol>\s*<li>first<\/li>/);
    expect(html).toContain('<code class="language-ts">const x = 1 &lt; 2;\n</code>');
    expect(html).toContain("<table>");
    expect(html).toContain(
      '<a href="https://example.com/docs?a=1&amp;b=2" rel="noopener noreferrer nofollow">docs</a>',
    );
    expect(html).toContain(
      '<a href="mailto:someone@example.com" rel="noopener noreferrer nofollow">',
    );
    expectInert(html);
  });

  it("shifts headings down and caps them at h6", () => {
    expect(render("# A\n\n###### F", 2)).toBe('<div class="markdown"><h3>A</h3>\n<h6>F</h6></div>');
    expect(render("# A", 0)).toContain("<h1>A</h1>");
  });

  it("puts code blocks and tables in named scroll regions", () => {
    const html = render(["```", "code", "```", "", "| a |", "|---|", "| 1 |"].join("\n"));
    expect(html).toContain(
      '<section aria-label="Code block" class="markdown-scroll"><pre><code>code\n</code></pre></section>',
    );
    expect(html).toContain('<section aria-label="Table" class="markdown-scroll"><table>');
  });

  it("states task list items as text instead of unnamed checkboxes", () => {
    const html = render("- [x] ship\n- [ ] test");
    expectInert(html);
    expect(html).toContain(
      '<span class="task-check" aria-hidden="true">☑</span><span class="hm-sr-only">Done:</span> ship',
    );
    expect(html).toContain(
      '<span class="task-check" aria-hidden="true">☐</span><span class="hm-sr-only">Not done:</span> test',
    );
  });

  it("drops raw HTML, script and event handlers", () => {
    const html = render(
      [
        "<script>alert(1)</script>",
        "",
        '<img src="x" onerror="alert(1)">',
        "",
        '<a href="javascript:alert(1)" onclick="alert(1)">click</a>',
        "",
        '<div style="position:fixed" onmouseover="alert(1)">overlay</div>',
        "",
        "<iframe src=https://evil.example></iframe>",
        "",
        "<svg><script>alert(1)</script></svg>",
        "",
        'inline <b onclick="x">bold</b> html',
        "",
        "<style>body{display:none}</style>",
      ].join("\n"),
    );
    expectInert(html);
    expect(html.replace(/^<div class="markdown">/, "")).not.toMatch(/<(?:a|b|div|span)\b/);
    expect(html).toContain("inline");
  });

  it("removes links with unsafe schemes but keeps their text", () => {
    const html = render(
      [
        "[js](javascript:alert(1))",
        "[JS](JaVaScRiPt:alert(1))",
        "[ws](  javascript:alert(1) )",
        "[angle](<javascript:alert(1)>)",
        "[encoded](java%73cript:alert(1))",
        "[entity](&#106;avascript:alert(1))",
        "[hex](&#x6A;avascript:alert(1))",
        "[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
        "[vb](vbscript:msgbox(1))",
        "[file](file:///etc/passwd)",
        "[relative](/api/v1/projects)",
        "[ref][r]",
        "",
        "[r]: javascript:alert(1)",
      ].join("\n\n"),
    );
    expectInert(html);
    expect(html).not.toContain("<a");
    const texts = ["js", "JS", "ws", "angle", "encoded", "entity", "hex", "data", "vb", "file"];
    for (const text of [...texts, "relative", "ref"]) {
      expect(html).toContain(`<span>${text}</span>`);
    }
  });

  it("never loads images, tracking pixels included, and shows their alt text", () => {
    const html = render(
      [
        "![build status](https://tracker.example/pixel.gif?user=1)",
        "",
        "![](https://tracker.example/blank.gif)",
        "",
        '[![nested](https://tracker.example/x.png "t")](https://example.com)',
        "",
        "![ref image][img]",
        "",
        "[img]: https://tracker.example/ref.png",
      ].join("\n"),
    );
    expectInert(html);
    expect(html).not.toContain("tracker.example");
    expect(html).toContain("[image: build status]");
    expect(html).toContain("[image]");
    expect(html).toContain(
      '<a href="https://example.com/" rel="noopener noreferrer nofollow">[image: nested]</a>',
    );
  });

  it("keeps entities as text instead of decoding them into markup", () => {
    const html = render(
      "&lt;script&gt;alert(1)&lt;/script&gt; &amp;lt;img src=x onerror=alert(1)&amp;gt; &#60;b&#62;",
    );
    expectInert(html);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;lt;img");
    expect(html).toContain("&lt;b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("does not let documents choose ids, classes or attributes", () => {
    const html = render(
      ['<span id="login" class="status">x</span>', "", "[a](https://example.com 'title')"].join(
        "\n",
      ),
    );
    expectInert(html);
    expect(html).not.toContain('id="login"');
    expect(html).not.toContain("title=");
    expect(html).not.toContain('class="status"');
  });

  it("renders hostile ADR bodies inert, and relative ADR links as text", () => {
    const contents = [
      "---",
      "status: accepted",
      "date: 2026-10-01",
      "---",
      "",
      "# Use <img src=x onerror=alert(1)>",
      "",
      "## Context",
      "",
      "<script>alert(1)</script>",
      "",
      '<img src="x" onerror="alert(1)">',
      "",
      "[x](javascript:alert(1)) and [ADR-0004](0004-x.md) and [up](../README.md)",
      "",
      "---",
      "status: superseded",
      "---",
    ].join("\n");
    const parsed = parseAdrContent(contents);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const html = render(parsed.adr.body);
    expectInert(html);
    expect(html).not.toContain("<a");
    expect(html).not.toContain('href="0004-x.md"');
    expect(html).not.toContain("../README.md");
    expect(html).toContain("<span>ADR-0004</span>");
    expect(html).toContain("<span>up</span>");
    expect(html).not.toContain("2026-10-01");
    expect(html).toContain("<hr/>");
    expect(html).toContain("<h4>status: superseded</h4>");
    expect(renderToStaticMarkup(createElement("h1", null, parsed.adr.title))).toBe(
      "<h1>Use &lt;img src=x onerror=alert(1)&gt;</h1>",
    );
  });

  it("renders autolinked URLs only with allowed schemes", () => {
    const html = render("see https://example.com and www.example.org and javascript:alert(1)");
    expect(html).toContain('<a href="https://example.com/" rel="noopener noreferrer nofollow">');
    expect(html).toContain('<a href="http://www.example.org/" rel="noopener noreferrer nofollow">');
    expect(html).not.toMatch(/href="javascript/i);
  });
});

describe("safeLinkUrl", () => {
  it("allows only absolute http, https and mailto URLs", () => {
    expect(safeLinkUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeLinkUrl("http://example.com")).toBe("http://example.com/");
    expect(safeLinkUrl("mailto:a@example.com")).toBe("mailto:a@example.com");
    for (const unsafe of [
      "javascript:alert(1)",
      " javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
      "/relative",
      "//evil.example/x",
      "#fragment",
      "",
    ]) {
      expect(safeLinkUrl(unsafe)).toBe("");
    }
  });
});

describe("describeEvent", () => {
  it("reads only the catalog's typed fields and renders as escaped text", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const described = describeEvent("task.added", {
      title: hostile,
      position: 3,
      __proto__: { polluted: true },
      onClick: "alert(1)",
      dangerouslySetInnerHTML: { __html: "<script>x</script>" },
    });
    expect(described).toEqual({ text: `Added Task 3 "${hostile}"`, markdown: null });
    const html = renderToStaticMarkup(createElement("p", null, described.text));
    expect(html).toBe(
      "<p>Added Task 3 &quot;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot;</p>",
    );
  });

  it("leaves out mistyped fields and names unknown types only", () => {
    expect(describeEvent("task.added", { title: { toString: "x" }, position: "3" }).text).toBe(
      "Added Task",
    );
    expect(describeEvent("future.thing", { secret: "do not show" })).toEqual({
      text: "Event future.thing",
      markdown: null,
    });
    expect(describeEvent("scope.touched", null).text).toBe("Touched paths");
  });

  it("shows an unavailable Event as fixed text, whatever its payload holds", () => {
    const secret = canary();
    expect(describeEvent("event.unavailable", { message: secret })).toEqual({
      text: "Event details unavailable",
      markdown: null,
    });
  });

  it("names ADRs by number, quotes a reserved title as text and counts a sync", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const reserved = describeEvent("adr.reserved", {
      adrId: "00000000-0000-4000-8000-000000000000",
      number: 17,
      title: hostile,
      slug: "x",
      floor: 16,
    });
    expect(reserved).toEqual({ text: `Reserved ADR-0017 "${hostile}"`, markdown: null });
    expect(renderToStaticMarkup(createElement("p", null, reserved.text))).toBe(
      "<p>Reserved ADR-0017 &quot;&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot;</p>",
    );
    const synced = {
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      previousCommitSha: null,
      forced: false,
      added: 2,
      updated: 1,
      removed: 0,
      changes: [],
      truncated: false,
    };
    expect(describeEvent("adr.synced", synced).text).toBe(
      "Synced ADRs at 0123456: 2 added, 1 updated, 0 removed",
    );
    expect(describeEvent("adr.synced", { ...synced, forced: true }).text).toBe(
      "Synced ADRs at 0123456: 2 added, 1 updated, 0 removed (forced)",
    );
    expect(describeEvent("adr.reserved", { number: "17", title: 1 }).text).toBe("Reserved an ADR");
    expect(describeEvent("adr.synced", null).text).toBe("Synced ADRs");
  });

  it("names scratchpads by key and reads hostile titles as text", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const scratchpadId = "00000000-0000-4000-8000-000000000000";
    expect(
      describeEvent("scratchpad.created", {
        scratchpadId,
        key: "release",
        title: hostile,
        pinnedPosition: null,
      }).text,
    ).toBe(`Created scratchpad release "${hostile}"`);
    expect(
      describeEvent("scratchpad.updated", {
        scratchpadId,
        key: "release",
        revision: 2,
        fields: ["title", "body"],
      }).text,
    ).toBe("Edited scratchpad release (title, body)");
    expect(
      describeEvent("scratchpad.pin_changed", { scratchpadId, key: "release", from: null, to: 2 })
        .text,
    ).toBe("Pinned scratchpad release at 2");
    expect(
      describeEvent("scratchpad.pin_changed", { scratchpadId, key: "release", from: 2, to: null })
        .text,
    ).toBe("Unpinned scratchpad release");
    expect(describeEvent("scratchpad.archived", { scratchpadId, key: "release" }).text).toBe(
      "Archived scratchpad release",
    );
    expect(
      describeEvent("scratchpad.note_appended", {
        scratchpadId,
        key: "release",
        noteId: scratchpadId,
      }).text,
    ).toBe("Added a note to scratchpad release");
    expect(describeEvent("scratchpad.archived", null).text).toBe("Archived scratchpad");
  });

  it("hands Plan log entries to the markdown renderer", () => {
    const described = describeEvent("plan.log_appended", { message: "[x](javascript:alert(1))" });
    expect(described.markdown).toBe("[x](javascript:alert(1))");
    expectInert(render(described.markdown ?? ""));
  });

  it("describes a recorded decision as plain text, never markdown", () => {
    expect(
      describeEvent("plan.decision_recorded", { text: "Use [x](javascript:alert(1)) *now*" }),
    ).toEqual({ text: "Recorded a decision: Use [x](javascript:alert(1)) *now*", markdown: null });
    expect(describeEvent("plan.decision_recorded", { text: 42 })).toEqual({
      text: "Recorded a decision",
      markdown: null,
    });
  });
});
