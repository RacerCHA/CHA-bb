import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  experimental_useSidebarNavigation,
  type ExperimentalSidebarNavigationState,
} from "@get-bb/plugin-sdk/app";

// BB only exposes panel activation inside the rail. Publish that window's
// mounted rail model to the homepage and release it when BB unmounts the rail.
let current: ExperimentalSidebarNavigationState | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const snapshot = () => current;
export const useAppCatalog = () =>
  useSyncExternalStore(subscribe, snapshot, snapshot);
export const isAssistantApp = (item: {pluginId?: string | null}) =>
  item.pluginId === "cha-assistant" || item.pluginId === "cha-personal-assistant";
export function usePublishCatalog() {
  const model = experimental_useSidebarNavigation();
  useLayoutEffect(() => {
    current = model;
    listeners.forEach((fn) => fn());
    return () => {
      if (current === model) {
        current = null;
        listeners.forEach((fn) => fn());
      }
    };
  }, [model.items, model.actions]);
}
