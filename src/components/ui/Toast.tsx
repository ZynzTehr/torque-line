"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/Icon";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void;
}

const MAX_TOASTS = 3;
const DURATION_MS: Record<ToastTone, number> = {
  success: 4000,
  info: 4000,
  error: 6000,
};

const ToastContext = createContext<ToastContextValue>({ toast: () => {} });

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((message: string, tone: ToastTone = "success") => {
    const id = nextId.current++;
    setItems((prev) => {
      const next = [...prev, { id, message, tone }];
      if (next.length > MAX_TOASTS) {
        const dropped = next.shift();
        if (dropped) {
          const timer = timers.current.get(dropped.id);
          if (timer) {
            clearTimeout(timer);
            timers.current.delete(dropped.id);
          }
        }
      }
      return next;
    });
    const timer = setTimeout(() => dismiss(id), DURATION_MS[tone]);
    timers.current.set(id, timer);
  }, [dismiss]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) clearTimeout(timer);
      map.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {items.length > 0 && (
        <div className="toast-container" role="region" aria-label="Notifications">
          {items.map((item) => (
            <div
              key={item.id}
              className={`toast toast-${item.tone}`}
              role={item.tone === "error" ? "alert" : "status"}
              aria-live={item.tone === "error" ? "assertive" : "polite"}
            >
              <span className="min-w-0 flex-1">{item.message}</span>
              <button
                type="button"
                className="modal-close -mr-1 shrink-0"
                aria-label="Dismiss notification"
                onClick={() => dismiss(item.id)}
              >
                <Icon name="x" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
