import { identifier, integer, parseStructure } from './drawing-source.ts';

export const maxImportBytes = 16 * 1024;

export function validAlias(alias: string): boolean {
  return (
    typeof alias === 'string' &&
    /^[a-z][a-z0-9-]{0,23}$/.test(alias) &&
    alias !== 'demo'
  );
}

export type ImportInspection =
  | { ok: false; error: string }
  | {
      ok: true;
      text: string;
      packageName: string;
      rootName: string;
      definitions: number;
      parts: number;
      attributes: number;
    };

class ImportIssue extends Error {}

// Keep whole words and :: intact. Joining fragments across whitespace could
// silently turn invalid source into a different, valid name or integer.
function tokenize(text: string) {
  const tokens: { value: string; line: number }[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  for (const [index, line] of lines.entries()) {
    for (const [value] of line.matchAll(/[A-Za-z0-9_]+|::|\/\/|\/\*|[^ \t]/g)) {
      if (
        value === '//' ||
        value === '/*' ||
        value === 'comment' ||
        value === 'doc'
      )
        throw new ImportIssue(
          'Line ' +
            (index + 1) +
            '. Comments are not supported. Remove comments before importing.',
        );
      if (value === '@' || value === 'metadata')
        throw new ImportIssue(
          'Line ' + (index + 1) + '. Remove metadata before importing.',
        );
      tokens.push({ value, line: index + 1 });
    }
  }
  tokens.push({ value: '', line: lines.length });
  return tokens;
}

function canonical(text: string) {
  const tokens = tokenize(text);
  let position = 0;
  function fail(message: string): never {
    throw new ImportIssue('Line ' + tokens[position]!.line + '. ' + message);
  }
  function take(value: string) {
    if (tokens[position]!.value !== value) return false;
    position++;
    return true;
  }
  function name() {
    const value = tokens[position]!.value;
    if (!identifier.test(value))
      fail(
        'Use a name of up to 64 letters, digits or underscores, starting with a letter or underscore.',
      );
    position++;
    return value;
  }
  function member() {
    let line: string;
    if (take('part')) {
      const part = name();
      if (!take(':')) fail('Specify a part type after a colon.');
      const type = name();
      const reference = take('::') ? type + '::' + name() : type;
      line = 'part ' + part + ' : ' + reference;
    } else if (take('attribute')) {
      const attribute = name();
      if (!take('=') || !integer.test(tokens[position]!.value))
        fail('Assign an integer from 0 to 999999 without leading zeros.');
      line = 'attribute ' + attribute + ' = ' + tokens[position++]!.value;
    } else fail('Use a typed part, an integer attribute or a closing brace.');
    if (!take(';')) fail('End each part or attribute with a semicolon.');
    return '        ' + line + ';';
  }

  if (!take('package')) fail('Start with one named package.');
  if (tokens[position]!.value === 'Drawing')
    fail('Drawing is reserved. Use a different package name.');
  const packageName = name();
  if (!take('{')) fail('Open the package with a brace.');
  // Match each canonical line to the declaration's first token in the file.
  const originalLines = [tokens[0]!.line];
  const lines = ['package ' + packageName + ' {'];
  if (tokens[position]!.value === '}')
    fail('Add a root part definition to the package.');
  while (!take('}')) {
    originalLines.push(tokens[position]!.line);
    if (!take('part') || !take('def'))
      fail(
        'Use only part definitions in the package and end it with a closing brace.',
      );
    const header = '    part def ' + name();
    if (take(';')) lines.push(header + ';');
    else {
      if (!take('{'))
        fail(
          'End the definition with a semicolon or open a body with a brace.',
        );
      if (tokens[position]!.value === '}')
        fail('Use a semicolon for an empty part definition.');
      lines.push(header + ' {');
      while (!take('}')) {
        originalLines.push(tokens[position]!.line);
        lines.push(member());
      }
      originalLines.push(tokens[position - 1]!.line);
      lines.push('    }');
    }
  }
  if (tokens[position]!.value)
    fail('Remove extra content after the single package.');
  return { source: lines.join('\n') + '\n}\n', originalLines };
}

export function inspectImport(text: string): ImportInspection {
  if (typeof text !== 'string' || /[\uD800-\uDFFF\uFFFD]/u.test(text))
    return { ok: false, error: 'Use valid UTF-8 text.' };
  if (
    text.length > maxImportBytes ||
    new TextEncoder().encode(text).length > maxImportBytes
  )
    return { ok: false, error: 'Limit the UTF-8 file to 16 KiB.' };
  let formatted;
  try {
    formatted = canonical(text);
  } catch (error) {
    if (!(error instanceof ImportIssue)) throw error;
    return { ok: false, error: error.message };
  }
  const { source, originalLines } = formatted;
  if (source.length > 3500)
    return {
      ok: false,
      error: 'Limit the formatted source to 3500 characters.',
    };
  let error = 'Use a single package with a root part definition.';
  const structure = parseStructure(source, (line, message) => {
    error = 'Line ' + originalLines[line - 1] + '. ' + message;
  });
  if (!structure) return { ok: false, error };
  return {
    ok: true,
    text: source,
    packageName: structure.packageName,
    rootName: structure.owners[0]!,
    definitions: structure.owners.length,
    parts: structure.parts.length,
    attributes: structure.attributes.length,
  };
}
