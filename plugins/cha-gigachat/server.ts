import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { piProviderDeclaration } from "./shared/declaration";

export default function plugin(bb: BbPluginApi) {
  const base = piProviderDeclaration();
  const registration = bb.providers.register({
    ...base, id: "gigachat", displayName: "GigaChat", icon: "./icon.svg",
    strings: { ...base.strings, iconTint: { light: "#27A879", dark: "#27A879" } },
  });
  bb.onDispose(() => registration.dispose());
}
