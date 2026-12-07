import type {
  ApiErrorBody,
  AssetFile,
  Board,
  BoardListItem,
  BoardRefs,
  BoardSnapshot,
  SearchHit,
  TemplateName,
} from '@logicboard/core/browser';

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => ({}))) as T | ApiErrorBody;
  if (!res.ok) {
    const message = (data as ApiErrorBody).error?.message ?? `${method} ${url} failed (${res.status})`;
    throw new Error(message);
  }
  return data as T;
}

export const api = {
  initWorkspace: () => request<{ exists: boolean }>('POST', '/api/workspace/init'),
  listBoards: () => request<BoardListItem[]>('GET', '/api/boards'),
  getBoard: (id: string) => request<BoardSnapshot>('GET', `/api/boards/${encodeURIComponent(id)}`),
  markdownUrl: (id: string) => `/api/boards/${encodeURIComponent(id)}/export.md`,
  promptUrl: (id: string) => `/api/boards/${encodeURIComponent(id)}/export.prompt`,
  search: (q: string) => request<SearchHit[]>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  createBoard: (title: string, template: TemplateName = 'blank') =>
    request<Board>('POST', '/api/boards', { title, template }),
  patchBoard: (id: string, patch: { title?: string; archived?: boolean; refs?: BoardRefs | null }) =>
    request<{ board: Board; rev: number }>('PATCH', `/api/boards/${encodeURIComponent(id)}`, patch),
  async uploadAsset(boardId: string, fileId: string, blob: Blob): Promise<AssetFile> {
    const res = await fetch(
      `/api/boards/${encodeURIComponent(boardId)}/assets?fileId=${encodeURIComponent(fileId)}`,
      {
        method: 'POST',
        headers: { 'content-type': blob.type },
        body: blob,
      },
    );
    const data = (await res.json()) as AssetFile | ApiErrorBody;
    if (!res.ok) throw new Error((data as ApiErrorBody).error.message);
    return data as AssetFile;
  },
  assetUrl: (boardId: string, path: string) =>
    `/api/boards/${encodeURIComponent(boardId)}/${path.split('/').map(encodeURIComponent).join('/')}`,
};
