#!/usr/bin/env node
// Tutor MCP server (stdio). Spawned by the claude CLI via --mcp-config.
// Every tool forwards to the tutor app's internal HTTP API with the per-launch token.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const PORT = process.env.TUTOR_PORT;
const TOKEN = process.env.TUTOR_TOKEN;
const CHAT_ID = process.env.TUTOR_CHAT_ID;

async function call(tool, args) {
  const res = await fetch(`http://127.0.0.1:${PORT}/internal/tool`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tutor-token': TOKEN },
    body: JSON.stringify({ chatId: CHAT_ID, tool, args }),
  });
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok || body.error) {
    return { isError: true, content: [{ type: 'text', text: `Error: ${body.error || res.status}` }] };
  }
  const text = typeof body.result === 'string' ? body.result : JSON.stringify(body.result, null, 1);
  return { content: [{ type: 'text', text }] };
}

const server = new McpServer({ name: 'tutor', version: '0.1.0' });

const WIDGET_TYPES = ['quiz', 'diagram', 'flow', 'before-after', 'reveal', 'order', 'fill', 'terminal', 'annotate', 'challenge'];

server.registerTool('show_section', {
  description: 'Scroll the lesson pane to a section, highlight it and reveal it if hidden. Use it to walk the learner through a lesson step by step. Opens the lesson first if a different one is showing.',
  inputSchema: {
    lesson: z.string().describe('Lesson id, e.g. "0001-tls-handshake" (file name without .html). Omit or "" for the current lesson.').optional(),
    sectionId: z.string().describe('The id attribute of the <section> to show.'),
  },
}, (args) => call('show_section', args));

server.registerTool('show_widget', {
  description: `Render an interactive widget inline in the chat. Types: ${WIDGET_TYPES.join(', ')}. The spec is the same JSON a lesson puts inside the widget's <script type="application/json"> (see WIDGETS.md in the tutor skill). The learner's answer comes back later as an "[event] ..." message; do not reveal the answer before it arrives.`,
  inputSchema: {
    type: z.enum(WIDGET_TYPES),
    spec: z.record(z.string(), z.any()).describe('Widget spec JSON. Include "objective" when it tests a lesson objective.'),
    id: z.string().optional().describe('Optional stable id, used in events.'),
  },
}, (args) => call('show_widget', args));

server.registerTool('record_evidence', {
  description: 'Record evidence about one learning objective after the learner attempts something. Updates the spaced-repetition schedule automatically (correct pushes the next review out, wrong brings it back to tomorrow).',
  inputSchema: {
    objective: z.string().describe('Objective id from lesson-meta, e.g. "tls-handshake-order".'),
    result: z.enum(['correct', 'partial', 'wrong']),
    note: z.string().optional().describe('What they did or the misconception shown, one sentence.'),
  },
}, (args) => call('record_evidence', args));

server.registerTool('set_mastery', {
  description: 'Set the mastery level of an objective. 0 = not yet, 1 = recognises it, 2 = can use it with help, 3 = can use and explain it unaided (several correct answers across sessions).',
  inputSchema: {
    objective: z.string(),
    level: z.number().int().min(0).max(3),
  },
}, (args) => call('set_mastery', args));

server.registerTool('schedule_review', {
  description: 'Override when an objective is next due for spaced review.',
  inputSchema: {
    objective: z.string(),
    dueInDays: z.number().min(0).max(365),
  },
}, (args) => call('schedule_review', args));

server.registerTool('get_progress', {
  description: 'Get objectives with mastery, attempts, last result, items due for review, and recent mistakes.',
  inputSchema: {},
}, () => call('get_progress', {}));

await server.connect(new StdioServerTransport());
