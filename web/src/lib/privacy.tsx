import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { EVENT_TOGGLE_PRIVACY } from "@/lib/shortcuts";
import {
  detectKeymapPlatform,
  matchesKeyBinding,
  readKeymapConfig,
  resolveEffectiveBindings,
} from "@/lib/keymap";

const STORAGE_KEY = "yunshu:privacy-mask";
export const PRIVACY_MASK_TEXT = "••••";

interface PrivacyContextValue {
  masked: boolean;
  toggle: () => void;
  setMasked: (next: boolean) => void;
}

const PrivacyContext = createContext<PrivacyContextValue>({
  masked: false,
  toggle: () => {},
  setMasked: () => {},
});

function readStoredMask(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function PrivacyProvider({ children }: { children: ReactNode }) {
  const [masked, setMaskedState] = useState<boolean>(readStoredMask);

  const setMasked = useCallback((next: boolean) => {
    setMaskedState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggle = useCallback(() => {
    setMaskedState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const platform = detectKeymapPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      const binding = resolveEffectiveBindings(readKeymapConfig(), platform)["toggle-privacy"];
      if (matchesKeyBinding(e, binding, platform)) {
        e.preventDefault();
        toggle();
      }
    };
    const onCustomToggle = () => toggle();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(EVENT_TOGGLE_PRIVACY, onCustomToggle);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(EVENT_TOGGLE_PRIVACY, onCustomToggle);
    };
  }, [toggle]);

  return (
    <PrivacyContext.Provider value={{ masked, toggle, setMasked }}>
      {children}
    </PrivacyContext.Provider>
  );
}

export function usePrivacy(): PrivacyContextValue {
  return useContext(PrivacyContext);
}
