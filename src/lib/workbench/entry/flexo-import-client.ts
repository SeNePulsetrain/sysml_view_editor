import Type from 'typebox';
import { validator } from '$lib/contracts/validation';
import { inspectImport, maxImportBytes, validAlias } from './import-source';

export type ImportSource = Extract<
  ReturnType<typeof inspectImport>,
  { ok: true }
>;
export class ImportFailure extends Error {}
export class ImportUncertain extends Error {}

const uuid = Type.String({
  pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$',
});
const closed = { additionalProperties: false };
const aliasName = Type.String({ minLength: 1, maxLength: 24 });
const readReview = validator(
  Type.Object(
    {
      ticket: uuid,
      alias: aliasName,
      text: Type.String({ minLength: 1, maxLength: maxImportBytes }),
      count: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    },
    closed,
  ),
  'Invalid Flexo import review',
);
const readReceipt = validator(
  Type.Object(
    { alias: aliasName, project: uuid, branch: uuid, commit: uuid },
    closed,
  ),
  'Invalid Flexo import receipt',
);
export type ImportReview = ReturnType<typeof readReview> & { expires: number };
export const expiredReview =
  'The import ticket has expired or the alias is no longer available. Check with Flexo again.';

export async function readImport(
  files: FileList | null,
): Promise<ImportSource> {
  const file = files?.[0];
  if (!file || files.length !== 1 || !/\.sysml$/i.test(file.name))
    throw new ImportFailure('Choose one .sysml file.');
  if (file.size > maxImportBytes)
    throw new ImportFailure('The file exceeds 16,384 bytes.');
  const bytes = await file.arrayBuffer().catch(() => {
    throw new ImportFailure('Could not read the file. Choose it again.');
  });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new ImportFailure('The file is not valid UTF-8.');
  }
  const result = inspectImport(text);
  if (!result.ok) throw new ImportFailure(result.error);
  return result;
}

function rejected(status: number, confirming: boolean): Error {
  switch (status) {
    case 400:
      return new ImportFailure(
        'Flexo rejected the import. Check the alias and model.',
      );
    case 409:
      return new ImportFailure(
        confirming
          ? expiredReview
          : 'This alias is unavailable or the lab is full. Check existing Flexo projects.',
      );
    case 422:
      return new ImportFailure('The Flexo engine could not verify this model.');
    case 503:
      return new ImportFailure(
        'Flexo is busy. No project was created. Check again later.',
      );
    default:
      return confirming
        ? new ImportUncertain()
        : new ImportFailure(
            'Could not check the model with Flexo. Check the connection and try again.',
          );
  }
}

async function post(
  operation: 'review' | 'confirm',
  body: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  const confirming = operation === 'confirm';
  const response = await fetch('/flexo-api/import/' + operation, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'X-Flexo-Client': 'editor', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(confirming ? 480_000 : 90_000),
    ]),
  }).catch(() => {
    throw rejected(0, confirming);
  });
  if (response.status !== 200) throw rejected(response.status, confirming);
  return response.json().catch(() => null);
}

export async function reviewImport(
  alias: string,
  source: ImportSource,
  signal: AbortSignal,
): Promise<ImportReview> {
  if (!validAlias(alias))
    throw new ImportFailure('Choose a valid project alias.');
  const expires = Date.now() + 5 * 60_000;
  // Only the canonical text shown in the preview and the explicit alias leave the browser.
  const data = await post('review', { alias, text: source.text }, signal);
  const count =
    5 + 2 * (source.definitions - 1) + 5 * source.parts + 6 * source.attributes;
  try {
    const result = readReview(data);
    if (
      result.alias === alias &&
      result.text === source.text &&
      result.count === count
    )
      return { ...result, expires };
  } catch {
    // Do not surface transport data, source text or opaque tickets on validation errors.
  }
  throw new ImportFailure('The Flexo review does not match this preview.');
}

export async function confirmImport(review: ImportReview, signal: AbortSignal) {
  if (Date.now() >= review.expires) throw new ImportFailure(expiredReview);
  const data = await post('confirm', { ticket: review.ticket }, signal);
  try {
    const receipt = readReceipt(data);
    if (receipt.alias === review.alias) return receipt;
  } catch {
    // An invalid receipt cannot rule out a successful server write.
  }
  throw new ImportUncertain();
}
