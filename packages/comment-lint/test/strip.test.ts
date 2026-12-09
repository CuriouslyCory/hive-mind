import { describe, expect, it } from "vitest";
import { sameYamlData, stripComments } from "../src/strip.ts";

describe("stripComments", () => {
  it("removes own-line comments with their lines", () => {
    const source = "// header\n// more\nconst a = 1;\n/**\n * doc\n */\nexport const b = a;\n";
    expect(stripComments("a.ts", source)).toBe("const a = 1;\nexport const b = a;\n");
  });

  it("removes trailing and inline comments but keeps the code", () => {
    const source = "const a = 1; // trailing\nconst b = /* inline */ 2;\n";
    expect(stripComments("a.ts", source)).toBe("const a = 1;\nconst b = 2;\n");
  });

  it("does not leave two blank lines where a commented paragraph was", () => {
    const source = "const a = 1;\n\n// note\n\nconst b = 2;\n";
    expect(stripComments("a.ts", source)).toBe("const a = 1;\n\nconst b = 2;\n");
  });

  it("removes JSX comment containers, braces included", () => {
    const source =
      "export const A = () => (\n  <div>\n    {/* hidden */}\n    <span />\n  </div>\n);\n";
    expect(stripComments("a.tsx", source)).toBe(
      "export const A = () => (\n  <div>\n    <span />\n  </div>\n);\n",
    );
  });

  it("refuses an inline JSX comment between text, which would merge two children", () => {
    const source = "export const A = () => <p>hello{/* reason */}world</p>;\n";
    expect(() => stripComments("a.tsx", source)).toThrow(/remove it by hand/);
  });

  it("keeps a JSX container that also holds a directive", () => {
    const source = "const a = <div>{/* note */ /* @ts-expect-error reason */}</div>;\n";
    expect(stripComments("a.tsx", source)).toBe(
      "const a = <div>{ /* @ts-expect-error reason */}</div>;\n",
    );
  });

  it("refuses to drop an own-line JSX comment that separates two pieces of text", () => {
    const source =
      "export const A = () => (\n  <p>\n    hello\n    {/* reason */}\n    world\n  </p>\n);\n";
    expect(() => stripComments("a.tsx", source)).toThrow(/line 4: .*by hand/);
  });

  it("refuses to drop an inline JSX comment that joins text across a line break", () => {
    expect(() => stripComments("a.tsx", "const a = <p>hello{/* note */}\nworld</p>;\n")).toThrow(
      /remove it by hand/,
    );
    expect(() => stripComments("a.tsx", "const a = <p>hello\n{/* note */}world</p>;\n")).toThrow(
      /remove it by hand/,
    );
    expect(() => stripComments("a.tsx", "const a = <p>hello {/* note */}\nworld</p>;\n")).toThrow(
      /remove it by hand/,
    );
    expect(() => stripComments("a.tsx", "const a = <p>hello\n{/* note */}\n)</p>;\n")).toThrow(
      /remove it by hand/,
    );
  });

  it("keeps the braces of an empty block that held a comment", () => {
    const source = "try {\n  run();\n} catch { /* ignored */ }\n";
    expect(stripComments("a.tsx", source)).toBe("try {\n  run();\n} catch {}\n");
  });

  it("keeps the line break a multi-line comment held between tokens", () => {
    const source = "function f() {\n  return /* reason\n  continued */ 42;\n}\n";
    const stripped = stripComments("a.ts", source);
    expect(stripped).toBe("function f() {\n  return\n42;\n}\n");
    expect(new Function(`${stripped}; return f();`)()).toBeUndefined();
  });

  it("removes an inline CSS comment next to whitespace or a token that cannot merge", () => {
    expect(
      stripComments("a.css", ".a /* x */ .b { color: red/* y */; margin: 0/* z */ 1px; }\n"),
    ).toBe(".a .b { color: red; margin: 0 1px; }\n");
  });

  it("keeps an escaped space before a trailing CSS comment", () => {
    expect(stripComments("a.css", ".a { --x: foo\\ /*comment*/\n; }\n")).toBe(
      ".a { --x: foo\\ \n; }\n",
    );
  });

  it("keeps the whitespace after an escaped space before an inline CSS comment", () => {
    expect(stripComments("a.css", ".x\\ /* note */ .y { color: red; }\n")).toBe(
      ".x\\  .y { color: red; }\n",
    );
  });

  it("keeps the whitespace after a CSS hex escape's terminator", () => {
    expect(stripComments("a.css", ".\\31 /* reason */ a { color: red }\n")).toBe(
      ".\\31  a { color: red }\n",
    );
    expect(stripComments("a.css", ".\\78 /* note */ .y { color: red; }\n")).toBe(
      ".\\78  .y { color: red; }\n",
    );
    expect(stripComments("a.css", ".a { --x: \\31 /* note */\n; }\n")).toBe(
      ".a { --x: \\31 \n; }\n",
    );
    expect(stripComments("a.css", ".a { color: red /* note */; }\n")).toBe(".a { color: red ; }\n");
  });

  it("terminates a CSS hex escape that a comment ended", () => {
    expect(stripComments("a.css", ".\\78/* note */ a { color: red; }\n")).toBe(
      ".\\78  a { color: red; }\n",
    );
    expect(stripComments("a.css", ".\\78/* note */\na { color: red; }\n")).toBe(
      ".\\78 \na { color: red; }\n",
    );
  });

  it("does not treat escaped CSS punctuation as a token boundary", () => {
    expect(() => stripComments("a.css", "a { font-family: foo\\,/**/bar; }\n")).toThrow(
      /remove it by hand/,
    );
  });

  it("refuses an inline CSS comment whose removal could join or split tokens", () => {
    for (const source of [
      ".card/* reason */.active { color: red; }\n",
      "@media/* note */screen { .a { color: red; } }\n",
      ".a { margin: 0/**/.5px; color: #/**/fff; }\n",
      "div/**/span { color: red; }\n",
    ]) {
      expect(() => stripComments("a.css", source)).toThrow(/remove it by hand/);
    }
  });

  it("keeps the contents of a YAML block scalar", () => {
    const source = "message: |\n  # Welcome\n  hello # world\nnext: 1 # gone\n";
    expect(stripComments("a.yml", source)).toBe(
      "message: |\n  # Welcome\n  hello # world\nnext: 1\n",
    );
  });

  it("keeps the newline of a shell comment line that ends a continued command", () => {
    const source = "echo foo \\\n# note\necho bar\n";
    expect(stripComments("a.sh", source)).toBe("echo foo \\\n\necho bar\n");
    expect(stripComments("a.sh", "echo foo \\\\\n# note\necho bar\n")).toBe(
      "echo foo \\\\\necho bar\n",
    );
  });

  it("keeps an escaped space before a trailing shell comment", () => {
    const source = "printf '<%s>\\n' foo\\  # note\nprintf 'bar\\n'\n";
    expect(stripComments("a.sh", source)).toBe("printf '<%s>\\n' foo\\ \nprintf 'bar\\n'\n");
  });

  it("refuses to strip YAML when removing a comment would change its data", () => {
    expect(() => stripComments("a.yml", "message: |+\n  hello\n# comment\n\nnext: yes\n")).toThrow(
      /change the YAML's data/,
    );
  });

  it("keeps a non-breaking space that ends a shell word before a trailing comment", () => {
    expect(stripComments("a.sh", "printf '<%s>\\n' foo\u00a0 # note\n")).toBe(
      "printf '<%s>\\n' foo\u00a0\n",
    );
  });

  it("keeps a line break held by a comment with any ECMAScript line terminator", () => {
    for (const terminator of ["\r", "\u2028", "\u2029"]) {
      const source = `function f() {\n  return /* reason${terminator} continued */ 42;\n}\n`;
      expect(stripComments("a.ts", source)).toBe("function f() {\n  return\n42;\n}\n");
    }
  });

  it("keeps an ECMAScript line terminator that ends a line comment", () => {
    for (const terminator of ["\r", "\u2028", "\u2029"]) {
      const source = `function f() { return // reason${terminator}42; }\n`;
      expect(stripComments("a.ts", source)).toBe("function f() { return\n42; }\n");
    }
  });

  it("keeps the separator after a CSS hex escape when removing a whole comment line", () => {
    expect(stripComments("a.css", ".\\78\n/* note */\na { color: red; }\n")).toBe(
      ".\\78\n\na { color: red; }\n",
    );
    expect(stripComments("a.css", ".\\78\r\n/* note */\r\na { color: red; }\r\n")).toBe(
      ".\\78\r\n\na { color: red; }\r\n",
    );
  });

  it("keeps the separator after a CSS hex escape when a comment starts the next line", () => {
    expect(stripComments("a.css", ".\\78\n/* note */ a { color: red; }\n")).toBe(
      ".\\78\n a { color: red; }\n",
    );
  });

  it("compares YAML data after a comment is deleted by hand", () => {
    const original = "a: |+\n  hello\n# note\n\nb: 1\n";
    expect(sameYamlData(original, "a: |+\n  hello\n\nb: 1\n")).toBe(false);
    expect(sameYamlData("a: 1 # note\nb: 2\n", "a: 1\nb: 2\n")).toBe(true);
  });

  it("refuses a YAML strip that changes a value hidden by a colliding key", () => {
    expect(() => stripComments("a.yml", '1: |+\n  hello\n# note\n\n"1": overwrite\n')).toThrow(
      /change the YAML's data/,
    );
  });

  it("uses CSS whitespace rules when removing a selector separator", () => {
    expect(stripComments("a.css", ".a\u1680/* note */ .b { color: red; }\n")).toBe(
      ".a\u1680 .b { color: red; }\n",
    );
  });

  it("keeps directives", () => {
    const source = "// biome-ignore lint/style: reason\nconst a = 1; // gone\n";
    expect(stripComments("a.ts", source)).toBe(
      "// biome-ignore lint/style: reason\nconst a = 1;\n",
    );
  });

  it("strips CSS, YAML and shell comments", () => {
    expect(stripComments("a.css", "/* a */\n.x { color: red; /* b */ }\n")).toBe(
      ".x { color: red; }\n",
    );
    expect(stripComments("a.yml", "# a\nkey: value # b\n")).toBe("key: value\n");
    expect(stripComments("a.sh", "#!/bin/sh\n# a\necho hi # b\n")).toBe("#!/bin/sh\necho hi\n");
  });
});
