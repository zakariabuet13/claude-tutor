// Wraps one long-lived `claude -p` process speaking stream-json on stdin/stdout.
// Auth: the child env has ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN removed, so the CLI
// uses the subscription (OAuth) login. Never pass --bare (it forces API-key auth).
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';

const STRIP_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  // When launched from inside a Claude Code session, do not leak that session's identity.
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
];

export function childEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (STRIP_ENV.includes(k.toUpperCase()) || /^CLAUDE_CODE_SESSION/i.test(k)) delete env[k];
  }
  return { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', ...extra };
}

export class ClaudeSession extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.cwd            workspace directory
   * @param {string} o.model          e.g. 'sonnet'
   * @param {string} [o.effort]       low | medium | high | xhigh | max
   * @param {string} [o.resume]       session id to resume
   * @param {string} [o.systemPromptFile] appended to the default system prompt
   * @param {string} [o.mcpConfigFile]
   * @param {string[]} [o.tools]      built-in tools
   * @param {string[]} [o.allowedTools]
   * @param {string[]} [o.addDirs]
   * @param {string} [o.name]         session display name
   * @param {string} [o.bin]          claude binary
   */
  constructor(o) {
    super();
    this.o = o;
    this.proc = null;
    this.sessionId = o.resume || null;
    this.busy = false;
    this.alive = false;
    this.lastActive = Date.now();
    this.pending = new Map();
    this.stderr = '';
  }

  args() {
    const o = this.o;
    const a = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--model', o.model || 'sonnet',
      '--permission-mode', 'acceptEdits',
      '--permission-prompts', 'none',
      '--strict-mcp-config',
      '--tools', (o.tools || ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch']).join(','),
    ];
    if (o.allowedTools?.length) a.push('--allowedTools', o.allowedTools.join(','));
    if (o.effort) a.push('--effort', o.effort);
    if (o.systemPromptFile) a.push('--append-system-prompt-file', o.systemPromptFile);
    if (o.mcpConfigFile) a.push('--mcp-config', o.mcpConfigFile);
    for (const d of o.addDirs || []) a.push('--add-dir', d);
    if (o.name) a.push('--name', o.name);
    if (this.sessionId) a.push('--resume', this.sessionId);
    return a;
  }

  start() {
    if (this.alive) return;
    const proc = spawn(this.o.bin || 'claude', this.args(), {
      cwd: this.o.cwd,
      env: childEnv(this.o.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    this.alive = true;
    this.stderr = '';

    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        this.emit('log', line);
        return;
      }
      try {
        this.#handle(msg);
      } catch (err) {
        this.emit('log', `handler error: ${err.stack || err}`);
      }
    });
    proc.stderr.on('data', (d) => {
      this.stderr = (this.stderr + d.toString()).slice(-4000);
    });
    proc.stdin.on('error', () => {});
    proc.on('error', (err) => {
      this.alive = false;
      this.emit('fatal', { message: `Could not start claude: ${err.message}` });
    });
    proc.on('exit', (code, signal) => {
      this.alive = false;
      const wasBusy = this.busy;
      this.busy = false;
      for (const p of this.pending.values()) p.reject(new Error('claude exited'));
      this.pending.clear();
      this.emit('exit', { code, signal, wasBusy, stderr: this.stderr.trim() });
    });
  }

  #write(obj) {
    if (!this.alive) this.start();
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  send(text) {
    this.lastActive = Date.now();
    this.#setBusy(true);
    this.#write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: this.sessionId || '' });
  }

  #control(request, timeoutMs = 5000) {
    const request_id = randomUUID();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new Error('control request timed out'));
      }, timeoutMs);
      this.pending.set(request_id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      this.#write({ type: 'control_request', request_id, request });
    });
  }

  async interrupt() {
    if (!this.alive) return;
    try {
      await this.#control({ subtype: 'interrupt' });
    } catch {
      // Fall back to a hard stop; the next send resumes the session.
      this.kill();
    }
  }

  kill() {
    if (!this.proc || !this.alive) return;
    try { this.proc.stdin.end(); } catch {}
    const p = this.proc;
    setTimeout(() => { if (this.alive && p === this.proc) p.kill(); }, 1500).unref();
  }

  #setBusy(b) {
    if (this.busy !== b) {
      this.busy = b;
      this.emit('busy', b);
    }
  }

  #handle(msg) {
    if (msg.parent_tool_use_id) return; // subagent traffic: not shown
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          this.sessionId = msg.session_id;
          this.emit('init', {
            sessionId: msg.session_id,
            model: msg.model,
            apiKeySource: msg.apiKeySource,
            tools: msg.tools,
            mcpServers: msg.mcp_servers,
          });
        } else if (msg.subtype === 'compact_boundary') {
          this.emit('notice', 'Context was compacted.');
        }
        break;
      case 'stream_event': {
        const ev = msg.event || {};
        if (ev.type === 'message_start') this.#setBusy(true);
        else if (ev.type === 'content_block_start') {
          const b = ev.content_block || {};
          if (b.type === 'text') this.emit('text_start');
          else if (b.type === 'thinking' || b.type === 'redacted_thinking') this.emit('thinking');
          else if (b.type === 'tool_use' || b.type === 'server_tool_use') this.emit('tool_start', { name: b.name });
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          this.emit('delta', ev.delta.text);
        }
        break;
      }
      case 'assistant':
        for (const b of msg.message?.content || []) {
          if (b.type === 'text' && b.text) this.emit('assistant_text', b.text);
          else if (b.type === 'tool_use' || b.type === 'server_tool_use') this.emit('tool_use', { id: b.id, name: b.name, input: b.input });
        }
        break;
      case 'user':
        for (const b of msg.message?.content || []) {
          if (b?.type === 'tool_result' && b.is_error) this.emit('tool_error', { id: b.tool_use_id, content: b.content });
        }
        break;
      case 'result':
        this.lastActive = Date.now();
        this.#setBusy(false);
        this.emit('result', {
          isError: !!msg.is_error,
          subtype: msg.subtype,
          text: typeof msg.result === 'string' ? msg.result : '',
          apiErrorStatus: msg.api_error_status ?? null,
          terminalReason: msg.terminal_reason,
          stopReason: msg.stop_reason,
          permissionDenials: msg.permission_denials || [],
        });
        break;
      case 'rate_limit_event':
        this.emit('rate_limit', msg.rate_limit_info || {});
        break;
      case 'control_response': {
        const r = msg.response || {};
        const p = this.pending.get(r.request_id);
        if (p) {
          this.pending.delete(r.request_id);
          r.subtype === 'error' ? p.reject(new Error(r.error || 'control error')) : p.resolve(r.response);
        }
        break;
      }
      default:
        break;
    }
  }
}
