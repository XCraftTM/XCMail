import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import {
  Link,
  Toast,
  ToastBody,
  Toaster,
  ToastTitle,
  useToastController,
} from "@fluentui/react-components";

export interface NotifyOptions {
  intent?: "success" | "error" | "info" | "warning";
  title: string;
  body?: string;
  /** Optional action button in the toast, e.g. "Rückgängig". */
  action?: { label: string; onClick: () => void };
  /** Milliseconds; errors stay longer by default. */
  timeout?: number;
}

type Notify = (options: NotifyOptions) => void;

const NotifyContext = createContext<Notify>(() => {});

/** Shows a toast (bottom right). Use for results of user actions and for errors. */
export function useNotify(): Notify {
  return useContext(NotifyContext);
}

/** Error text for a toast: Tauri command errors arrive as plain strings. */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}

const TOASTER_ID = "xcmail-toaster";

/**
 * Provides useNotify(). Can sit above the FluentProvider (App needs notify itself); the
 * toasts render in <AppToaster />, which must be placed inside the FluentProvider.
 */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { dispatchToast, dismissToast } = useToastController(TOASTER_ID);

  const notify = useCallback<Notify>(
    ({ intent = "info", title, body, action, timeout }) => {
      const toastId = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      dispatchToast(
        <Toast>
          <ToastTitle
            action={
              action ? (
                // Not wrapped in ToastTrigger: that replaces the link's onClick with "close",
                // so the action (e.g. undo) never ran. Run it, then close the toast ourselves.
                <Link
                  onClick={() => {
                    dismissToast(toastId);
                    action.onClick();
                  }}
                >
                  {action.label}
                </Link>
              ) : undefined
            }
          >
            {title}
          </ToastTitle>
          {body && <ToastBody>{body}</ToastBody>}
        </Toast>,
        { toastId, intent, timeout: timeout ?? (intent === "error" ? 8000 : action ? 6000 : 3000) }
      );
    },
    [dispatchToast, dismissToast]
  );

  const value = useMemo(() => notify, [notify]);

  return <NotifyContext.Provider value={value}>{children}</NotifyContext.Provider>;
}

export function AppToaster() {
  return <Toaster toasterId={TOASTER_ID} position="bottom-end" pauseOnHover pauseOnWindowBlur />;
}
