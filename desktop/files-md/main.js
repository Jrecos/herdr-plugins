// Modified from Herdr.app's files mod (0.1.13), licensed under Apache-2.0.
// Changes: per-space navigation, text editing with conflict handling, Markdown previews,
// and downloads to the Mac. This package retains the files-md icon namespace.
// Per-space folder navigation, editable text, Markdown previews, and downloads to the Mac.
// Drafts and saves stay scoped to their original machine and browse root.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, Input, InputState } from "gpui-base";
import { spaces, panes, focused, exec, hc, home, notify, shared, run, readTextFile, writeTextFile, watchFolder, theme, settings, window } from "herdr";

function location(roots) {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const slot = JSON.stringify([space?.id, on]);
  return { cwd: roots.get(slot) ?? pane?.cwd ?? f?.cwd ?? space?.folder, on, space: space?.id, slot };
}
const key = roots => JSON.stringify(location(roots));
const parent = path => path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function saveText(doc, text) {
  const full = `${doc.root}/${doc.path}`;
  if (doc.on == null) {
    try { await writeTextFile(full, text, doc.base); }
    catch (e) {
      if (/stale|snapshot|changed/i.test(String(e))) return { state: "conflict", message: "Changed on disk" };
      throw e;
    }
  } else {
    if (await readTextFile(full, { on: doc.on }) !== doc.base) return { state: "conflict", message: "Changed on disk" };
    const chunks = [];
    let chunk = "", bytes = 0;
    for (const char of text) {
      const n = char.codePointAt(0), size = n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
      if (bytes + size > 65536) { chunks.push(chunk); chunk = ""; bytes = 0; }
      chunk += char; bytes += size;
    }
    chunks.push(chunk);
    const script = 'set -eu; target=$(readlink -f -- "$1"); shift; tmp=$(mktemp "${target}.herdr-XXXXXX"); trap \'rm -f -- "$tmp"\' EXIT; trap \'exit 1\' HUP INT TERM; printf "%s" "$@" > "$tmp"; chmod --reference="$target" "$tmp"; mv -f -- "$tmp" "$target"';
    const r = await exec("sh", ["-c", script, "edit", full, ...chunks], { on: doc.on });
    if (r.code !== 0) throw new Error(r.stderr || `Save failed (exit ${r.code})`);
  }
  return { state: "clean", message: null };
}

function editorText(doc, code) {
  const text = code.value();
  // The editor may normalize CRLF internally. Preserve the file's existing convention.
  return doc.base.includes("\r\n") && !doc.base.replace(/\r\n/g, "").includes("\n") ? text.replace(/\r?\n/g, "\r\n") : text;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.roots = new Map();
    this.pathInput = InputState.new({ placeholder: "Absolute path or ~/…" });
    this.pathInput.on("submit", (_e, cx) => this.open(this.pathInput.value(), this.on, cx));
    this.drafts = new Map(); this.writes = new Map(); this.handle = cx.focus_handle();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  open(path, on, cx, action = "view") {
    const active = spaces().find(s => s.active);
    const space = (active?.machine ?? null) === (on ?? null) ? active : spaces().find(s => (s.machine ?? null) === (on ?? null));
    if (!space) { this.pathError = "Open a space on this machine first"; cx.notify(); return; }
    const request = {}, origin = key(this.roots);
    this.navigation = request; this.pathError = null;
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", 'p=$1; case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#\\~/};; esac; case "$p" in /*) ;; *) printf "Use an absolute path or ~/…" >&2; exit 1;; esac; if [ -d "$p" ]; then kind=d; elif [ -f "$p" ]; then kind=f; else printf "Path does not exist or is not a regular file or folder" >&2; exit 1; fi; dir=$(dirname -- "$p"); base=$(basename -- "$p"); if [ "$kind" = d ]; then cd -- "$p" || exit; printf "d\\n%s" "$PWD"; else cd -- "$dir" || exit; printf "f\\n%s/%s" "${PWD%/}" "$base"; fi', "files-open", path], { on });
        if (r.code !== 0) throw new Error(r.stderr || "Cannot open this path");
        if (this.navigation !== request) return;
        const full = r.stdout.slice(2), folder = r.stdout[0] === "d";
        if (key(this.roots) !== origin) throw new Error("Focus changed. Open the path again.");
        if (active?.id !== space.id) run("space.select", { id: space.id });
        const target = location(this.roots);
        if (target.space !== space.id || target.on !== on) throw new Error("Select the requested machine and open the path again.");
        this.roots.set(target.slot, folder ? full : parent(full));
        this.editingPath = false; this.refresh(cx);
        this.show(folder ? null : full.slice(full.lastIndexOf("/") + 1), cx);
        if (!folder && action === "download") this.download(cx);
      } catch (e) { if (this.navigation === request) this.pathError = String(e); }
      finally { cx.notify(); }
    });
  }

  download(cx) {
    if (!this.file || this.downloading) return;
    const path = `${this.root}/${this.file}`, on = this.on, name = this.file.split("/").pop();
    this.downloading = true; this.downloadSeconds = 0; this.downloadError = null;
    cx.spawn(async cx => {
      let staging;
      try {
        const made = await exec("sh", ["-c", 'mkdir -p "$1" && mktemp -d "$1/.herdr-download-XXXXXX"', "download", `${home()}/Downloads`], {});
        if (made.code !== 0) throw new Error(made.stderr || "Cannot create download");
        staging = made.stdout.trim();
        let command;
        if (on) {
          const result = await hc(["machine", "ls", "--json"]);
          if (result.code !== 0) throw new Error(result.stderr || "Cannot list machines");
          const machine = JSON.parse(result.stdout).machines.find(m => m.name === on);
          if (!machine?.target) throw new Error(`No SSH target for ${on}`);
          command = ["scp", "--", `${machine.target}:${path}`, `${staging}/file`];
        } else command = ["cp", "--", path, `${staging}/file`];
        const started = Date.now();
        const launched = await exec("sh", ["-c", 'S=$1; shift; ( "$@"; echo $? > "$S/rc" ) </dev/null >/dev/null 2>"$S/err" &', "download", staging, ...command], {});
        if (launched.code !== 0) throw new Error(launched.stderr || "Cannot start download");
        while (true) {
          const progress = await exec("sh", ["-c", 'if [ -f "$1/rc" ]; then cat "$1/rc"; cat "$1/err" >&2; fi', "download", staging], {});
          if (progress.code !== 0) throw new Error(progress.stderr || "Cannot check download");
          if (progress.stdout.trim()) {
            if (progress.stdout.trim() !== "0") throw new Error(progress.stderr || "Download failed");
            break;
          }
          this.downloadSeconds = Math.floor((Date.now() - started) / 1000); cx.notify();
          await exec("sleep", ["1"], {});
        }
        // Unlike ln, link never treats an existing directory as a destination folder.
        const published = await exec("sh", ["-c", 'dir=$1; name=$2; src=$3; stem=$name; ext=; case "$name" in ?*.*) stem=${name%.*}; ext=.${name##*.};; esac; dest=$dir/$name; n=2; while ! link "$src" "$dest" 2>/dev/null; do if [ ! -e "$dest" ] && [ ! -L "$dest" ]; then printf "Cannot publish download" >&2; exit 1; fi; dest="$dir/$stem ($n)$ext"; n=$((n+1)); done; printf "%s" "$dest"', "download", `${home()}/Downloads`, name, `${staging}/file`], {});
        if (published.code !== 0) throw new Error(published.stderr || "Cannot finish download");
        const revealed = await exec("open", ["-R", published.stdout], {});
        if (revealed.code !== 0) throw new Error(revealed.stderr || `Saved to ${published.stdout}, but could not reveal it`);
        notify({ title: "Downloaded", body: published.stdout, level: "success" });
      } catch (e) { this.downloadError = String(e); }
      finally {
        if (staging) await exec("rm", ["-rf", "--", staging], {}).catch(() => null);
        this.downloading = false; cx.notify();
      }
    });
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try {
        while (this.context === context) {
          this.watching = watchFolder(root);
          await this.watching;
          if (this.current(context)) this.refresh(cx);
        }
      } catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key(this.roots) === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const place = location(this.roots), { cwd, on } = place, next = JSON.stringify(place);
    if (next !== this.context?.key) {
      this.keepDraft();
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file });
      const saved = this.saved.get(next);
      this.context = { ...place, key: next }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.watching?.cancel(); this.watching = null; this.watched = null; this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  keepDraft() {
    if (!this.doc?.editable || !this.code) return;
    const text = editorText(this.doc, this.code), id = this.doc.id;
    if (text !== this.doc.base || this.doc.state === "saving") this.drafts.set(id, { text, base: this.doc.base });
    else this.drafts.delete(id);
  }

  preview(text) {
    return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, "");
  }

  save(cx, overwrite = false) {
    const doc = this.doc, code = this.code;
    if (!doc?.editable || !code || doc.state === "saving" || (doc.state === "conflict" && !overwrite)) return;
    const text = editorText(doc, code);
    if (!overwrite && text === doc.base) return;
    doc.state = "saving"; doc.message = null; this.writes.set(doc.id, doc); this.keepDraft(); cx.notify();
    cx.spawn(async cx => {
      try {
        if (overwrite) {
          const disk = await readTextFile(`${doc.root}/${doc.path}`, { on: doc.on });
          if (disk === null) throw new Error("This file is no longer available");
          doc.base = disk;
        }
        const result = await saveText(doc, text);
        doc.state = result.state; doc.message = result.message;
        if (doc.state === "clean") {
          doc.base = text;
          const draft = this.drafts.get(doc.id);
          if (draft?.text === text) this.drafts.delete(doc.id);
          else if (draft) draft.base = text;
          if (this.doc === doc) {
            doc.state = editorText(doc, this.code) === text ? "clean" : "dirty";
            if (this.md != null) this.md = this.preview(text);
          }
        }
      } catch (e) { doc.state = "error"; doc.message = String(e); }
      finally { this.writes.delete(doc.id); cx.notify(); }
    });
  }

  show(path, cx, reload = false) {
    if (!reload) this.keepDraft();
    else if (this.doc) this.drafts.delete(this.doc.id);
    this.code?.release(); this.code = null; this.doc = null; this.file = path; this.fileError = null; this.md = null; this.source = false;
    this.downloadError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on, request = {};
    const id = JSON.stringify([context.key, path]), pending = this.writes.get(id);
    this.request = request;
    cx.spawn(async cx => {
      try {
        if (/\.(pdf|xlsx?|docx?|pptx?|png|jpe?g|gif|webp|ico|avif|heic|zip|gz|7z|mp[34]|mov|woff2?|ttf)$/i.test(path)) { this.fileError = "Binary file · no text preview"; return; }
        const disk = await readTextFile(`${root}/${path}`, { on });
        if (this.request !== request || this.file !== path || !this.current(context)) return;
        if (disk === null) { this.fileError = "This file is no longer available"; return; }
        if (disk.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const draft = this.drafts.get(id);
        // A save can commit while this read is in flight, making disk older than the saved base.
        const base = pending?.base ?? draft?.base ?? disk, text = draft?.text ?? base;
        const editable = Boolean(draft || pending) || disk.length <= 400000;
        const doc = pending ?? { path, root, on, base, editable, state: text === base ? "clean" : "dirty", message: null, id };
        if (doc.state === "clean" && text !== base) doc.state = "dirty";
        this.doc = doc;
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        if (/^(md|mdx|markdown)$/i.test(ext)) this.md = this.preview(text);
        const code = EditorState.new({ language: LANG[ext] ?? ext, readonly: !editable,
          value: editable ? text : text.slice(0, 400000) + "\n… (file truncated)",
          font_family: settings().font_family, font_size: 12,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        this.code = code;
        code.on("change", (_e, cx) => {
          if (this.doc !== doc || !doc.editable) return;
          if (doc.state !== "saving" && doc.state !== "conflict") { doc.state = editorText(doc, code) === doc.base ? "clean" : "dirty"; doc.message = null; }
          this.keepDraft(); cx.notify();
        });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/files-md/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files-md/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(entry.dir, el => el.child(div().id(`files-root-${path}`).px(5).text_size(11).text_color(t.dim).cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); this.open(`${this.root}/${path}`, this.on, cx); }).child("↗")))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    const requested = shared("files-md.open");
    if (requested && typeof requested.path === "string" && typeof requested.at === "number" && requested.at !== this.openedAt) {
      this.openedAt = requested.at;
      if (Date.now() - requested.at <= 30000 && Date.now() >= requested.at) this.open(requested.path, requested.on ?? null, cx, requested.action);
    }
    if (key(this.roots) !== this.context?.key) this.refresh(cx);
    const t = theme();
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape" && this.editingPath) { this.editingPath = false; this.pathError = null; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        if (e.keystroke === "cmd-s") { cx.stop_propagation(); this.save(cx); }
      })
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.file ?? ""))
        .when(Boolean(this.file), el => el.child(div().id("files-download").px(7).cursor_pointer().text_size(11).on_click((_e, cx) => this.download(cx)).child(this.downloading ? `Downloading…${this.downloadSeconds >= 5 ? ` ${this.downloadSeconds}s` : ""}` : "Download")))
        .when(this.doc?.state === "dirty" || this.doc?.state === "error", el => el
          .child(div().text_color(t.blocked).child("●"))
          .child(div().id("files-save").px(7).cursor_pointer().on_click((_e, cx) => this.save(cx)).child("Save")))
        .when(this.doc?.state === "saving", el => el.child(div().text_size(11).child("Saving…")))
        .when(this.doc?.state === "conflict", el => el
          .child(div().text_size(11).text_color(t.blocked).child("Changed on disk"))
          .child(div().id("files-reload").cursor_pointer().on_click((_e, cx) => this.show(this.file, cx, true)).child("Reload"))
          .child(div().id("files-overwrite").cursor_pointer().on_click((_e, cx) => this.save(cx, true)).child("Overwrite")))
        .when(this.doc?.state === "error", el => el.child(div().text_size(11).text_color(t.ansi1).child(this.doc.message)))
        .when(this.md != null, el => el.child(div().id("files-md-toggle").px(7).h(20).rounded(5).flex().items_center().text_size(11).text_color(t.muted)
          .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.source = !this.source; cx.notify(); }).child(this.source ? "Preview" : "Source"))))
      .when(!this.file, el => el.child(h_flex().h(34).flex_none().px(8).gap(8).items_center()
        .child(div().id("files-up").px(5).text_color(this.root === "/" ? t.dim : t.foreground).cursor_pointer().on_click((_e, cx) => { if (this.root && this.root !== "/") this.open(parent(this.root), this.on, cx); }).child("↑"))
        .when(this.roots.has(this.context.slot), el => el.child(div().id("files-follow").px(5).cursor_pointer().on_click((_e, cx) => { this.navigation = null; this.roots.delete(this.context.slot); this.editingPath = false; this.pathError = null; this.refresh(cx); cx.notify(); }).child("⌂")))
        .when(this.editingPath, el => el.child(Input.new(this.pathInput).id("files-path-input").flex_1().min_w(0).h(28).text_size(12)))
        .when(!this.editingPath, el => el.child(div().id("files-path").flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).cursor_text().on_click((_e, cx) => { this.pathInput.set_value(this.root ?? ""); this.editingPath = true; this.pathInput.focus(); cx.notify(); }).child(this.root ?? "Open path…")))))
      .when(Boolean(this.pathError || this.downloadError), el => el.child(div().px(12).py(6).text_size(12).text_color(t.ansi1).child(this.pathError || this.downloadError)))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file) && this.md != null && !this.source, el => el.child(div().id("files-md").flex_1().min_h(0).overflow_y_scrollbar()
        .child(div().w_full().px(22).py(18).text_size(14).child(TextView.markdown(`files-md-${this.file}`, this.md).selectable(true)))))
      .when(Boolean(this.file) && (this.md == null || this.source), el => el.child(this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
