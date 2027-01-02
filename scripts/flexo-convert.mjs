// Opt-in local OpenSysML Convert sidecar. It gets no Flexo credentials or
// project address. Its input is restricted by the drawing session.
import assert from 'node:assert/strict';

const url = 'http://127.0.0.1:5182/sysml.SysMLService/Convert';

async function convert(content, fromFormat, toFormat) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
    },
    body: JSON.stringify({
      content,
      fromFormat,
      toFormat,
      ...(fromFormat === 'sysml'
        ? { idForm: 'uuid', includeCheckDiagnostics: true }
        : {}),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, 'OpenSysML conversion failed');
  const data = await response.json();
  assert.ok(
    data.fromFormat === fromFormat &&
      data.toFormat === toFormat &&
      !data.error &&
      (data.diagnostics === undefined ||
        (Array.isArray(data.diagnostics) && !data.diagnostics.length)) &&
      typeof data.content === 'string' &&
      data.content.length &&
      data.content.length <= 5 * 1024 * 1024,
    'Invalid or diagnostic-bearing conversion',
  );
  return data.content;
}

// Validate the converter's source metadata before selecting the exact
// representation expected in the server snapshot.
function completionProperties(element) {
  const values = element['sysx:completedProperties'];
  assert.ok(
    Array.isArray(values) &&
      values.every((v) => typeof v === 'string' && v) &&
      new Set(values).size === values.length &&
      !('completedProperties' in element),
    'Unexpected completion metadata',
  );
  return values;
}

export function flexoPayload(element) {
  const values = completionProperties(element);
  return {
    ...element,
    completedProperties: values,
    'sysx:completedProperties': values.toSorted(),
  };
}

// Current stacks retain the original namespaced array verbatim.
export const nativeConverter = {
  preserveQualification: true,
  async compile(text) {
    const raw = JSON.parse(await convert(text, 'sysml', 'api-json'));
    assert.ok(
      Array.isArray(raw) && raw.length <= 125,
      'Invalid drawing conversion',
    );
    raw.forEach(completionProperties);
    return raw;
  },
  print(elements) {
    return convert(JSON.stringify(elements), 'api-json', 'sysml');
  },
};

export const localConverter = {
  async compile(text) {
    return (await nativeConverter.compile(text)).map(flexoPayload);
  },
  print: nativeConverter.print,
};

export function configuredConverter() {
  return process.env.FLEXO_NATIVE_COMPLETION === '1'
    ? nativeConverter
    : localConverter;
}
