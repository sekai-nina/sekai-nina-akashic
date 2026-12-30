/** 画面を離れる前の確認。控えられなかった書きかけがある画面だけが足す (`use-kept-draft.ts`) */
const guards = new Set<() => boolean>();

export function addLeaveGuard(ok: () => boolean): () => void {
  guards.add(ok);
  return () => void guards.delete(ok);
}

/** 離れてよいか */
export const confirmLeave = (): boolean => [...guards].every((ok) => ok());
