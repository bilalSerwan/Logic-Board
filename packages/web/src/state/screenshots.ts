import { api } from './api';
import { applyOps, showToast, useApp } from './store';

/**
 * Screen card screenshots (FR-10): the image goes to the board's assets/ like any pasted image, and
 * the card's `screenshot` points at it. A new file name each time, so an open tab never shows a
 * cached old picture.
 */
export async function attachScreenshot(cardId: string, image: Blob): Promise<void> {
  const boardId = useApp.getState().currentId;
  if (!boardId) return;
  if (!image.type.startsWith('image/')) {
    showToast('That is not an image. Use a PNG, JPEG, GIF or WebP file.');
    return;
  }
  try {
    const fileId = `shot-${cardId}-${Date.now().toString(36)}`;
    const asset = await api.uploadAsset(boardId, fileId, image);
    await applyOps([{ op: 'updateCard', cardId, patch: { screenshot: asset.path } }]);
  } catch (err) {
    showToast(`Screenshot not saved: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function removeScreenshot(cardId: string): Promise<void> {
  try {
    await applyOps([{ op: 'updateCard', cardId, patch: { screenshot: null } }]);
  } catch (err) {
    showToast(`Could not remove the screenshot: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The first image in a paste or drop, if any. */
export function imageFrom(data: DataTransfer | null): File | undefined {
  return [...(data?.files ?? [])].find((f) => f.type.startsWith('image/'));
}

/**
 * ⌘V / Ctrl+V with a Screen card selected: the pasted image becomes its screenshot instead of a
 * free image on the canvas. Runs in the capture phase, before Excalidraw sees the paste.
 */
export function startScreenshotPaste(): () => void {
  const onPaste = (e: ClipboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, [contenteditable="true"]')) return;
    const { current, selection } = useApp.getState();
    const card = current?.board.cards.find((c) => c.id === selection);
    if (card?.type !== 'screen') return;
    const image = imageFrom(e.clipboardData);
    if (!image) return;
    e.preventDefault();
    e.stopPropagation();
    void attachScreenshot(card.id, image);
  };
  window.addEventListener('paste', onPaste, true);
  return () => window.removeEventListener('paste', onPaste, true);
}
