import { execFileSync, spawn } from "node:child_process";

/**
 * Stops ngrok processes left over from an earlier run of this app (same port, same arguments). When
 * the server is killed or crashes, its ngrok child keeps running and holds the public address, so a new
 * tunnel cannot start. Other ngrok processes are left alone. Windows only; elsewhere it does nothing.
 */
export function stopLeftoverTunnels(port) {
  if (process.platform !== "win32") return 0;
  const script = `Get-CimInstance Win32_Process -Filter "Name='ngrok.exe'" | ` +
    `Where-Object { $_.CommandLine -match 'http ${Number(port)} --log stdout --log-format json' } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }`;
  try {
    const output = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 20_000 });
    return output.split(/\s+/).filter(Boolean).length;
  } catch {
    return 0;
  }
}

/**
 * Starts `ngrok http <port>` and resolves with its public https URL. Only the given port is exposed;
 * the app serves nothing but generated post images on it. Requires ngrok with an authtoken configured.
 */
export function startNgrokTunnel(port, { command = process.env.NGROK_PATH || "ngrok", timeoutMs = 30_000 } = {}) {
  const stopped = stopLeftoverTunnels(port);
  if (stopped) console.log(`Stopped ${stopped} leftover ngrok tunnel(s) from an earlier run.`);
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["http", String(port), "--log", "stdout", "--log-format", "json"], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let settled = false;
    const finish = (error, url) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        child.kill();
        reject(error);
      } else {
        resolve({ url, stop: () => child.kill() });
      }
    };
    const timer = setTimeout(() => finish(new Error("ngrok did not report a public URL in time.")), timeoutMs);

    let buffer = "";
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof entry.url === "string" && entry.url.startsWith("https://")) finish(null, entry.url);
        if (entry.lvl === "eror" || entry.lvl === "crit") {
          finish(new Error(`ngrok: ${entry.err || entry.msg}`));
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      if (!settled) console.error(`ngrok: ${String(chunk).trim()}`);
    });
    child.on("error", (error) => finish(new Error(`Could not start ngrok (${error.message}).`)));
    child.on("exit", (code) => finish(new Error(`ngrok exited with code ${code}.`)));
  });
}
