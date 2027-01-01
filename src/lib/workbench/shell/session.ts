import { createWorkspace } from '$lib/workspace/createWorkspace';
import { createSemanticEngine } from '$lib/engines/opensysml';
import { createTransformationEngine } from '$lib/engines/toolkit';
import { createSourceLanguageEngine } from '$lib/engines/toolkit/language';
/** Composition is the only workbench location that constructs engine adapters. */
export function createBrowserSession() {
  const toolkitBase = new URL('vendor/sysml-toolkit/', document.baseURI).href;
  const id = document.querySelector<HTMLMetaElement>(
    'meta[name="flexo-runtime"]',
  )?.content;
  const version = id && /^[0-9a-f]{64}$/.test(id) ? id + '/' : '';
  const semantic = createSemanticEngine(
    new URL('vendor/opensysml/' + version, document.baseURI).href,
  );
  return {
    workspace: createWorkspace({
      semantic,
      exploration: semantic,
      requirements: semantic,
      documents: semantic,
      transformations: createTransformationEngine(toolkitBase),
    }),
    language: createSourceLanguageEngine(toolkitBase),
  };
}
