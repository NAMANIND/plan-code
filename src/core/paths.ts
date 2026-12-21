// Path helpers that behave the same on macOS, Linux and Windows. The gate, the plan and the viewer all compare paths as
// strings, so every path is turned into one form first: forward slashes, lower-case drive letter ("c:/repo/src/a.ts").
// A Windows-looking path (drive letter or UNC) is handled as Windows on any machine, which is what lets the tests run anywhere.
import path from 'node:path'

const WIN = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/

export const isWinPath = (p: string): boolean => WIN.test(p) || /^[A-Za-z]:$/.test(p)

// Slashes forward and the drive letter lower-case. Leaves a plain POSIX path untouched (a backslash can be a real
// filename character there), unless this process runs on Windows.
export function toPosix(p: string): string {
  if (!p) return p
  if (!isWinPath(p) && process.platform !== 'win32') return p
  let q = p.replace(/\\/g, '/')
  if (/^[A-Za-z]:/.test(q)) q = q[0].toLowerCase() + q.slice(1)
  return q
}

// A file as the gate sees it: absolute, normalised, forward slashes. `cwd` anchors a relative path.
export function absPath(cwd: string, f: string): string {
  const file = toPosix(f)
  const base = toPosix(cwd || '/')
  if (isWinPath(file)) return toPosix(path.win32.resolve(file))
  if (path.posix.isAbsolute(file)) return isWinPath(base) ? toPosix(path.win32.resolve(file)) : path.posix.resolve(file)
  if (isWinPath(base)) return toPosix(path.win32.resolve(base, file))
  return path.posix.resolve(base, file)
}

export const isAbs = (f: string): boolean => isWinPath(f) || path.posix.isAbsolute(f) || path.isAbsolute(f)

// Is `file` inside `root`? Both already through absPath/toPosix.
export const within = (root: string, file: string): boolean => {
  const r = toPosix(root).replace(/\/+$/, '')
  return file === r || file.startsWith(r + '/')
}
