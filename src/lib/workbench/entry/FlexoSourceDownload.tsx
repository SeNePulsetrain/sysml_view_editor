import { useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '$lib/ui/primitives/button';
import type { FlexoSnapshot } from './flexo-client';

export function flexoLabEnabled() {
  return (
    !!document.querySelector('meta[name="flexo-gateway"][content="enabled"]') &&
    !!document.querySelector('meta[name="flexo-import"][content="enabled"]')
  );
}

export function FlexoSourceDownload({
  version,
  hint,
  busy,
  side,
}: {
  version: Pick<FlexoSnapshot, 'text' | 'commit'>;
  hint: string;
  busy: boolean;
  side?: 'before' | 'after';
}) {
  const [failed, setFailed] = useState(false);
  const prefix =
    side === 'before' ? 'before-' : side === 'after' ? 'after-' : '';
  function download() {
    try {
      const id = version.commit.slice(0, 8);
      if (!/^[a-f0-9]{8}$/i.test(id)) throw new Error();
      const link = document.createElement('a');
      const url = URL.createObjectURL(
        new Blob([version.text], { type: 'text/plain;charset=utf-8' }),
      );
      // Keep the URL alive while the browser starts downloading, even if the dialog closes.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      link.href = url;
      link.download = `model-${prefix}${id}.sysml`;
      link.click();
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-describedby={hint}
        disabled={busy}
        onClick={download}
      >
        <Download aria-hidden="true" />
        {side ? 'Download ' + side + ' .sysml' : 'Download .sysml'}
      </Button>
      {failed && (
        <p role="alert">Could not prepare the source download. Try again.</p>
      )}
    </>
  );
}
