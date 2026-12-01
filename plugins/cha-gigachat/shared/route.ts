const defaults = {
  openrouter: "google/gemini-2.5-flash-lite",
  deepseek: "deepseek-flash",
  gigachat: "GigaChat-3-Lightning",
} as const;
type Route = keyof typeof defaults;
let route: Route;
export function setRoute(value: Route) { route = value; }
export function currentRoute(): Route {
  if (!route) throw new Error("Provider route has not been initialized.");
  return route;
}
export function defaultModelId() { return currentRoute() + "/" + defaults[currentRoute()]; }
