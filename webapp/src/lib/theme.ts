import { createContext, useContext } from "react";

export type ThemeChoice = "light" | "dark" | "system";
export interface ThemeState {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice) => void;
}

export const ThemeContext = createContext<ThemeState | null>(null);
export const THEME_KEY = "yunshu.theme";

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme outside ThemeProvider");
  return ctx;
}
