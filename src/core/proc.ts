// Parent process id, for finding which chat a hook call belongs to. `ps` on macOS and Linux; PowerShell on Windows.
import { spawnSync } from 'node:child_process'

export function parentOf(pid: number): number {
  const r =
    process.platform === 'win32'
      ? spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Math.trunc(pid)}").ParentProcessId`], { encoding: 'utf8', timeout: 5000, windowsHide: true })
      : spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' })
  const n = parseInt(String(r.stdout).trim(), 10)
  return Number.isFinite(n) && n > 1 ? n : 0
}
