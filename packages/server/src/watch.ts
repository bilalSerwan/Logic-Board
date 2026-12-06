import type { BoardStore } from '@logicboard/core';
import { watch, type FSWatcher } from 'chokidar';
import { relative, sep } from 'node:path';

/**
 * Watch `.logicboard/boards/` for changes made outside the server (editor, git pull, branch switch)
 * and hand them to the store, one at a time. The store ignores the server's own writes.
 */
export function watchBoards(
  store: BoardStore,
  onError: (err: unknown) => void,
): { close: () => Promise<void> } {
  const boardsDir = store.paths.boards;
  let queue = Promise.resolve();
  const enqueue = (path: string) => {
    queue = queue.then(() => store.handleFileChange(path)).catch(onError);
  };

  const watcher: FSWatcher = watch(boardsDir, {
    ignoreInitial: true,
    depth: 1,
    ignored: (path) => {
      const rel = relative(boardsDir, path);
      if (!rel) return false;
      const parts = rel.split(sep);
      if (parts.length === 1) return false;
      return parts.length > 2 || !/^(board|layout)\.json$/.test(parts[1] ?? '');
    },
  });
  watcher.on('add', enqueue).on('change', enqueue).on('unlink', enqueue);
  watcher.on('addDir', enqueue).on('unlinkDir', enqueue);
  watcher.on('error', onError);

  return {
    close: async () => {
      await watcher.close();
      await queue;
    },
  };
}
