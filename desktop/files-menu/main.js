// Modified from Herdr.app's menu mod, licensed under Apache-2.0.
// Changes: discover terminal file paths and open or download them through files-md.
// Changes also bundle file icons locally instead of depending on another mod.
// Adds files on the clicked terminal's screen to Herdr's normal context menu.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, hc, setShared } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      return [
        ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
        ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
        ["Zoom", "pane.zoom", { pane: tg.pane }],
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ["Close pane", "pane.close", { pane: tg.pane }],
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    this.found = []; this.looking = p?.tab === "pane"; this.findError = null;
    if (this.looking) cx.spawn(async cx => {
      try {
        const terminal = p.target.terminal;
        this.on = terminal.includes("/") ? terminal.split("/")[0] : null;
        const screen = await hc(["read", "--json", "--lines", "300", terminal]);
        if (screen.code !== 0) throw new Error(screen.stderr || "Cannot read terminal");
        const text = JSON.parse(screen.stdout).text ?? "";
        const candidates = new Set();
        for (const match of text.matchAll(/(?:^|[^:\w./])((?:\/|~\/)[^\s<>|]+?)(?=[\s<>|]|$)/g)) {
          const path = match[1].replace(/[.,;:)\]'"`]+$/, "");
          candidates.delete(path); candidates.add(path);
        }
        // Try each literal path, then numeric suffix boundaries right to left; empty args separate candidates.
        const paths = [...candidates].slice(-30).flatMap(path => [path, ...Array.from(path.matchAll(/:\d+(?=:|$)/g), match => path.slice(0, match.index)).reverse(), ""]);
        const result = await exec("sh", ["-c", 'found=; for p do if [ -z "$p" ]; then found=; continue; fi; [ -z "$found" ] || continue; case $p in "~/"*) p="$HOME/${p#\\~/}";; esac; if [ -f "$p" ]; then printf "f\\0%s\\0" "$p"; found=1; elif [ -d "$p" ]; then printf "d\\0%s\\0" "$p"; found=1; fi; done', "files-menu", ...paths], { on: this.on });
        if (result.code !== 0) throw new Error(result.stderr || "Cannot check paths");
        const fields = result.stdout.split("\0");
        const seen = new Set();
        for (let i = fields.length - 3; i >= 0 && this.found.length < 6; i -= 2) {
          const path = fields[i + 1];
          if (seen.has(path)) continue;
          seen.add(path);
          this.found.push({ path, name: path.replace(/\/+$/, "").split("/").pop() || "/", kind: fields[i] === "d" ? "dir" : "file" });
        }
      } catch (e) { this.findError = String(e); }
      finally { this.looking = false; this.at = 0; cx.notify(); }
    });
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
  }

  list() {
    const files = this.found.flatMap(file => file.kind === "dir"
      ? [[`Open ${file.name}/`, "files.open", { path: file.path, action: "view" }, file.path]]
      : [[`View ${file.name}`, "files.open", { path: file.path, action: "view" }, file.path], [`Download ${file.name}`, "files.open", { path: file.path, action: "download" }, file.path]]);
    return [...files, ...items(props(), this.git)];
  }

  choose(i, cx) {
    const it = this.list()[i];
    if (!it) return;
    if (it[1] === "files.open") {
      run("layout.select", { stack: "panel-body", child: "files" });
      run("layout.show", { id: "panel" });
      setShared("files-md.open", { ...it[2], on: this.on, at: Date.now() });
      closeOverlay(props().overlay);
      return;
    }
    closeOverlay(props()?.overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = this.list();
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .when(props()?.tab === "pane", el => el.child(div().px(8).py(6).text_size(11).text_color(t.dim).child("Files on screen"))
        .when(this.looking || !this.found.length, el => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(this.looking ? "Looking for files…" : this.findError || "No file paths on screen"))))
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && ((it[1] !== "files.open" && list[i - 1][1] === "files.open") || it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(it[3] ? 43 : 31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .when(it[1] === "files.open", el => el.child(svg(`mods/files-menu/${it[0].startsWith("Open ") ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted)))
            .child(v_flex().flex_1().min_w(0).child(div().truncate().child(it[0]))
              .when(Boolean(it[3]), el => el.child(div().truncate().text_size(10).text_color(t.dim).child(it[3]))))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
