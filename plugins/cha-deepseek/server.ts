import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { piProviderDeclaration } from "./shared/declaration";

export default function plugin(bb: BbPluginApi) {
  const base = piProviderDeclaration();
  const registration = bb.providers.register({
    ...base, id: "deepseek", displayName: "DeepSeek", icon: "./icon.svg",
    strings: { ...base.strings, iconTint: { light: "#4B78ED", dark: "#4B78ED" } },
  });
  bb.onDispose(() => registration.dispose());
}
