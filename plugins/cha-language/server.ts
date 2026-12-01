import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function languagePlugin(bb: BbPluginApi) {
  bb.settings.define({
    language: {
      type: "select",
      label: "Interface language",
      options: ["Русский", "English"],
      default: "Русский"
    }
  });
}
