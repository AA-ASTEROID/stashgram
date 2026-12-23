/** Virtual path helpers. A virtual path starts with "/" and never ends with one, except the root. */

export function normalizePath(input: string): string {
  const parts = input.replace(/\\/g, '/').split('/').map((p) => p.trim()).filter((p) => p && p !== '.')
  if (parts.some((p) => p === '..')) throw new Error('A path cannot contain ".."')
  if (parts.some((p) => /[\u0000-\u001f]/.test(p))) throw new Error('That name contains characters that are not allowed')
  return '/' + parts.join('/')
}

export const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export const parentOf = (p: string): string => p.slice(0, p.lastIndexOf('/')) || '/'
export const join = (dir: string, name: string): string => (dir === '/' ? '' : dir) + '/' + name
export const isInside = (path: string, folder: string): boolean => folder === '/' || path.startsWith(folder + '/')

/** Every ancestor folder of a path, excluding the root. */
export function ancestors(path: string): string[] {
  const out: string[] = []
  for (let p = parentOf(path); p !== '/'; p = parentOf(p)) out.push(p)
  return out
}

/** "/a.txt" becomes "/a (2).txt" when the name is taken. */
export function uniquePath(path: string, taken: (p: string) => boolean): string {
  if (!taken(path)) return path
  const dir = parentOf(path)
  const name = baseName(path)
  const dot = name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let n = 2; ; n++) {
    const candidate = join(dir, `${stem} (${n})${ext}`)
    if (!taken(candidate)) return candidate
  }
}

/** Make one path segment safe to create on Windows and macOS. */
export function safeLocalName(name: string): string {
  let s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s
  return s || '_'
}
