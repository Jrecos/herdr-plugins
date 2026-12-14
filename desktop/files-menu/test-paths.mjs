// Run with Node 22.15+ using `node desktop/files-menu/test-paths.mjs`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, mkdir, rm, access } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

const modules = {
  "gpui-kit": "export class View {}; export const div = null, svg = null;",
  "gpui-base": "export const v_flex = null, h_flex = null;",
  herdr: `export const {exec, hc, props} = globalThis.menuTest;
    export const run=null, closeOverlay=null, openOverlay=null, theme=null,
      keys=null, terminals=null, spaces=null, panes=null, setShared=null;`,
};
const calls = [];
let text;
globalThis.menuTest = {
  props: () => ({ tab: "pane", target: { terminal: "host/terminal" } }),
  hc: async () => ({ code: 0, stdout: JSON.stringify({ text }) }),
  exec: async (cmd, args, opts) => {
    calls.push({ cmd, opts });
    const { stdout, stderr } = await promisify(execFile)(cmd, args, { cwd: dir });
    return { code: 0, stdout, stderr };
  },
};
registerHooks({ resolve(spec, ctx, next) {
  return spec in modules ? { url: `data:text/javascript,${encodeURIComponent(modules[spec])}`, shortCircuit: true } : next(spec, ctx);
} });
const { default: Menu } = await import("./main.js");
const dir = await mkdtemp(`${tmpdir()}/menu-paths-`);
try {
  for (const name of ["file.ts", "file.ts:12:literal", "file.ts:12:literal.ts", "file.ts:12:3", "file:notes.md", "file;touch${IFS}sentinel.ts"])
    await writeFile(`${dir}/${name}`, "example\n");
  await mkdir(`${dir}/folder:8`);
  const cases = [
    [`Updated \`${dir}/file.ts\``, "file.ts"],
    [`${dir}/file.ts:12:const x = 1`, "file.ts"],
    [`${dir}/file.ts:3:5 - error TS2322`, "file.ts"],
    [`  --> ${dir}/file.ts:7:9`, "file.ts"],
    [`${dir}/file.ts:12`, "file.ts"],
    [`${dir}/file.ts:4\n${dir}/file.ts:7:2`, "file.ts"],
    [`${dir}/file.ts:12:literal`, "file.ts:12:literal"],
    [`${dir}/file.ts:12:literal.ts:4:2: error`, "file.ts:12:literal.ts"],
    [`${dir}/file.ts:7:foo<T>`, "file.ts"],
    [`${dir}/file.ts:3:4: error`, "file.ts"],
    [`${dir}/file.ts:12:3:4:2: error`, "file.ts:12:3"],
    [`${dir}/file;touch\${IFS}sentinel.ts:4:2: error`, "file;touch${IFS}sentinel.ts"],
    [`${dir}/file.ts:12:literal.ts:4:2: error\n${dir}/file:notes.md`, ["file:notes.md", "file.ts:12:literal.ts"]],
    [`${dir}/file.ts:12:3`, "file.ts:12:3"],
    [`${dir}/file:notes.md`, "file:notes.md"],
    [`${dir}/folder:8`, "folder:8"],
    [`File "${dir}/file.ts", line 3`, "file.ts"],
  ];
  for (const [line, name] of cases) {
    text = line;
    let pending;
    const menu = new Menu();
    menu.init({}, { focus_handle: () => ({ focus() {} }), spawn(fn) { pending = fn(this); }, notify() {} });
    await pending;
    assert.equal(menu.findError, null);
    assert.deepEqual(menu.found.map(file => file.path), [name].flat().map(name => `${dir}/${name}`), line);
    assert.equal(calls.at(-1).opts.on, "host");
  }
  assert.equal(calls.length, cases.length, "one batched host check per menu");
  await assert.rejects(access(`${dir}/sentinel.ts`), { code: "ENOENT" });
  console.log("PASS menu paths, literal colon precedence, and one host check per menu");
} finally {
  await rm(dir, { recursive: true, force: true });
  delete globalThis.menuTest;
}
