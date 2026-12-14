// /files opens the read-only Herdr viewer; /editor uses the persistent Fresh pane.
// /nvim opens a separate nvim pane. All commands run without a model turn.
// Launchers receive target argv. Neovim targets are quoted for pane run's shell.

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const exec = promisify(execFile);
const herdr = process.env.HERDR_BIN_PATH || "herdr";

export default function filesPane(pi: ExtensionAPI) {
  pi.registerCommand("files", {
    description: "Open the herdr Files pane (optionally at file[:line[-end]])",
    handler: async (args, ctx) => {
      const target = args.trim();
      const argv = target ? [target] : [];

      const code = await new Promise<number>((resolve) => {
        const child = spawn("hfiles", argv, { cwd: ctx.cwd, stdio: "ignore" });
        // ENOENT (hfiles not on PATH) arrives as 'error', never as an exit code.
        child.on("error", () => resolve(-1));
        child.on("close", (c) => resolve(c ?? -1));
      });

      if (code === 0) {
        ctx.ui.notify(target ? `Files: ${target}` : "Files pane toggled", "info");
      } else {
        ctx.ui.notify("hfiles failed. Check hfiles, herdr, and herdr-file-viewer.", "error");
      }
    },
  });
  for (const editor of ["fresh", "nvim"] as const) {
    pi.registerCommand(editor === "fresh" ? "editor" : editor, {
      description: `Open ${editor} in a Herdr pane (optionally at file[:line])`,
      handler: async (args, ctx) => {
        try {
          const target = args.trim();
          if (editor === "fresh") {
            // Herdr 0.9.0 action CLI rejects target argv and targets the globally focused pane.
            // Invoke the installed launcher from this OMP pane so workspace identity stays local.
            const { stdout } = await exec(herdr, ["plugin", "list", "--json"], { cwd: ctx.cwd });
            const plugin = JSON.parse(stdout).result.plugins.find(
              (item: { plugin_id: string }) => item.plugin_id === "herdr-fresh",
            );
            if (!plugin?.plugin_root) throw new Error("herdr-fresh is not installed");
            await exec("bash", [
              `${plugin.plugin_root}/scripts/${target ? "open-file-in-fresh.sh" : "open-fresh.sh"}`,
              ...(target ? [target] : []),
            ], { cwd: ctx.cwd });
          } else {
            const { stdout: resolved } = await exec("sh", ["-c", "command -v nvim"], { cwd: ctx.cwd });
            const binary = `'${resolved.trim().replaceAll("'", "'\\''")}'`;
            const { stdout } = await exec(herdr, [
              "pane", "split", "--current", "--direction", "right", "--cwd", ctx.cwd, "--focus",
            ], { cwd: ctx.cwd });
            const pane = JSON.parse(stdout).result.pane.pane_id;
            const location = target.match(/^(.*):(\d+)(?:-\d+)?$/);
            const file = location ? location[1] : target;
            const quoted = file ? ` -- '${file.replaceAll("'", "'\\''")}'` : "";
            const line = location ? ` +${location[2]}` : "";
            await exec(herdr, ["pane", "run", pane, `${binary}${line}${quoted}`], { cwd: ctx.cwd });
          }
          ctx.ui.notify(target ? `${editor}: ${target}` : `${editor} pane opened`, "info");
        } catch (error) {
          ctx.ui.notify(`${editor}: ${error instanceof Error ? error.message : String(error)}`, "error");
        }
      },
    });
  }
}
