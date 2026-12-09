import { describe, expect, it } from "vitest";
import { findComments, isDirective, isScanned } from "../src/scan.ts";

const texts = (path: string, source: string) =>
  findComments(path, source).map((c) => c.text.trim());

describe("findComments", () => {
  it("reads a url( name whose hex escape ends with CRLF", () => {
    const source =
      "a { background: u\\72\r\nl(/*segment*/image.png); }\nb { color: red; } /* real */";
    expect(texts("a.css", source)).toEqual(["real"]);
  });

  it("does not read a hash or at-keyword token as url(", () => {
    expect(texts("a.css", "a { --x: #url(/*note*/x); --y: @url(/*at*/y); }")).toEqual([
      "note",
      "at",
    ]);
  });

  it("reads a hex escape and its terminating whitespace as part of an unquoted URL", () => {
    const source = [
      "a { background: url(/images\\20 x/*icon*/); }",
      "b { background: url(foo\\20\r\nbar/*data*/); }",
      "c { color: red; } /* real */",
    ].join("\n");
    expect(texts("a.css", source)).toEqual(["real"]);
  });

  it("finds line and block comments in TypeScript but not comment-like strings", () => {
    const source = [
      "// first",
      'const url = "http://example.com"; // trailing',
      "const re = /\\/\\/ not a comment/;",
      "const t = `/* not a comment */`;",
      "/** doc */",
      "export const x = 1;",
    ].join("\n");
    expect(texts("a.ts", source)).toEqual(["first", "trailing", "* doc"]);
  });

  it("reports one-indexed start and end lines", () => {
    const [comment] = findComments("a.ts", "\n/*\n a\n*/\nconst x = 1;\n");
    expect(comment).toMatchObject({ line: 2, endLine: 4, kind: "block" });
  });

  it("finds JSX comments in tsx", () => {
    const source = "export const A = () => (\n  <div>\n    {/* hidden */}\n  </div>\n);\n";
    expect(texts("a.tsx", source)).toEqual(["hidden"]);
  });

  it("finds CSS comments outside strings", () => {
    const source = '/* a */\n.x { content: "/* b */"; }\n.y { color: red; /* c */ }\n';
    expect(texts("a.css", source)).toEqual(["a", "c"]);
  });

  it("finds YAML comments but not hashes inside values", () => {
    const source = '# top\nkey: "value # not"\nother: it\'s # yes\nurl: a#b\n';
    expect(texts("a.yml", source)).toEqual(["top", "yes"]);
  });

  it("leaves hashes inside YAML block scalars and multi-line quoted scalars alone", () => {
    const source = [
      "message: |",
      "  # Welcome",
      "  hello # world",
      "",
      "folded: >-",
      "  a # b",
      "steps:",
      "  - run: |",
      "      # shell, not YAML",
      "    env: { A: '#' } # after the block",
      'quoted: "first',
      '  # still the string" # real',
      'plain: echo "a # cut"',
    ].join("\n");
    expect(texts("a.yml", source)).toEqual(["after the block", "real", 'cut"']);
  });

  it("treats anchored and tagged block scalars as block scalars", () => {
    const source = [
      "message: &welcome |",
      "  # Welcome",
      "tagged: !!str >-",
      "  # folded",
      "items:",
      "  - &item |",
      "    # item",
      "after: 1 # real",
    ].join("\n");
    expect(texts("a.yml", source)).toEqual(["real"]);
  });

  it("reads quoted values after colons in JSON-style flow mappings", () => {
    const source = 'data: {"message":"hello # world"} # real\nlist: ["a#b", "c # d"]\n';
    expect(texts("a.yml", source)).toEqual(["real"]);
  });

  it("keeps a block scalar whose indicator is on its own line", () => {
    const source = "message:\n  |\n    # Welcome\n    hello # world\nnext: 1 # real\n";
    expect(texts("a.yml", source)).toEqual(["real"]);
  });

  it("skips unquoted CSS url tokens", () => {
    const source =
      'a { background: url(/images/*icon*/hero.png); } /* real */\nb { c: url( "/*x*/" ); }\n';
    expect(texts("a.css", source)).toEqual(["real"]);
  });

  it("skips CSS escapes outside strings", () => {
    const source = 'a { --x: foo\\/*payload*/; } .b\\"c { color: red; } /* real */\n';
    expect(texts("a.css", source)).toEqual(["real"]);
  });

  it("skips unquoted CSS url tokens spelled with escapes", () => {
    const source = "a { background: u\\72l(/*segment*/image.png); } /* real */\n";
    expect(texts("a.css", source)).toEqual(["real"]);
  });

  it("scans url( followed by long whitespace in linear time", () => {
    const source = `a { b: url(${" ".repeat(200_000)}`;
    const started = performance.now();
    expect(texts("a.css", source)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("parses .cjs files as CommonJS", () => {
    expect(texts("a.cjs", "if (require.main !== module) return;\n// real\n")).toEqual(["real"]);
  });

  it("reads quoted values after anchors and tags", () => {
    const source = [
      'message: &greeting "hello # world" # real',
      "tagged: !!str 'a # b'",
      "items:",
      '  - &item !local "c # d"',
      'flow: [&x "e # f", !t "g # h"]',
    ].join("\n");
    expect(texts("a.yml", source)).toEqual(["real"]);
  });

  it("skips the shebang, parameter expansions and heredoc bodies in shell", () => {
    const source = [
      "#!/bin/sh",
      "# real",
      `echo "$\{#list} $#" # trailing`,
      "cat <<'EOF'",
      "#!/bin/sh",
      "# inside heredoc",
      "EOF",
      "echo done",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "trailing"]);
  });

  it("starts a shell comment only at a word boundary", () => {
    const source = [
      "echo foo\\ #bar",
      'echo "a"#b',
      "echo a;# after semicolon",
      "echo a\\  # after escape",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["after semicolon", "after escape"]);
  });

  it("reads a hash inside a parameter expansion as data", () => {
    const source = [
      "printf '<%s>\\n' ${value:-hello # world} # real",
      "echo ${outer:-${inner:-a # b}} done # after",
      "echo ${multi:-first",
      "# still inside}",
      "# comment",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after", "comment"]);
  });

  it("tracks quotes inside command substitutions and ANSI-C strings", () => {
    const source = [
      `printf '%s\\n' "$(printf '%s' "hello # world")" # real`,
      "printf '%s\\n' $'it\\'s # data' # ansi",
      "echo $(echo a # inner",
      ") # outer",
      "echo $(( 16#ff )) `echo b # tick` # end",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "ansi", "inner", "outer", "tick", "end"]);
  });

  it("keeps a substitution open past the patterns of a case statement", () => {
    const source = [
      `printf '%s\\n' "$(case x in x) printf '%s' "hello # world";; esac)" # real`,
      "out=$(case $1 in",
      "  a) echo a ;; # pattern a",
      "  (b) echo b ;;",
      "esac) # after",
      "echo case # word",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "pattern a", "after", "word"]);
  });

  it("keeps a process substitution inside its word", () => {
    const source = ["printf '<%s>\\n' <(printf ok)#suffix", "diff <(a) >(b) # real"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("finds comments inside backtick substitutions", () => {
    const source = [
      "printf '%s\\n' `echo ok # explanation",
      "`",
      "x=`echo ok # inner` # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["explanation", "inner", "after"]);
  });

  it("ends a case statement only at esac in reserved-word position", () => {
    const source = [
      `printf '%s\\n' "$(case y in x) echo esac;; y) printf '%s' "hello # world";; esac)" # real`,
      "v=$(case z in esac) # empty",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "empty"]);
  });

  it("joins continued lines before matching an unquoted heredoc terminator", () => {
    const source = [
      "cat <<EOF",
      "hello\\",
      "EOF",
      "# payload",
      "EOF",
      "cat <<'END'",
      "line\\",
      "END",
      "# real",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("reads a hash inside an extended glob as data", () => {
    const source = ["printf '<%s>\\n' @(foo|#bar) !(a|#b) # real", "ls +(x|*(#y)) # after"].join(
      "\n",
    );
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("joins a heredoc delimiter continued onto the next line", () => {
    const source = ["cat <<E\\", "OF", "E", "# payload", "EOF", "# real"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("opens a case statement used as a condition", () => {
    const source = [
      `printf '%s\\n' "$(if case x in x) printf '%s' "hello # world";; esac; then :; fi)" # real`,
      `v=$(while case y in y) false;; esac; do :; done) # after`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("reads parentheses and hashes in a conditional regex as data", () => {
    const source = [
      '[[ "x#suffix" =~ (x)#suffix ]] && echo match # real',
      "if [[ $a =~ ^(b|#c)$ ]]; then :; fi # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("reads a heredoc body only after its own command's newline", () => {
    const source = ["cat <<EOF $(true", "EOF", ")", "# payload", "EOF", "# real"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("honours escaped quotes in a backtick inside double quotes", () => {
    const source = "printf '%s\\n' \"`printf '%s' \\\"hello # world\\\"`\" # real";
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("opens a case statement only when its keyword is in command position", () => {
    const source = [
      `printf '%s\\n' "$(echo if case)" "hello # world" # real`,
      `printf '%s\\n' "$(echo \\; case)" "hello # world" # escaped`,
      `printf '%s\\n' "$(echo \\;if case)" "hello # world" # word`,
      "if ! case x in x) :;; esac; then :; fi # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "escaped", "word", "after"]);
  });

  it("closes an empty case statement whose discriminant is a quoted word", () => {
    const source = [
      `printf '%s\\n' "$(case "a b" in esac)" "hello # world" # real`,
      `printf '%s\\n' "$(case $(echo in) in esac)" "hello # world" # nested`,
      `printf '%s\\n' "$(case in in esac)" "hello # world" # keyword`,
      "case x",
      "in esac # newline",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "nested", "keyword", "newline"]);
  });

  it("keeps a command position across a line continuation", () => {
    const source = [
      `printf '%s\\n' "$(\\`,
      `case x in x) printf '%s' "hello # world";; esac)" # real`,
      "case y in \\",
      "esac # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("skips line continuations between the words of a case header", () => {
    const source = [
      `printf '%s\\n' "$(case x \\`,
      `in esac)" "hello # world" # real`,
      `printf '%s\\n' "$(case \\`,
      `y in esac)" "hello # world" # after`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("recognizes a reserved word split by a line continuation", () => {
    const source = [
      `printf '%s\\n' "$(ca\\`,
      `se x in x) printf '%s' "hello # world";; es\\`,
      `ac)" # real`,
      `[\\`,
      `[ "x#y" =~ (x)#y ]] && echo match # after`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("keeps command position after a comment that ends in a backslash", () => {
    const source = [
      `printf '%s\\n' "$(`,
      "# note \\",
      `case x in x) printf '%s' "hello # world";; esac)" # real`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["note \\", "real"]);
  });

  it("does not treat a keyword after a redirection or in a pattern as a command", () => {
    const source = [
      `printf '%s\\n' "$(case x in case) printf '%s' "hello # world";; esac)" # real`,
      `echo "$(echo hi) case" # after`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("reads $(( and (( that open a subshell rather than arithmetic", () => {
    const source = [
      "echo $((echo hi) # explanation",
      ")",
      "# another",
      "( (echo ok) # inner",
      ")",
      "echo $(( (1 + 2) * 3 )) # math",
      "(( x = (1) )) # command",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["explanation", "another", "inner", "math", "command"]);
  });

  it("keeps the outer case header when a case in its discriminant closes", () => {
    const source = [
      `printf '%s\\n' "$(case "$(case x in esac)" in esac)" "hello # world" # real`,
      `printf '%s\\n' "$(case $(case y in y) :;; esac) in esac)" "hello # world" # after`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("reads keywords in case patterns as patterns", () => {
    const source = [
      `printf '%s\\n' "$(case y in x) :;; case) :;; y) printf '%s' ok;; esac)" "hello # world" # real`,
      `printf '%s\\n' "$(case y in (if) :;& [[) :;;& (y) printf '%s' ok;; esac)" "hello # world" # after`,
      `printf '%s\\n' "$(case y in y) case z in z) printf '%s' ok;; esac;; case) :;; esac)" "hello # world" # nested`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after", "nested"]);
  });

  it("keeps command position after coproc and its optional name", () => {
    const source = [
      `printf '%s\\n' "$(coproc case x in x) printf '%s' "hello # world";; esac)" # real`,
      `coproc [[ "x#y" =~ (x)#y ]] # after`,
      `coproc named case y in y) printf '%s' "hello # world";; esac # name`,
      "coproc cat case # word",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after", "name", "word"]);
  });

  it("keeps each case statement's pattern position on its own frame", () => {
    const source = [
      `echo "$(case x in $(case y in y) printf x;; esac)|case) printf "%s" "hello # world";; esac)" # real`,
      `echo "$(case x in x|esac) printf "%s" "hello # world";; esac)" # after`,
      `printf '%s\\n' "$(case y in "$(case x in esac)"|case) :;; y) printf '%s' ok;; esac)" "hello # world" # quoted`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after", "quoted"]);
  });

  it("closes a conditional after its regex operand", () => {
    const source = [
      '[[ "x" =~ (x)y ]] && echo match',
      "( cat <<END )",
      "# heredoc body",
      "END",
      "echo done # real",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("keeps || inside a regex operand of a conditional", () => {
    const source = [
      `[[ "#bar" =~ foo||#bar ]] && echo match # real`,
      `[[ a == a || b =~ c ]] && [[ x ]] # after`,
      `[[ "#bar" =~ $([[ a == a ]] && printf foo)||#bar ]] && echo match # nested`,
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after", "nested"]);
  });

  it("ignores comment text when telling $(( arithmetic from a subshell", () => {
    const source = ['echo "$((echo hi # ))', ") # real", ')"', "echo $(( 16#ff )) # after"].join(
      "\n",
    );
    expect(texts("a.sh", source)).toEqual(["))", "real", "after"]);
  });

  it("ends an ANSI-C heredoc delimiter segment at a NUL", () => {
    const source = ["cat <<$'E\\c@F'", "# body", "E", "# real"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("opens a conditional timed with time -p", () => {
    const source = `time -p [[ "x#suffix" =~ (x)#suffix ]] && echo match # real`;
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("keeps an unparenthesized regex alternation inside a conditional word", () => {
    const source = [
      `[[ "#bar" =~ foo|#bar ]] && echo match # real`,
      "[[ a == a && b == b || c ]] # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("keeps the backslash of an unrecognized ANSI-C escape in a heredoc delimiter", () => {
    const source = ["cat <<$'E\\z'", "# payload", "Ez", "# more payload", "E\\z", "# real"].join(
      "\n",
    );
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("reads a heredoc declared in a case arm after esac closes it", () => {
    const source = [
      "case x in x) cat <<EOF;; esac",
      "# payload",
      "EOF",
      "( cat <<END )",
      "# more",
      "END",
      "echo done # real",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("treats a non-breaking space as word content", () => {
    expect(texts("a.sh", "printf '<%s>\\n' foo\u00a0#bar # real")).toEqual(["real"]);
  });

  it("opens a case statement inside a function body", () => {
    const source = [
      `printf '%s\\n' "$(function f { case x in x) printf '%s' "hello # world";; esac; }; f)" # real`,
      "g() { case y in y) :;; esac; } # after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real", "after"]);
  });

  it("decodes Unicode escapes in an ANSI-C heredoc delimiter", () => {
    const source = ["cat <<$'\\u0045OF'", "# data", "EOF", "# real"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("starts a backtick substitution at a word boundary", () => {
    expect(texts("a.sh", "x=`# note\necho ok`\n")).toEqual(["note"]);
  });

  it("decodes an ANSI-C quoted heredoc delimiter", () => {
    const source = [
      "cat <<$'EOF'",
      "# data",
      "EOF",
      "cat <<$'E\\x4fF'",
      "# more",
      "EOF",
      "# real",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("applies double-quote escapes to a heredoc delimiter", () => {
    const source = ['cat <<"E\\\\OF"', "hello", "E\\OF", "# real", "echo done"].join("\n");
    expect(texts("a.sh", source)).toEqual(["real"]);
  });

  it("keeps the word boundary across an escaped newline", () => {
    const source = [
      "printf '%s\\n' foo\\",
      "#joined",
      "printf '%s\\n' foo \\",
      "#after space",
      "echo done # real \\",
      "#next line",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["after space", "real \\", "next line"]);
  });

  it("skips heredoc bodies whatever their delimiter, but not here-strings or shifts", () => {
    const source = [
      "cat <<123",
      "# numeric delimiter body",
      "123",
      "cat <<'END-OF-TEXT' # opener",
      "# quoted punctuated body",
      "END-OF-TEXT",
      'jq . <<<"$x" # here-string',
      "echo $((1 << 2)) # shift",
      "cat <<-E\\OF",
      "\t# tab-indented body",
      "\tEOF",
      "# after",
    ].join("\n");
    expect(texts("a.sh", source)).toEqual(["opener", "here-string", "shift", "after"]);
  });

  it("marks directives", () => {
    const comments = findComments(
      "a.ts",
      "// biome-ignore lint/x: y\n// @ts-expect-error z\n// plain\n",
    );
    expect(comments.map((c) => c.directive)).toEqual([true, true, false]);
  });

  it("treats the version tag after a pinned GitHub Action as a directive", () => {
    const source = [
      "- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "- name: node",
      "  uses: actions/setup-node@3d3c42e5aac5ba805825da76410c181273ba90b1 # v4.0.0",
      "- uses: actions/checkout@v7 # v7.0.1",
      '- uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" # v7.0.1',
      "- uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1' # v7.0.1",
      '- uses: "actions/checkout@v7" # v7.0.1',
      "- not-uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "# v7.0.1",
      "",
    ].join("\n");
    expect(findComments("a.yml", source).map((c) => c.directive)).toEqual([
      true,
      true,
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
    const shell = "echo uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n";
    expect(findComments("a.sh", shell).map((c) => c.directive)).toEqual([false]);
  });
});

describe("isDirective", () => {
  it("accepts tool directives and rejects prose", () => {
    expect(isDirective('/ <reference types="vite/client" />')).toBe(true);
    expect(isDirective("* @jsxImportSource react ")).toBe(true);
    expect(isDirective(" webpackIgnore: true ")).toBe(true);
    expect(isDirective(" uses @ts-expect-error below")).toBe(false);
  });
});

describe("isScanned", () => {
  it("covers source, styles, YAML and shell, not docs or data", () => {
    expect(["a.ts", "b.tsx", "c.mjs", "d.css", "e.yml", "f.yaml", "g.sh"].every(isScanned)).toBe(
      true,
    );
    expect(["a.md", "b.json", "c.sql", ".gitignore"].some(isScanned)).toBe(false);
  });
});
