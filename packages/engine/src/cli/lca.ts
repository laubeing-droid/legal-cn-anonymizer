#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { join } from "node:path";
// The workbench should open before loading document parsers and native libraries.
if (process.argv[2] !== "studio") {
  await import("./commands.ts");
} else {
  const args = process.argv.slice(3);
  const port = args.length === 0 ? 0 : Number(args[1]);
  if (
    (args.length && (args.length !== 2 || args[0] !== "--port")) ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  ) {
    process.stderr.write("用法：lca studio [--port 端口号]\n");
    process.exit(2);
  }
  try {
    const { startStudio } = await import("../review/studio.ts");
    const studio = await startStudio(fileURLToPath(import.meta.url), port);
    process.once("SIGINT", studio.stop);
    process.once("SIGTERM", studio.stop);
    process.stdout.write("本地脱敏工作台（仅本人使用，请勿分享链接） " + studio.url + "\n");
    if (!process.env.LCA_NO_BROWSER) {
      const [tool, ...params] =
        process.platform === "win32"
          ? [join(process.env.SystemRoot!, "System32", "rundll32.exe"), "url.dll,FileProtocolHandler"]
          : [process.platform === "darwin" ? "open" : "xdg-open"];
      const opener = spawn(tool, [...params, studio.url], { stdio: "ignore", windowsHide: true });
      opener.on("error", () => process.stderr.write("请在本机浏览器打开上方地址。\n"));
      opener.unref();
    }
    await studio.closed;
  } catch (error) {
    process.stderr.write(
      (error as NodeJS.ErrnoException)?.code === "EADDRINUSE"
        ? "端口已占用，请关闭旧窗口或省略 --port 自动选择。\n"
        : "工作台无法启动，请检查本机私有库目录和读写权限。\n",
    );
    process.exitCode = 1;
  }
}
