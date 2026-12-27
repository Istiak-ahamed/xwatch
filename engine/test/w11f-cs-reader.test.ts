/** WAVE11 W11F (28 Dec 2026): XWATCH-0.2.10-LIST.md items 3, 9, 10, 11, 12, 13 (C# reader). Rules.md 1: never silent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mapFiles, type MapResult } from "../src/mapper/map.ts";

type F = { path: string; text: string };
const at = (r: MapResult, path = "/x") => ({
  kinds: r.localChecks.filter((c) => c.path === path).map((c) => (c.weak ? `~${c.kind}` : c.kind)).sort(),
  skipped: r.localSkipped.filter((s) => s.path === path).map((s) => s.reason),
});
const QUIET = { kinds: [], skipped: [] };
const listed = (r: { kinds: string[]; skipped: string[] }) => r.kinds.includes("cmd_injection") || r.skipped.length > 0;
const csproj: F = { path: "App.csproj", text: `<Project Sdk="Microsoft.NET.Sdk.Web"></Project>` };
const svc: F = { path: "A/Svc.cs", text: `using System.Diagnostics;\nnamespace App;\npublic class Svc\n{\n    public string RunPing(string host)\n    {\n        Process.Start("/bin/sh", "-c ping " + host);\n        return "";\n    }\n    public string Run<T>(string host) => RunPing(host);\n}\n` };
const ctl = (extra: string, call: string, usings = ""): F => ({
  path: "C.cs",
  text: `using System.Diagnostics;\nusing Microsoft.AspNetCore.Mvc;\n${usings}namespace App;\npublic class C : ControllerBase\n{\n${extra}    [HttpGet("/x")]\n    public IActionResult Handler([FromQuery] string h)\n    {\n        var s2 = ${call};\n        return Ok();\n    }\n}\n`,
});
const field = `    private readonly Svc _svc;\n    public C(Svc x) { _svc = x; }\n`;

test("W11F-3: `!.`, generics, multi-line receivers and the SILENT probe `_svc.Missing<string>(h)` hit or list; twins quiet", () => {
  for (const call of ["_svc!.RunPing(h)", "_svc.Run<string>(h)", "_svc?.Run<string>(h)", "_svc!.Run<string>(h)", "_svc\n            .RunPing(h)", "_svc!\n            .Run<string>(h)"]) {
    assert.deepEqual(at(mapFiles([csproj, svc, ctl(field, call)])).kinds, ["cmd_injection"], call);
    assert.deepEqual(at(mapFiles([csproj, svc, ctl(field, call.replace("(h)", `("x")`))])), QUIET, `twin ${call}`);
  }
  for (const call of ["_svc.Missing<string>(h)", "_svc?.Missing<string>(h)", "_svc!.Missing<string>(h)", "this._svc?.Missing<string>(h)", "_svc\n   .Missing<string>(h)"]) {
    assert.ok(listed(at(mapFiles([csproj, svc, ctl(field, call)]))), call);
    assert.deepEqual(at(mapFiles([csproj, svc, ctl(field, call.replace("(h)", `("x")`))])), QUIET, `twin ${call}`);
  }
});

test("W11F-10/11: re-test on main: top-level static local functions and a helper in another file from a minimal-API lambda", () => {
  const prog = (call: string, tail = ""): F => ({ path: "Program.cs", text: `using System.Diagnostics;\nvar builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\napp.MapGet("/x", (string h) => ${call});\napp.Run();\n${tail}` });
  const local = `static string RunPing(string host) { Process.Start("/bin/sh", "-c ping " + host); return ""; }\n`;
  const block = `static string RunPing(string host)\n{\n    Process.Start("/bin/sh", "-c ping " + host);\n    return "";\n}\n`;
  for (const t of [local, block]) {
    assert.deepEqual(at(mapFiles([csproj, prog("RunPing(h)", t)])).kinds, ["cmd_injection"]);
    assert.deepEqual(at(mapFiles([csproj, prog(`RunPing("x")`, t)])), QUIET);
  }
  const helper: F = { path: "Helpers.cs", text: `using System.Diagnostics;\npublic static class Helpers\n{\n    public static string Ping(string host) { Process.Start("/bin/sh", "-c ping " + host); return ""; }\n}\n` };
  assert.deepEqual(at(mapFiles([csproj, helper, prog("Helpers.Ping(h)")])).kinds, ["cmd_injection"]);
  assert.deepEqual(at(mapFiles([csproj, helper, prog(`Helpers.Ping("x")`)])), QUIET);
});

test("W11F-12/13: csAngleEnd-unresolved generics are listed; receiver split over blank lines is matched", () => {
  for (const g of ["<int*>", "<Func<int, int> = null>"]) {
    assert.ok(listed(at(mapFiles([csproj, svc, ctl(field, `_svc.Missing${g}(h)`)]))), g);
    assert.deepEqual(at(mapFiles([csproj, svc, ctl(field, `_svc.Missing${g}("x")`)])), QUIET, g);
  }
  for (const gap of ["\n\n\n", "\n\n\n\n\n\n", " /* a */\n\n /* b */\n\n"]) {
    assert.deepEqual(at(mapFiles([csproj, svc, ctl(field, `_svc${gap}.RunPing(h)`)])).kinds, ["cmd_injection"], JSON.stringify(gap));
  }
});

/* ---- item 9: past the .cs file cap, a library-type local called with input is noise ---- */
const filler = Array.from({ length: 300 }, (_, i): F => ({ path: `B/F${String(i).padStart(3, "0")}.cs`, text: `namespace App;\npublic class F${i} { }\n` }));
test("W11F-9: past the file cap, a local of a library type (StreamWriter, SqlCommand) called with input is not listed; a project-typed local still is", () => {
  const usings = "using System.IO;\nusing System.Data.SqlClient;\n";
  const body = (decl: string, call: string) => ctl(`    public void M() { ${decl} }\n`, call, usings);
  for (const [decl, call] of [
    [`var w = new StreamWriter("a.txt");`, "w.WriteLine(h)"],
    [`StreamWriter w = null;`, "w.WriteLine(h)"],
    [`SqlCommand cmd = null;`, "cmd.Prepare(h)"],
  ]) {
    assert.deepEqual(at(mapFiles([csproj, ...filler, body(decl, call)])), QUIET, `${decl} ${call}`);
  }
  // a type the table missed and no using for it: still listed (fails closed)
  assert.ok(listed(at(mapFiles([csproj, ...filler, body(`Other w = null;`, "w.RunPing(h)")]))));
  // a project type with the same simple name as a library one is not hidden
  const proj: F = { path: "Zz/StreamWriter.cs", text: `namespace App;\npublic class StreamWriter\n{\n    public string WriteLine(string x) { return ""; }\n}\n` };
  assert.ok(listed(at(mapFiles([csproj, ...filler, body(`StreamWriter w = null;`, "w.WriteLine(h)"), proj]))));
});

/* ---- W11F-B (review PR44 MEDIUM, fail-open): a framework basename + a visible namespace is not proof while the table is partial ---- */
const usingsB = "using System.IO;\nusing System.Data.SqlClient;\n";
const bodyB = (decl: string, call: string, usings = usingsB) => ctl(`    public void M() { ${decl} }\n`, call, usings);
const projSW = (path = "Zz/Helpers.cs"): F => ({ path, text: `namespace App;\npublic class StreamWriter\n{\n    public string WriteLine(string x) { return ""; }\n}\n` });
test("W11F-B: `class StreamWriter` declared in an unread file not named StreamWriter.cs: the call is listed; twin quiet", () => {
  assert.ok(listed(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, "w.WriteLine(h)"), projSW()]))));
  // (a `var w = new T(...)` local is not typed by the reader at all, project type or not: a separate gap, not this fix)
  // any CS_FRAMEWORK name, not only the W11F ones: a project `class Process` in an unread file
  const projProc: F = { path: "Zz/Run.cs", text: `namespace App;\npublic static class Process\n{\n    public static string Go(string x) { return ""; }\n}\n` };
  assert.ok(listed(at(mapFiles([csproj, ...filler, bodyB("", "Process.Go(h)"), projProc]))));
  assert.deepEqual(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, `w.WriteLine("x")`), projSW()])), QUIET);
  // a declaration split over a line break, a record / struct / interface form
  for (const decl of ["public class\nStreamWriter { }", "public record struct StreamWriter(int A);", "public interface StreamWriter { }"]) {
    assert.ok(listed(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, "w.WriteLine(h)"), { path: "Zz/H.cs", text: `namespace App;\n${decl}\n` }]))), decl);
  }
});

test("W11F-B: the W11F-9 noise case stays quiet when no unread file declares the name", () => {
  const other: F = { path: "Zz/Helpers.cs", text: `namespace App;\npublic class Helpers { public void StreamWriterLike() { } }\n` };
  for (const [decl, call] of [[`var w = new StreamWriter("a.txt");`, "w.WriteLine(h)"], [`SqlCommand cmd = null;`, "cmd.Prepare(h)"]]) {
    assert.deepEqual(at(mapFiles([csproj, ...filler, bodyB(decl, call), other])), QUIET, decl);
  }
});

test("W11F-B: `using StreamWriter = <not System.IO.StreamWriter>;` is unresolved (partial and whole table); the framework target stays quiet", () => {
  for (const alias of ["using StreamWriter = App.MyWriter;\n", "using StreamWriter = Acme.IO.StreamWriter;\n", "global using StreamWriter = App.MyWriter;\n"]) {
    assert.ok(listed(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, "w.WriteLine(h)", usingsB + alias)]))), `partial ${alias}`);
    assert.ok(listed(at(mapFiles([csproj, bodyB(`StreamWriter w = null;`, "w.WriteLine(h)", usingsB + alias)]))), `whole ${alias}`);
    assert.deepEqual(at(mapFiles([csproj, bodyB(`StreamWriter w = null;`, `w.WriteLine("x")`, usingsB + alias)])), QUIET, `twin ${alias}`);
  }
  // a qualifier re-pointed by an alias, whole table
  assert.ok(listed(at(mapFiles([csproj, bodyB("", "Path.Combine(h)", usingsB + "using Path = App.Paths;\n")]))));
  for (const alias of ["using StreamWriter = System.IO.StreamWriter;\n", "using StreamWriter = global::System.IO.StreamWriter;\n"]) {
    assert.deepEqual(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, "w.WriteLine(h)", usingsB + alias)])), QUIET, alias);
  }
});

test("W11F-B: an unread .cs file that cannot be scanned (skipped, truncated listing, over the scan budget) keeps a W11F library type listed", async () => {
  const { MAX_CS_DECL_FILES } = await import("../src/mapper/xfile.ts");
  const call = bodyB(`StreamWriter w = null;`, "w.WriteLine(h)");
  assert.ok(listed(at(mapFiles([csproj, ...filler, call], [{ path: "Zz/Gen.cs", reason: "file_too_large" }]))));
  assert.ok(listed(at(mapFiles([csproj, ...filler, call], [], true))));
  const many = Array.from({ length: MAX_CS_DECL_FILES + 300 }, (_, i): F => ({ path: `D/G${String(i).padStart(5, "0")}.cs`, text: `namespace App;\npublic class G${i} { }\n` }));
  assert.ok(listed(at(mapFiles([csproj, ...many, call]))));
  // twin: the same many-file repo under the scan budget is quiet (the budget, not the file count past the cap, lists it)
  assert.deepEqual(at(mapFiles([csproj, ...many.slice(0, MAX_CS_DECL_FILES), call])), QUIET);
  // twin: the same input with a literal argument
  assert.deepEqual(at(mapFiles([csproj, ...filler, bodyB(`StreamWriter w = null;`, `w.WriteLine("x")`)], [{ path: "Zz/Gen.cs", reason: "file_too_large" }])), QUIET);
});

test("W11F-B: a project-wide alias (`global using` in another file, read or unread; csproj `<Using Alias>`) re-points a framework name: listed", () => {
  const call = bodyB(`StreamWriter w = null;`, "w.WriteLine(h)"), twin = bodyB(`StreamWriter w = null;`, `w.WriteLine("x")`);
  const gu = (path: string, target = "App.MyWriter"): F => ({ path, text: `global using StreamWriter = ${target};\n` });
  // read file, whole table (sorts first, so also read past the cap)
  assert.ok(listed(at(mapFiles([csproj, gu("A/GlobalUsings.cs"), call]))));
  assert.ok(listed(at(mapFiles([csproj, gu("A/GlobalUsings.cs"), ...filler, call]))));
  // unread file past the cap
  assert.ok(listed(at(mapFiles([csproj, ...filler, call, gu("Zz/GlobalUsings.cs")]))));
  // csproj alias, both attribute orders
  for (const u of [`<Using Include="App.MyWriter" Alias="StreamWriter" />`, `<Using Alias="StreamWriter" Include="App.MyWriter" />`]) {
    const pj: F = { path: "App.csproj", text: `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup>${u}</ItemGroup></Project>` };
    assert.ok(listed(at(mapFiles([pj, call]))), u);
    assert.deepEqual(at(mapFiles([pj, twin])), QUIET, `twin ${u}`);
  }
  // twins: a literal argument; an alias to the framework type itself
  assert.deepEqual(at(mapFiles([csproj, gu("A/GlobalUsings.cs"), twin])), QUIET);
  assert.deepEqual(at(mapFiles([csproj, gu("A/GlobalUsings.cs", "System.IO.StreamWriter"), call])), QUIET);
  const pjFw: F = { path: "App.csproj", text: `<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><Using Include="System.IO.StreamWriter" Alias="StreamWriter" /></ItemGroup></Project>` };
  assert.deepEqual(at(mapFiles([pjFw, call])), QUIET);
});
