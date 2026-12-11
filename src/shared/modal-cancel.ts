import { setBackdropCancel } from "./modal";

/** Escape and the shared backdrop both call `cancel`; the caller's `cancel` is where a save in
 *  flight is refused. Returns the undo for the Escape listener (the backdrop handler is reset by
 *  closeHostCard). One definition for the key modals of Settings > Accounts & models. */
export function bindModalCancel(cancel: () => void): () => void {
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  };
  document.addEventListener("keydown", onKey);
  setBackdropCancel(cancel);
  return () => document.removeEventListener("keydown", onKey);
}
