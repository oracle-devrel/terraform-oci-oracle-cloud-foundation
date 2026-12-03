import { useEffect, useState } from 'react';
import { api } from './api/client';
import type { CatalogDataset } from './types';

export function useCatalogPage(path: string, search: string, refresh: number) {
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const scope = JSON.stringify([path, term, refresh]);
  const [navigation, setNavigation] = useState<{ scope: string; cursors: string[] }>({ scope, cursors: [] });
  const cursors = navigation.scope === scope ? navigation.cursors : [];
  const cursor = cursors.at(-1);
  const key = JSON.stringify([scope, cursor]);
  const [result, setResult] = useState<{ key: string; dataset?: CatalogDataset; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    void api.catalogPage(path, term, cursor, controller.signal).then(dataset => {
      if (!controller.signal.aborted) setResult({ key, dataset });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : 'The catalog page could not be loaded.' });
    });
    return () => controller.abort();
  }, [key, path, term, cursor]);

  const current = result?.key === key ? result : undefined;
  const page = cursors.length + 1;
  function setPage(target: number) {
    if (target === 1) setNavigation({ scope, cursors: [] });
    else if (target === page - 1) setNavigation({ scope, cursors: cursors.slice(0, -1) });
    else if (target === page + 1 && current?.dataset?.nextCursor) {
      setNavigation({ scope, cursors: [...cursors, current.dataset.nextCursor] });
    }
  }

  return { dataset: current?.dataset, error: current?.error ?? '', loading: !current, page, setPage };
}
