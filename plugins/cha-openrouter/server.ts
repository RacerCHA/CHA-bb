import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { piProviderDeclaration } from "./shared/declaration";

export default function plugin(bb: BbPluginApi) {
  const base = piProviderDeclaration();
  const registration = bb.providers.register({
    ...base, id: "openrouter", displayName: "OpenRouter", icon: "./icon.svg",
    strings: { ...base.strings, iconTint: { light: "#877BEF", dark: "#877BEF" } },
  });
  bb.onDispose(() => registration.dispose());
}
