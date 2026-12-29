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

// Flexo retains the converter's order in completedProperties and sorts the
// sysx mirror. Require these exact fields when comparing the full base.
export function flexoPayload(element) {
  const values = element['sysx:completedProperties'];
  assert.ok(
    Array.isArray(values) &&
      values.every((v) => typeof v === 'string' && v) &&
      new Set(values).size === values.length &&
      !('completedProperties' in element),
    'Unexpected completion metadata',
  );
  return {
    ...element,
    completedProperties: values,
    'sysx:completedProperties': values.toSorted(),
  };
}

export const localConverter = {
  async compile(text) {
    const raw = JSON.parse(await convert(text, 'sysml', 'api-json'));
    assert.ok(
      Array.isArray(raw) && raw.length <= 125,
      'Invalid drawing conversion',
    );
    return raw.map(flexoPayload);
  },
  print(elements) {
    return convert(JSON.stringify(elements), 'api-json', 'sysml');
  },
};
