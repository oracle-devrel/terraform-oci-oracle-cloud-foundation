import { useLayoutEffect, useRef, type ReactNode } from 'react';

type ModalDialogProps = {
  children: ReactNode;
  labelledBy?: string;
  label?: string;
  returnFocus?: HTMLElement;
  className?: string;
  onClose: () => void;
  dismissOnBackdrop?: boolean;
};

export function ModalDialog({ children, labelledBy, label, className, returnFocus, onClose, dismissOnBackdrop = true }: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = returnFocus ?? document.activeElement;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      // Chrome can reset focus while removing a nested top-layer element.
      // Restore after the DOM commit and leave an explicit new focus alone.
      requestAnimationFrame(() => {
        if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) {
          opener.focus({ preventScroll: true });
        }
      });
    };
  }, [returnFocus]);

  function dismiss() {
    ref.current?.close();
    onClose();
  }
  return <dialog
    ref={ref}
    className={`modal-backdrop fleetflow-native-dialog ${className ?? ''}`}
    aria-labelledby={labelledBy}
    aria-label={label}
    onKeyDown={(event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dismiss();
    }}
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }}
    onClick={(event) => { if (dismissOnBackdrop && event.target === event.currentTarget) dismiss(); }}
  >{children}</dialog>;
}
