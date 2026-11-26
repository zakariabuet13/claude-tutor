#!/usr/bin/env node
// Usage: tutor [workspace] [--port N] [--no-open] [--detach]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const flags = { open: true, detach: false, port: 4317 };
let workspace = process.cwd();
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--no-open') flags.open = false;
  else if (a === '--detach') flags.detach = true;
  else if (a === '--port') flags.port = Number(argv[++i]);
  else if (a === '-h' || a === '--help') {
    console.log('Usage: tutor [workspace] [--port N] [--no-open] [--detach]\nStarts the live tutor for a /tutor workspace (default: current directory).');
    process.exit(0);
  } else workspace = a;
}
workspace = path.resolve(workspace);
if (!fs.existsSync(workspace)) {
  console.error(`Workspace not found: ${workspace}`);
  process.exit(1);
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch {}
}

// One app instance per workspace: reuse a running one.
async function running() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(workspace, '.tutor', 'server.json'), 'utf8'));
    const res = await fetch(`http://127.0.0.1:${s.port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const h = await res.json();
    if (h.app === 'tutor' && path.resolve(h.workspace).toLowerCase() === workspace.toLowerCase()) return s.url;
  } catch {}
  return null;
}

const existing = await running();
if (existing) {
  console.log(`Tutor already running for ${workspace}: ${existing}`);
  if (flags.open) openBrowser(existing);
  process.exit(0);
}

if (flags.detach) {
  // Re-launch in the background (used by the /tutor skill from Claude Code), then wait for it to come up.
  fs.mkdirSync(path.join(workspace, '.tutor'), { recursive: true });
  const logFile = path.join(workspace, '.tutor', 'server.log');
  const out = fs.openSync(logFile, 'a');
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [self, workspace, '--port', String(flags.port), ...(flags.open ? [] : ['--no-open'])], {
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const url = await running();
    if (url) {
      console.log(`Tutor running in the background: ${url}\nLog: ${logFile}`);
      process.exit(0);
    }
  }
  console.error(`Tutor did not start; see ${logFile}`);
  process.exit(1);
}

const { startServer } = await import('../server/index.js');
const app = await startServer({ workspace, port: flags.port });
console.log(`Tutor for ${workspace}\n→ ${app.url}\n(Ctrl+C to stop)`);
if (flags.open) openBrowser(app.url);

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  app.close();
  setTimeout(() => process.exit(0), 300).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
