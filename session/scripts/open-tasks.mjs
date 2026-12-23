#!/usr/bin/env node
// The open teams tasks of some sessions, for auto-clear's running-work check.
//   node open-tasks.mjs --sessions <id,id>   prints [{ "id", "name" }]
// Fails closed: only a missing tasks root means "none". Anything else that hides a task exits non-zero.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { reportPath, taskFinished } from './reap-logic.mjs'

const RECENT_MS = 24 * 60 * 60 * 1000
const GONE = ['ENOENT', 'ENOTDIR']

// An older corrupt file is skipped, so one cannot defer forever.
const isRecent = file => {
  try { return Date.now() - statSync(file).mtimeMs < RECENT_MS } catch { return true }
}

function openTasks(root, sessions) {
  let ids
  try { ids = readdirSync(root) } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
  const out = []
  for (const id of ids) {
    const dir = join(root, id)
    const file = join(dir, 'task.json')
    let text
    try { text = readFileSync(file, 'utf8') } catch (e) {
      if (GONE.includes(e.code)) continue
      throw new Error(`${file}: ${e.message}`)
    }
    let t
    try {
      t = JSON.parse(text)
      if (!t || typeof t !== 'object') throw new Error('not an object')
    } catch (e) {
      if (!isRecent(file)) continue
      throw new Error(`${file}: ${e.message}`)
    }
    if (!sessions.includes(t.opener?.session_id)) continue
    let ledger = ''
    try { ledger = readFileSync(join(dir, 'ledger.jsonl'), 'utf8') } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    const task = { id, run_id: t.run_id || id, cwd: t.cwd || '', docs_dir: t.team?.opts?.docs_dir, ledger }
    task.hasReport = existsSync(reportPath(task))
    if (!taskFinished(task)) out.push({ id, name: String(t.name || t.title || t.request || id).split('\n')[0] })
  }
  return out
}

const at = process.argv.indexOf('--sessions')
const sessions = (at < 0 ? '' : process.argv[at + 1] || '').split(',').filter(Boolean)
if (sessions.length === 0) {
  process.stderr.write('usage: node open-tasks.mjs --sessions <id,id>\n')
  process.exitCode = 2
} else {
  try {
    const root = process.env.HARNESS_TASKS_DIR || join(homedir(), '.harness', 'tasks')
    process.stdout.write(JSON.stringify(openTasks(root, sessions)) + '\n')
  } catch (e) {
    process.stderr.write(`open-tasks: ${e.message}\n`)
    process.exitCode = 1
  }
}
