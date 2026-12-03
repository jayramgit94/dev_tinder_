import { createContext, useContext } from "react";

export const SocketContext = createContext(null);
export const ThemeContext = createContext({ theme: "light", toggle: () => {} });
export const ToastContext = createContext(null);

export function useSocketContext() {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error("useSocketContext must be used within SocketProvider");
  return ctx;
}

export function useTheme() {
  return useContext(ThemeContext);
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
