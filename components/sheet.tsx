"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * Every pop-up sheet. A native <dialog>, because the browser then does what
 * six hand-made overlays each did part of: keeps Tab inside, closes on Escape,
 * hands focus back to the button that opened it, and draws above everything
 * whatever the page around it is doing.
 */
export function Sheet({
  labelledBy,
  label,
  onClose,
  className = "max-w-sm rounded-2xl bg-white p-4 dark:bg-neutral-900",
  children,
}: {
  /** id of the sheet's heading; `label` when it has none. */
  labelledBy?: string;
  label?: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Layout, not a plain effect: close() has to run while the dialog is still
  // on the page or the focus is never handed back.
  useLayoutEffect(() => {
    const dialog = ref.current;
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog?.showModal();
    return () => {
      document.body.style.overflow = before;
      dialog?.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The dialog itself is the dimmed page; a tap there closes it.
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-0 m-0 flex h-dvh max-h-none w-full max-w-none items-end justify-center bg-black/50 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit sm:items-center"
    >
      <div className={`flex max-h-full w-full flex-col overflow-y-auto overscroll-contain ${className}`}>{children}</div>
    </dialog>
  );
}
