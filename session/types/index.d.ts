// Plans 08 and 09 extend `session` by adding optional keys here; they never edit these.
declare module 'claude-code' {
  interface PluginState {
    session: {
      ledger: {
        files: string[]
        commits: { hash: string; subject: string }[]
        denied: { tool: string; reason: string }[]
        // tool.call timestamps (ms); 0 separates turns
        steps: number[]
      }
      // claude -p children below the engine, as of the last poll
      orphans: { pid: number; ppid: number; start: string; cmd: string }[]
      tab: 'retro' | 'orphans'
      // engine pid, 0 until looked up
      engine: number
      // the next-start retro band is showing
      band: boolean
      // per-file '+a -d' from git diff --numstat, keyed by touched path
      stats: Record<string, string>
      // the summary the last session left, read at start; null when none
      // denied calls kept by the guard, newest last (cap 200); the store key session.denials is the source
      guard: {
        denials: {
          id: string; ts: number; tool: string; call: string; reason: string
          source: 'guard' | 'native' | 'declined'; rule?: string; nativeRule?: string; agentId?: string
        }[]
      }
      // id of the denial whose rule text the pane shows, '' when none
      guardCopy: string
      // the /reap-list pane: the listing reap.mjs --list --json last gave (same shape as Item in hooks/reapview.ts) and why it could not be read, '' when it could
      reapList: {
        items: (
          | { type: 'proc'; pid: number; age: string; kind: string; task: string | null; state: string; cmd: string; reapable: boolean }
          | { type: 'worktree'; path: string; branch: string | null; task: string | null; state: string; reason: string; removable: boolean }
        )[]
        error: string
      }
      // armed: the pinned-notes block has not yet gone to the model in this conversation
      // sentAt: epoch ms of the last send (from $.clock.now() at injection), 0 before the first one
      memo: { armed: boolean; sentAt: number }
      last: { day: string; files: number; commits: number; denied: number; longestMs: number; fileList: string[] } | null
      // the project's last recap (under 7 days) the band offers, null when none or dismissed
      recap: { ts: number } | null
      // the board pane's tab and the rows read from the store when it opened or refreshed
      boardTab: 'sessions' | 'recap' | 'lessons' | 'today' | 'worktrees' | 'clears'
      // the handoff journal band after an auto-clear (same shape as Journal in hooks/recap.ts), null when none or dismissed
      handoff: { goal: string; lines: { mark: '•' | '×' | '–' | '!'; text: string }[]; more: number } | null
      // same shape as BoardRow in hooks/board.ts (the contract cannot import it)
      boardRows: {
        sessionId: string; root: string; branch: string; repo: string; percent: number; usd: number; task: string; ts: number
        runs: Partial<Record<'harness' | 'graph' | 'teams', {
          state: 'running' | 'stalled' | 'blocked' | 'finished' | 'failed'; done: number; total: number; live: boolean
        }>>
      }[]
      // same shape as WtRow in hooks/board.ts
      boardWorktrees: {
        path: string; head: string; branch: string; isMain: boolean; exists: boolean
        uncommitted: number; merged: boolean; lastCommitMs: number; inUse: boolean
      }[]
    }
  }
}
