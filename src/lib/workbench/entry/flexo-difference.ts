// Show one range from the first to the last differing line. Scan the source
// once in each direction without building a table for every pair of lines.
export function sourceDifference(local: string, remote: string) {
  const a = local.replaceAll('\r\n', '\n');
  const b = remote.replaceAll('\r\n', '\n');
  if (a === b) return null;
  let start = 0;
  let line = 1;
  for (let i = 0; i < a.length && a[i] === b[i]; i++) {
    if (a[i] === '\n') {
      start = i + 1;
      line++;
    }
  }
  let suffix = 0;
  const limit = Math.min(a.length, b.length) - start;
  while (suffix < limit && a.at(-1 - suffix) === b.at(-1 - suffix)) suffix++;
  while (
    suffix > 0 &&
    ((a.at(-suffix - 1) !== '\n' && suffix !== a.length) ||
      (b.at(-suffix - 1) !== '\n' && suffix !== b.length))
  )
    suffix--;
  return {
    line,
    start,
    local: a.slice(start, a.length - suffix),
    remote: b.slice(start, b.length - suffix),
  };
}
