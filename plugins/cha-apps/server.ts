import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { readTools, writeTools } from "./access.ts";
import { AppsTransport } from "./transport.ts";

const object = z.record(z.string(), z.unknown());
const call = z.strictObject({ tool: z.string().min(1).max(160), args: object });
const trip = z.strictObject({ origin: z.string().trim().min(1), destination: z.string().trim().min(1), at: z.iso.datetime({ offset: true }) });
const routeResponse = z.object({ routes: z.array(z.object({ duration: z.string().regex(/^\d+(\.\d+)?s$/) })).min(1) });

export const rpcContract = defineRpcContract({
  read: { input: call, output: object },
  write: { input: call, output: object },
  capabilities: { input: z.strictObject({}), output: z.object({ routes: z.boolean() }) },
  route: { input: trip, output: trip.extend({ minutes: z.number().int().nonnegative(), source: z.string() }) },
});

function forbidden(message: string): never {
  throw new experimental_PluginRpcRefusal({ code: "forbidden", message });
}

export default function plugin(bb: BbPluginApi) {
  const transport = new AppsTransport();
  const settings = bb.settings.define({
    routesKey: { type: "string", label: "Google Maps Routes API key", secret: true },
  });
  bb.onDispose(() => transport.dispose());
  bb.rpc.register(rpcContract, {
    read({ tool, args }, { experimental_signal }) {
      if (!readTools.has(tool)) forbidden("Connector method is outside the read allowlist.");
      return transport.call(tool, args, "read", experimental_signal);
    },
    write({ tool, args }, { experimental_caller, experimental_signal }) {
      if (experimental_caller.kind !== "plugin" || experimental_caller.pluginId !== "cha-assistant") {
        forbidden("Only the CHA Assistant server plugin can call write.");
      }
      if (!writeTools.has(tool)) forbidden("Connector method is outside the write allowlist.");
      return transport.call(tool, args, "write", experimental_signal);
    },
    async capabilities() {
      return { routes: Boolean((await settings.get()).routesKey) };
    },
    async route(input, { experimental_signal }) {
      const key = (await settings.get()).routesKey;
      if (!key) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Нет ключа Google Routes. Уточни длительность дороги или используй подтверждённую оценку из памяти." });
      }
      const { origin, destination, at } = input;
      const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        signal: AbortSignal.any([experimental_signal, AbortSignal.timeout(20_000)]),
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.duration" },
        body: JSON.stringify({
          origin: { address: origin }, destination: { address: destination },
          travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE", departureTime: at,
        }),
      });
      if (!response.ok) throw new Error(`Google Routes HTTP ${response.status}.`);
      const parsed = routeResponse.safeParse(await response.json());
      if (!parsed.success) throw new Error("Google Routes не вернул длительность маршрута.");
      const minutes = Math.ceil(parseFloat(parsed.data.routes[0].duration) / 60);
      return { ...input, minutes, source: "Google Routes · автомобиль" };
    },
  }, { experimental_discoverable: true, experimental_description: "Connected Codex Apps and traffic-aware driving time" });
}
