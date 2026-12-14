import { useContext, useEffect, type ReactNode } from "react";
import { AppContext, type AppState } from "../src/app-context";

export function CaptureState({ onCapture }: { onCapture: (state: AppState) => void }): ReactNode {
  const state = useContext(AppContext);
  useEffect(() => {
    if (state !== null) onCapture(state);
  }, [state, onCapture]);
  return null;
}
